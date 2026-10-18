#!/usr/bin/env python3
"""
服务器端磁盘清理脚本 - 本地执行，无需 SSH
结果通过邮件发送（复用 .env_br_report 配置）
"""
import os
import sys
import subprocess
import smtplib
from email.mime.text import MIMEText
from email.header import Header
from datetime import datetime

# ─── 配置 ───
CONFIG_FILE = "/home/ubuntu/.env_br_report"
LOG_FILE = "/var/log/br-disk-cleanup.log"


def load_email_config():
    """从 .env_br_report 加载 SMTP 配置"""
    config = {
        "SMTP_SERVER": "smtp.qq.com",
        "SMTP_PORT": 587,
        "SMTP_USER": "",
        "SMTP_PASSWORD": "",
        "MAIL_TO": "",
    }
    if os.path.exists(CONFIG_FILE):
        with open(CONFIG_FILE, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    config[k.strip()] = v.strip()
    # 也支持系统环境变量覆盖
    for k in config:
        if os.environ.get(k):
            config[k] = os.environ[k]
    return config


def send_email(subject, body, config):
    """通过 SMTP 发送邮件"""
    if not config.get("SMTP_PASSWORD") or not config.get("MAIL_TO"):
        print("⚠️ 未配置邮件信息，跳过邮件发送")
        return False
    
    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风报告", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{config['SMTP_USER']}>"
    msg["To"] = f"<{config['MAIL_TO']}>"
    msg["Subject"] = Header(subject, "utf-8")
    
    port = int(config.get("SMTP_PORT", 587))
    server = config.get("SMTP_SERVER", "smtp.qq.com")
    
    try:
        if port == 465:
            with smtplib.SMTP_SSL(server, port, timeout=30) as smtp:
                smtp.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                smtp.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        else:
            with smtplib.SMTP(server, port, timeout=30) as smtp:
                smtp.starttls()
                smtp.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                smtp.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        print(f"📧 邮件已发送至 {config['MAIL_TO']}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False


def run_cmd(cmd, timeout=120):
    """执行命令，返回 (returncode, stdout, stderr)"""
    try:
        result = subprocess.run(
            cmd, shell=True, capture_output=True, text=True,
            timeout=timeout,
        )
        return result.returncode, result.stdout.strip(), result.stderr.strip()
    except subprocess.TimeoutExpired:
        return -1, "", "TIMEOUT"
    except Exception as e:
        return -1, "", str(e)


def main():
    # 加载邮件配置
    email_config = load_email_config()

    # 记录开始时间
    start_time = datetime.now()
    report = []
    report.append("=" * 60)
    report.append("  服务器磁盘清理报告")
    report.append(f"  时间: {start_time.strftime('%Y-%m-%d %H:%M:%S')}")
    report.append("=" * 60)
    report.append("")

    # 清理前磁盘使用
    rc, out, err = run_cmd("df -h /")
    if rc == 0:
        report.append("【清理前】")
        report.append(out)
        before_pct = ""
        for line in out.split("\n"):
            parts = line.split()
            # df -h 数据行形如: /dev/vda2 59G 26G 31G 46% / → 使用率在「倒数第 2 列」
            if len(parts) >= 2 and parts[-2].endswith("%") and parts[-2] != "Use%":
                before_pct = parts[-2]
                break
    report.append("")

    # 执行清理步骤
    cleanup_steps = [
        ("1. apt 缓存清理", "sudo apt-get clean -y"),
        ("2. journal 日志清理", "sudo journalctl --vacuum-time=3d"),
        ("3. 旧内核/依赖", "sudo apt-get autoremove --purge -y"),
        ("4. 临时文件清理", "sudo find /tmp -type f -atime +7 -delete 2>/dev/null; sudo find /var/tmp -type f -atime +7 -delete 2>/dev/null"),
        # ⚠️ 本机是共享服务器：另有 breeder-platform / stattools 两套业务容器在跑，
        # 其镜像没有 registry 源、只能靠本地 build，一旦被删就无法恢复。
        # 因此严禁 docker system prune -a / docker image prune -a（会删掉未被容器引用的镜像）。
        # 这里只清 docker 构建缓存，不触碰任何容器与镜像。
        ("5. Docker 构建缓存", "docker builder prune -f"),
        ("6. pip 缓存", "pip cache purge 2>/dev/null || pip3 cache purge 2>/dev/null"),
        ("7. Python __pycache__", "sudo find /home/ubuntu -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null"),
        ("8. 大日志截断", "find /home/ubuntu -name '*.py.log' -size +50M -exec truncate -s 0 {} + 2>/dev/null"),
        # /var/log 下有 root 专属目录，find 不加 sudo 会因 Permission denied 返回 rc=1（假失败），
        # 且 br-dev-server.log 属 root 需 sudo 才能 truncate。
        ("9. br-dev-server.log 截断", "sudo find /var/log -name 'br-dev-server.log' -size +50M -exec truncate -s 0 {} + 2>/dev/null || true"),
        # 仅清「悬空镜像」(dangling, <none>:<none>)，不带 -a，绝不删有 tag 的镜像。
        ("10. Docker 悬空镜像", "docker image prune -f"),
    ]

    results = []
    for desc, cmd in cleanup_steps:
        report.append(f"--- {desc} ---")
        rc, out, err = run_cmd(cmd, timeout=120)
        if rc == 0:
            report.append(f"✅ 成功")
            if out:
                for line in out.split("\n")[:5]:
                    report.append(f"  {line}")
            if err and "WARNING" not in err:
                for line in err.split("\n")[:3]:
                    if line.strip():
                        report.append(f"  [warn] {line}")
            results.append((desc, "✅"))
        else:
            report.append(f"❌ 失败 (rc={rc})")
            if err:
                report.append(f"  {err[:200]}")
            results.append((desc, "❌"))
        report.append("")

    # 清理后磁盘使用
    rc, out, err = run_cmd("df -h /")
    if rc == 0:
        report.append("【清理后】")
        report.append(out)
        after_pct = ""
        for line in out.split("\n"):
            parts = line.split()
            if len(parts) >= 2 and parts[-2].endswith("%") and parts[-2] != "Use%":
                after_pct = parts[-2]
                break
    report.append("")

    # 汇总
    report.append("=" * 60)
    report.append("  清理汇总")
    report.append("=" * 60)
    for desc, status in results:
        report.append(f"  {status} {desc}")
    report.append("")
    report.append(f"  清理前: {before_pct or 'N/A'}")
    report.append(f"  清理后: {after_pct or 'N/A'}")
    report.append("=" * 60)

    # 写入日志文件
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write("\n".join(report) + "\n\n")

    # 打印到终端
    print("\n".join(report))

    # 发送邮件：仅在「异常」时发送（任一步骤失败 或 清理后磁盘仍 ≥85%）。
    # 正常完成不发信（2026-10-18 用户要求：正常不打扰，异常才通知）。
    has_failure = any(status != "✅" for _, status in results)
    try:
        after_num = int(str(after_pct).rstrip("%")) if str(after_pct).endswith("%") else -1
    except Exception:
        after_num = -1
    disk_high = after_num >= 85
    if (has_failure or disk_high) and email_config.get("MAIL_TO") and email_config.get("SMTP_PASSWORD"):
        flag = "❌" if has_failure else "⚠️"
        subject = f"{flag} 寰宇听风 · 服务器磁盘清理异常 {start_time.strftime('%Y-%m-%d')}（清理后 {after_pct or 'N/A'}）"
        body = "\n".join(report)
        send_email(subject, body, email_config)
    else:
        print("⏭️ 清理全部成功且磁盘占用正常，跳过邮件")


if __name__ == "__main__":
    main()
