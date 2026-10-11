#!/usr/bin/env python3
"""
服务器自监控报警脚本
每 5 分钟检查关键服务健康状态，异常时发邮件报警

检测项:
  - br-api (port 8100): /health
  - 代理服务 (port 3000): /health
  - Nginx HTTPS (port 443): 本机 --resolve 探测首页
  - 系统资源: 磁盘、内存

状态文件: /tmp/br-monitor-state.json
只会在状态切换时发邮件（online→offline 报警，offline→online 恢复通知）
"""

import json
import os
import smtplib
import subprocess
import sys
import time
from email.header import Header
from email.mime.text import MIMEText
from datetime import datetime, timezone, timedelta

# ============ 配置 ============
SMTP_SERVER = "smtp.qq.com"
SMTP_PORT = 587
SMTP_USER = "philip.guo@foxmail.com"
SMTP_PASSWORD = "pcmeztbjupivbeaf"
MAIL_TO = "philip.guorj@gmail.com"

STATE_FILE = "/tmp/br-monitor-state.json"
CHECK_INTERVAL = 300  # 每5分钟一次（crontab 控制）
TIMEOUT = 10  # 每个检测的超时秒数

BJ = timezone(timedelta(hours=8))

# ============ 检测函数 ============

def check_url(url, timeout=TIMEOUT, resolve=None):
    """curl 一个 URL，返回 (ok: bool, status: str)"""
    try:
        args = ["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
                "--connect-timeout", str(timeout), "--max-time", str(timeout)]
        if resolve:
            args += ["--resolve", resolve]
        elif url.startswith("https://127.0.0.1"):
            args.append("-k")  # 本机检测跳过证书验证
        args.append(url)
        result = subprocess.run(args,
            capture_output=True, text=True, timeout=timeout + 5
        )
        code = result.stdout.strip()
        if code and code.startswith("2"):
            return True, code
        return False, f"HTTP {code}" if code else "no_response"
    except subprocess.TimeoutExpired:
        return False, f"timeout>{timeout}s"
    except Exception as e:
        return False, str(e)


def check_process(name_pattern):
    """检测进程是否存在"""
    try:
        result = subprocess.run(
            ["pgrep", "-f", name_pattern],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0
    except Exception:
        return False


def check_disk():
    """检查磁盘使用率"""
    try:
        result = subprocess.run(
            ["df", "-h", "/"], capture_output=True, text=True, timeout=5
        )
        lines = result.stdout.strip().split("\n")
        if len(lines) >= 2:
            parts = lines[1].split()
            if len(parts) >= 5:
                pct = parts[4].replace("%", "")
                return int(pct)
    except Exception:
        pass
    return 0


def check_memory():
    """检查内存使用率"""
    try:
        result = subprocess.run(
            ["free", "-m"], capture_output=True, text=True, timeout=5
        )
        for line in result.stdout.split("\n"):
            if line.startswith("Mem:"):
                parts = line.split()
                total = int(parts[1])
                used = int(parts[2])
                return round(used / total * 100)
    except Exception:
        pass
    return 0


# ============ 邮件发送 ============

def send_email(subject, body):
    """发送报警邮件"""
    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风监控", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{SMTP_USER}>"
    msg["To"] = f"<{MAIL_TO}>"
    msg["Subject"] = Header(subject, "utf-8")

    try:
        with smtplib.SMTP(SMTP_SERVER, SMTP_PORT, timeout=30) as server:
            server.starttls()
            server.login(SMTP_USER, SMTP_PASSWORD)
            server.sendmail(SMTP_USER, [MAIL_TO], msg.as_string())
        print(f"✅ 邮件已发送至 {MAIL_TO}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False


# ============ 状态管理 ============

def load_state():
    try:
        if os.path.exists(STATE_FILE):
            with open(STATE_FILE, "r") as f:
                return json.load(f)
    except Exception:
        pass
    return {"last_status": "unknown", "last_alert_time": 0}


def save_state(state):
    try:
        with open(STATE_FILE, "w") as f:
            json.dump(state, f)
    except Exception as e:
        print(f"⚠️ 状态写入失败: {e}")


# ============ 主逻辑 ============

def main():
    now = time.time()
    now_str = datetime.now(BJ).strftime("%Y-%m-%d %H:%M:%S")
    state = load_state()
    last_status = state.get("last_status", "unknown")

    print(f"🔍 服务器健康检查 — {now_str}")
    print("=" * 50)

    # 检测各项服务
    checks = []

    # 1. br-api
    api_ok, api_status = check_url("http://127.0.0.1:8100/health")
    checks.append(("br-api (8100)", api_ok, api_status))
    print(f"  {'✅' if api_ok else '❌'} br-api: {api_status}")

    # 2. 代理服务
    proxy_ok, proxy_status = check_url("http://127.0.0.1:3000/health")
    checks.append(("代理服务 (3000)", proxy_ok, proxy_status))
    print(f"  {'✅' if proxy_ok else '❌'} 代理服务: {proxy_status}")

    # 3. Nginx（--resolve 指向本机：SNI/Host 与真实域名一致。
    #    回环裸 IP 无匹配 server，Nginx 会返回 404 造成永久误报）
    web_ok, web_status = check_url(
        "https://breezeradio.com.cn/", timeout=8,
        resolve="breezeradio.com.cn:443:127.0.0.1")
    checks.append(("Nginx HTTPS (443)", web_ok, web_status))
    print(f"  {'✅' if web_ok else '❌'} Nginx: {web_status}")

    # 4. 数据库
    db_ok = check_process("postgres")
    checks.append(("PostgreSQL", db_ok, "running" if db_ok else "not found"))
    print(f"  {'✅' if db_ok else '❌'} PostgreSQL: {'running' if db_ok else 'not found'}")

    # 5. 磁盘 & 内存
    disk_pct = check_disk()
    mem_pct = check_memory()
    disk_warn = disk_pct >= 90
    mem_warn = mem_pct >= 90
    print(f"  {'⚠️' if disk_warn else '✅'} 磁盘: {disk_pct}%")
    print(f"  {'⚠️' if mem_warn else '✅'} 内存: {mem_pct}%")

    # 判断整体状态
    all_ok = all(ok for _, ok, _ in checks) and not disk_warn and not mem_warn
    current_status = "online" if all_ok else "offline"

    # 构建详细信息
    failed_items = [name for name, ok, _ in checks if not ok]
    warn_items = []
    if disk_warn:
        warn_items.append(f"磁盘使用率 {disk_pct}%")
    if mem_warn:
        warn_items.append(f"内存使用率 {mem_pct}%")

    detail_lines = [
        f"检查时间: {now_str}",
        f"状态: {'🟢 正常' if all_ok else '🔴 异常'}",
        "",
        "── 服务状态 ──",
    ]
    for name, ok, status in checks:
        detail_lines.append(f"  {'✅' if ok else '❌'} {name}: {status}")
    detail_lines.append(f"  {'⚠️' if disk_warn else '✅'} 磁盘: {disk_pct}%")
    detail_lines.append(f"  {'⚠️' if mem_warn else '✅'} 内存: {mem_pct}%")

    if failed_items:
        detail_lines.append("")
        detail_lines.append(f"❌ 故障: {', '.join(failed_items)}")
    if warn_items:
        detail_lines.append(f"⚠️ 告警: {', '.join(warn_items)}")
    detail_lines.append("")
    detail_lines.append("=" * 40)
    detail_lines.append("寰宇听风 - 服务器自监控")

    body = "\n".join(detail_lines)

    # 判断是否需要发邮件（只在状态切换时）
    time_since_last_alert = now - state.get("last_alert_time", 0)

    if current_status != last_status:
        # 状态切换 → 发邮件
        if current_status == "offline":
            subject = f"🔴 服务器宕机 - {now_str}"
        else:
            subject = f"🟢 服务器已恢复 - {now_str}"

        print(f"\n📧 状态变更: {last_status} → {current_status}，发送邮件...")
        send_email(subject, body)
        state["last_alert_time"] = now
        state["last_alert_detail"] = failed_items

    elif current_status == "offline" and time_since_last_alert > 3600:
        # 持续离线超过1小时，再次提醒
        subject = f"🔴 服务器持续离线 - {now_str}"
        print(f"\n📧 持续离线超过1小时，再次提醒...")
        send_email(subject, body)
        state["last_alert_time"] = now

    else:
        print(f"\n📭 状态未变化 ({current_status})，不发送邮件")

    # 保存状态
    state["last_status"] = current_status
    state["last_check_time"] = now
    save_state(state)

    print(f"\n{'='*50}")
    print(f"当前状态: {'🟢 正常' if all_ok else '🔴 异常'}")
    print(f"下次检查: 5分钟后 (crontab)")
    # 非零退出码让 crontab 记录到日志
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
