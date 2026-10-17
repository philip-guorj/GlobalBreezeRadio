#!/usr/bin/env python3
"""
每小时 BR 系统健康检测脚本
部署到服务器 /home/ubuntu/hourly_health.py，通过 crontab 每小时执行

功能：服务检测 + 自动修复 + AI连通性 + 日志分析 + 邮件通知

crontab: 55 * * * * /usr/bin/python3 /home/ubuntu/hourly_health.py >> /var/log/br-hourly-health.log 2>&1
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
import urllib.error
import urllib.parse
from collections import defaultdict
from datetime import datetime, timezone, timedelta
import calendar

# ============ 配置 ============
MAIL_TO = "philip.guorj@gmail.com"
# 异常类邮件抄送人：仅「系统异常 / 已自动修复 / 有告警」三类抄送，
#   正常态（🟢有提示、🟢每日汇总）一律不抄送。口径见 ABNORMAL_MAIL_KINDS。
MAIL_CC = "philip.guo@foxmail.com"
SEND_MAIL_SCRIPT = "/home/ubuntu/send_mail.py"
STATE_FILE = "/tmp/br-hourly-state.json"
NGINX_LOG = "/var/log/nginx/access.log"
BJ = timezone(timedelta(hours=8))

# CF Worker 代理（2026-09-27 起为客户端出口链首选，见 www/proxy-config.js BR_EXIT_PRIORITY）
#   端点与 Render / 腾讯云 br-api 一致：/health、/proxy/audio?url=<encoded>
CF_PROXY_BASE = "https://proxy.breezeradio.com.cn"
CF_PROXY_PROBE = "https://breezeradio.com.cn/favicon.ico"  # 转发探测用源站静态资源

# AI 多 Provider 配置（crontab 需在 crontab 文件或 .env 中设置环境变量）
AI_PROVIDER_CONFIGS = [
    # (显示名, API_KEY环境变量, 默认BaseURL, 模型环境变量, 默认模型)
    ("Agnes",  "BR_AI_AGNES_API_KEY",    "https://apihub.agnes-ai.com/v1",      "BR_AI_AGNES_MODEL",     "agnes-2.5-flash"),
    ("NVIDIA", "BR_AI_NVIDIA_API_KEY",   "https://integrate.api.nvidia.com/v1", "BR_AI_NVIDIA_MODEL",    "deepseek-ai/deepseek-v4-flash"),
    ("Groq",   "BR_AI_GROQ_API_KEY",     "https://api.groq.com/openai/v1",      "BR_AI_GROQ_MODEL",      "gemma2-9b-it"),
    ("Google", "BR_AI_GOOGLE_API_KEY",   "https://generativelanguage.googleapis.com/v1beta/openai/", "BR_AI_GOOGLE_MODEL", "gemini-3.5-flash"),
    ("Together","BR_AI_TOGETHERAI_API_KEY","https://api.together.xyz/v1",        "BR_AI_TOGETHERAI_MODEL","google/gemma-4-31B-it"),
    ("GLM",    "BR_AI_GLM_API_KEY",       "https://open.bigmodel.cn/api/paas/v4", "BR_AI_GLM_MODEL",       "glm-4.7-flash"),
]

# 健康检查中跳过的 AI Provider（模型已下线/长期不可用，避免每小时误报）。
# NVIDIA deepseek-ai/deepseek-v4-flash 当前返回 HTTP 410 Gone → 暂停检测；
# 模型恢复可用时，从集合中移除该项即可。
AI_PROVIDER_DISABLED = {"NVIDIA"}

CHECK_TIMEOUT = 10

# ============ 工具函数 ============

def run_cmd(cmd, timeout=10):
    """执行命令，返回 (ok, stdout)"""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.returncode == 0, r.stdout.strip()
    except subprocess.TimeoutExpired:
        return False, "timeout"
    except Exception as e:
        return False, str(e)


def check_url(url, timeout=CHECK_TIMEOUT, headers=None):
    """curl 检测 URL，返回 (ok, status_info)
    headers: dict 如 {"Host": "example.com"}"""
    args = ["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
            "--connect-timeout", str(timeout), "--max-time", str(timeout)]
    if headers:
        for k, v in headers.items():
            args.extend(["-H", f"{k}: {v}"])
    if url.startswith("https://127.0.0.1"):
        args.append("-k")  # 本机回环跳过证书验证
    args.append(url)
    ok, out = run_cmd(args, timeout + 5)
    if ok and out and out.startswith("2"):
        return True, out
    return False, f"HTTP {out}" if out else "no_response"


def check_nginx():
    """检测 Nginx，通过域名 Host header 正确访问"""
    return check_url("https://127.0.0.1/", timeout=8,
                     headers={"Host": "breezeradio.com.cn"})


def check_old_domain_redirect():
    """旧主域名 globalbreezeradio.com 必须 301 跳转到 breezeradio.com.cn。

    该跳转有两条独立链路：
      ① Cloudflare 侧 Redirect Rule（边缘直接 301，CF 偶发抖动会导致「无响应」误报）
      ② 源站 nginx 的 globalbreezeradio-redirect 独立 conf（被 deploy_nginx 覆盖会静默丢失）

    本检查**只盯 ② 源站 nginx**：直接连源站公网 IP（绕开 CF），避免 CF 抖动误报。
    若 nginx 侧 conf 丢了，直连源站 443/80 不会再回 301（落 default server），据此判异常。
    返回 (ok, detail)。
    """
    src_ip = os.getenv("BR_SERVER_IP", "43.159.51.5")
    ok, out = run_cmd([
        "curl", "-sk", "-o", "/dev/null",
        "-w", "%{http_code} %{redirect_url}",
        "--resolve", "globalbreezeradio.com:443:%s" % src_ip,
        "--connect-timeout", "10", "--max-time", "15",
        "https://globalbreezeradio.com/",
    ], 20)
    if not ok or not out:
        return False, "源站直连无响应"
    parts = out.split(None, 1)
    code = parts[0] if parts else "?"
    loc = parts[1].strip() if len(parts) > 1 else ""
    if code in ("301", "308") and loc in ("https://breezeradio.com.cn/", "https://breezeradio.com.cn"):
        return True, "301→" + loc
    return False, "源站 HTTP %s Location=%s" % (code, loc)


def check_process(name):
    """pgrep 检测进程是否存在"""
    ok, _ = run_cmd(["pgrep", "-f", name], 5)
    return ok


def check_disk():
    """返回磁盘使用率百分比"""
    ok, out = run_cmd(["df", "-h", "/"], 5)
    if ok:
        for line in out.split("\n")[1:]:
            parts = line.split()
            if len(parts) >= 5:
                try:
                    return int(parts[4].replace("%", ""))
                except ValueError:
                    pass
    return 0


def auto_clean_logs():
    """磁盘 > 75% 时自动清理 /var/log/ 下 7 天前的日志"""
    disk_pct = check_disk()
    if disk_pct < 75:
        return False, ""
    # 清理 7 天前的 .log 和 .gz 文件
    ok, out = run_cmd(
        ["find", "/var/log", "-type", "f",
         "(", "-name", "*.log.*", "-o", "-name", "*.gz", ")",
         "-mtime", "+7", "-delete", "-print"], 10)
    deleted = out.strip().split("\n") if out.strip() else []
    if deleted:
        return True, f"清理了 {len(deleted)} 个旧日志文件"
    return False, ""


def check_memory():
    """返回内存使用率百分比"""
    ok, out = run_cmd(["free", "-m"], 5)
    if ok:
        for line in out.split("\n"):
            if line.startswith("Mem:"):
                parts = line.split()
                try:
                    total = int(parts[1])
                    used = int(parts[2])
                    return round(used / total * 100)
                except (IndexError, ValueError):
                    pass
    return 0


# ============ 新增专项检测 ============

def check_br_api_restarts():
    """检测 br-api 过去 1 小时内重启次数，返回 (count, detail)"""
    ok, out = run_cmd(
        ["journalctl", "-u", "br-api", "--no-pager",
         "--since", "1 hour ago", "--no-hostname"],
        10)
    if not ok:
        return 0, "无法查询"
    count = out.count("Started BreezeRadio API Server")
    if count > 3:
        return count, f"1h内重启{count}次 ⚠️"
    return count, f"1h内重启{count}次"


def check_ssl_expiry():
    """检测 SSL 证书剩余天数，返回 (days_left, detail)"""
    # 尝试多个可能的证书路径
    cert_paths = [
        "/etc/letsencrypt/live/www.breezeradio.com.cn/fullchain.pem",
        "/etc/letsencrypt/live/breezeradio.com.cn/fullchain.pem",
    ]
    cert_path = None
    for p in cert_paths:
        if os.path.exists(p):
            cert_path = p
            break
    if not cert_path:
        return -1, "证书文件不存在"
    ok, out = run_cmd(
        ["openssl", "x509", "-in", cert_path,
         "-noout", "-enddate"], 10)
    if not ok:
        return -1, "无法读取证书"
    try:
        date_str = out.split("=")[1].strip()
        from datetime import datetime
        expiry = datetime.strptime(date_str, "%b %d %H:%M:%S %Y %Z")
        days_left = (expiry - datetime.utcnow()).days
        if days_left < 7:
            return days_left, f"证书{days_left}天后过期 ⚠️"
        return days_left, f"证书{days_left}天后过期"
    except Exception as e:
        return -1, f"解析失败: {e}"


def check_pg_connections():
    """检测 PostgreSQL 活跃连接数，返回 (count, detail)"""
    pg_pass = os.getenv("BR_DB_PASSWORD", "Br@dio2026!")
    ok, out = run_cmd(
        ["bash", "-c",
         f"PGPASSWORD={pg_pass} psql -h 127.0.0.1 -U br_admin -d radiobreeze "
         "-t -A -c \"SELECT count(*) FROM pg_stat_activity WHERE state='active'\""],
        timeout=10)
    if not ok:
        return -1, "无法查询"
    try:
        count = int(out.strip())
    except ValueError:
        return -1, f"解析失败: {out[:30]}"
    if count > 50:
        return count, f"PG连接数{count} ⚠️"
    return count, f"PG连接数{count}"


def check_br_api_errors():
    """统计过去 1 小时 br-api 错误日志数，返回 (count, detail)"""
    ok, out = run_cmd(
        ["journalctl", "-u", "br-api", "--no-pager",
         "--since", "1 hour ago", "--no-hostname"], timeout=10)
    if not ok:
        return 0, ""
    import re
    errors = len(re.findall(r'(?i)(error|exception|traceback|fail)', out))
    return errors, f"1h内{errors}条错误"


def check_system_load():
    """检测系统负载 (load average 1min)，返回 (load, detail)"""
    ok, out = run_cmd(["cat", "/proc/loadavg"], 5)
    if not ok:
        return -1, "无法读取"
    try:
        load_1min = float(out.split()[0])
        # 获取 CPU 核心数
        ok2, cpu_count = run_cmd(["nproc"], 3)
        cores = int(cpu_count) if ok2 and cpu_count.isdigit() else 1
        ratio = load_1min / cores
        if ratio > 2.0:
            return load_1min, f"负载{load_1min:.1f}(CPU{cores}核, 比率{ratio:.1f}) ⚠️"
        return load_1min, f"负载{load_1min:.1f}(CPU{cores}核)"
    except Exception as e:
        return -1, f"解析失败: {e}"


def check_port_listening(port):
    """检测指定端口是否在监听，返回 (ok, detail)"""
    ok, out = run_cmd(["ss", "-tlnp"], 5)
    if f":{port} " in out or f":{port}\t" in out:
        return True, f"端口{port}监听中"
    return False, f"端口{port}未监听"


def check_key_ports():
    """检测关键端口，返回 (failed_list, detail)"""
    ports = [80, 443, 3000, 8100, 8200]
    failed = []
    for p in ports:
        ok, _ = check_port_listening(p)
        if not ok:
            failed.append(p)
    if failed:
        return failed, f"端口异常: {','.join(map(str, failed))}"
    return [], "全部正常"


def check_nginx_log_size():
    """检测 Nginx 日志文件大小，返回 (size_mb, detail)"""
    log_files = [
        "/var/log/nginx/access.log",
        "/var/log/nginx/error.log",
    ]
    total_mb = 0
    for lf in log_files:
        if os.path.exists(lf):
            try:
                total_mb += os.path.getsize(lf) / (1024 * 1024)
            except Exception:
                pass
    if total_mb > 500:
        return round(total_mb, 1), f"日志{total_mb:.0f}MB ⚠️"
    return round(total_mb, 1), f"日志{total_mb:.0f}MB"


def check_cron_tasks():
    """检测关键 crontab 任务是否存在，返回 (missing, detail)"""
    expected_tasks = [
        "hourly_health",
        "backup",
    ]
    ok, out = run_cmd(["crontab", "-l"], 5)
    if not ok or not out.strip():
        return ["所有cron"], "crontab 为空或不可读"
    missing = []
    for task in expected_tasks:
        if task.lower() not in out.lower():
            missing.append(task)
    if missing:
        return missing, f"缺失任务: {', '.join(missing)}"
    return [], "全部存在"


def check_pg_service_status():
    """检测 PostgreSQL systemd 服务状态，返回 (ok, detail)"""
    ok, out = run_cmd(["sudo", "systemctl", "is-active", "postgresql"], 5)
    if ok and "active" in out:
        return True, "PostgreSQL服务active"
    # 尝试其他可能的服务名
    for svc in ["postgresql.service", "postgresql-14", "postgresql-15"]:
        ok2, _ = run_cmd(["sudo", "systemctl", "is-active", svc], 5)
        if ok2 and "active" in _:
            return True, f"PostgreSQL({svc})服务active"
    return False, "PostgreSQL服务异常"


# ============ 专项检测 ============

def _check_one_provider(api_key, base_url, model):
    """检测单个 AI Provider 连通性"""
    try:
        req = urllib.request.Request(
            f"{base_url}/chat/completions",
            data=json.dumps({
                "model": model,
                "messages": [{"role": "user", "content": "ping"}],
                "max_tokens": 1,
            }).encode(),
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read())
            if "choices" in data and len(data["choices"]) > 0:
                return True, "ok"
            return False, "no choices"
    except urllib.error.HTTPError as e:
        return False, f"HTTP {e.code}"
    except Exception as e:
        return False, str(e)[:40]


def check_ai():
    """
    检测所有已配置的 AI Provider 连通性
    返回 (overall_ok, details_str)
    """
    # 加载 .env 文件（与 ai_service.py 保持一致）
    try:
        from dotenv import load_dotenv
        for _dotenv_path in ("/home/ubuntu/.env", ".env"):
            try:
                load_dotenv(_dotenv_path, override=False)
            except Exception:
                pass
    except Exception:
        pass

    results = []
    any_ok = False

    # 检测 named providers（AI_PROVIDER_DISABLED 中的 Provider 跳过检测）
    for name, key_var, default_url, model_var, default_model in AI_PROVIDER_CONFIGS:
        if name in AI_PROVIDER_DISABLED:
            continue
        api_key = os.getenv(key_var, "")
        if not api_key:
            continue
        base_url = os.getenv(f"BR_AI_{name.upper()}_BASE_URL", "") or default_url
        model = os.getenv(model_var, "") or default_model

        ok, st = _check_one_provider(api_key, base_url, model)
        if ok:
            any_ok = True
        results.append((name, ok, model, st))

        # NVIDIA 额外检测意图场景模型
        if name == "NVIDIA" and ok:
            intent_model = os.getenv("BR_AI_NVIDIA_INTENT_MODEL", "google/gemma-4-31b-it")
            if intent_model != model:
                ok2, st2 = _check_one_provider(api_key, base_url, intent_model)
                results.append(("NVIDIA-intent", ok2, intent_model, st2))

    # 兜底：无 named provider 时，尝试旧版 BR_AI_API_KEY
    if not any(os.getenv(k, "") for _, k, _, _, _ in AI_PROVIDER_CONFIGS):
        old_key = os.getenv("BR_AI_API_KEY", "")
        if old_key:
            base_url = os.getenv("BR_AI_BASE_URL", "https://api.groq.com/openai/v1")
            model = os.getenv("BR_AI_MODEL", "gemma2-9b-it")
            ok, st = _check_one_provider(old_key, base_url, model)
            if ok:
                any_ok = True
            results.append(("默认", ok, model, st))

    # 构建显示字符串
    parts = []
    for name, ok, model, st in results:
        icon = "✅" if ok else "❌"
        parts.append(f"{icon}{name}({model}):{st}")
    details = " | ".join(parts) if parts else "未配置"
    return any_ok, details


def check_vpn():
    """检测 VPN (ShadowSocks) 服务状态"""
    # 检查 ss-server 进程
    ok, out = run_cmd(["pgrep", "-f", "ss-server"], 5)
    process_ok = ok
    # 检查端口 40663
    ok, out = run_cmd(["ss", "-tlnp"], 5)
    port_ok = "40663" in out
    # 组合结果
    if process_ok and port_ok:
        return True, "ss-server running, port 40663 open"
    detail = []
    if not process_ok:
        detail.append("ss-server process not found")
    if not port_ok:
        detail.append("port 40663 not listening")
    return False, "; ".join(detail)


def check_proxy_function():
    """通过本地代理转发请求验证其端到端功能正常"""
    test_url = ("http://127.0.0.1:3000/proxy/page?url="
                "http%3A%2F%2F127.0.0.1%3A8100%2Fhealth")
    try:
        ok, out = run_cmd([
            "curl", "-s", "--connect-timeout", "10", "--max-time", "15",
            "-o", "/dev/null", "-w", "%{http_code}", test_url,
        ], 20)
        if ok and out and out.startswith("2"):
            return True, out
        return False, f"HTTP {out}" if out else "no_response"
    except Exception as e:
        return False, str(e)[:60]


def check_cf_proxy():
    """CF Worker 代理（客户端出口链首选）存活 + 转发功能。

    两层校验：
      1) 存活：GET {base}/health → 200 且 JSON status=ok，并回报 Worker 版本号；
      2) 转发：经 Worker 取源站静态资源，要求 HTTP 200、字节数 >0，
         且与直连字节数一致（证明字节透传未被截断/改写）。

    Worker 无 systemd 单元、异常需 wrangler 重新部署，故不做本地自愈。
    """
    ok, out = run_cmd([
        "curl", "-s", "--connect-timeout", "10", "--max-time", "15",
        CF_PROXY_BASE + "/health",
    ], 20)
    if not ok or not out:
        return False, "no_response"
    try:
        info = json.loads(out)
    except Exception:
        return False, f"非JSON响应 {out[:40]}"
    if info.get("status") != "ok":
        return False, f"status={info.get('status')}"
    ver = info.get("version") or "?"

    # ── 转发功能 ──
    proxied = f"{CF_PROXY_BASE}/proxy/audio?url={urllib.parse.quote(CF_PROXY_PROBE, safe='')}"
    ok2, out2 = run_cmd([
        "curl", "-s", "-o", "/dev/null", "-w", "%{http_code} %{size_download}",
        "--connect-timeout", "10", "--max-time", "20", proxied,
    ], 25)
    if not ok2 or not out2:
        return False, f"{ver}; 转发 no_response"
    parts = out2.split()
    code = parts[0] if parts else "?"
    try:
        size = int(float(parts[1])) if len(parts) > 1 else 0
    except ValueError:
        size = 0
    if not code.startswith("2") or size <= 0:
        return False, f"{ver}; 转发 HTTP {code} {size}B"

    # 与直连字节数比对（直连本身失败则跳过比对，不制造误报）
    ok3, direct = run_cmd([
        "curl", "-s", "-o", "/dev/null", "-w", "%{size_download}",
        "--connect-timeout", "10", "--max-time", "15", CF_PROXY_PROBE,
    ], 20)
    if ok3 and direct:
        try:
            if int(float(direct)) != size:
                return False, f"{ver}; 转发字节 {size}B ≠ 直连 {direct}B"
        except ValueError:
            pass
    return True, f"{ver}; 转发OK {size}B"


# ============ 自动修复（增强版） ============

def _sudo(cmd_str, timeout=15):
    """执行 sudo 命令，返回 (ok, stdout)"""
    return run_cmd(["sudo", "sh", "-c", cmd_str], timeout)


def _fix_nginx_cert():
    """修复 nginx SSL 证书权限（certbot 续期后常见问题）"""
    cert_dir = "/etc/letsencrypt/live/admin.globalbreezeradio.com"
    archive_dir = "/etc/letsencrypt/archive/admin.globalbreezeradio.com"
    for d in [cert_dir, archive_dir, "/etc/letsencrypt/live"]:
        _sudo(f"chmod 755 {d}", 5)
    for f in ["privkey.pem", "fullchain.pem", "cert.pem", "chain.pem",
              "privkey1.pem", "fullchain1.pem", "cert1.pem", "chain1.pem"]:
        _sudo(f"chmod 644 {archive_dir}/{f} 2>/dev/null; chmod 644 {cert_dir}/{f} 2>/dev/null", 5)
    return True


def _fix_proxy_file():
    """检查 dev-server.js 是否存在，丢失则从备份恢复"""
    ok, _ = run_cmd(["test", "-f", "/home/ubuntu/dev-server.js"], 5)
    if ok:
        return True
    print("    ⚠️ dev-server.js 文件丢失！")
    for src in ["/var/www/breezeradio/dev-server.js",
                "/home/ubuntu/radio/dev-server.js",
                "/home/ubuntu/radio/dev-server.js.bak"]:
        ok, _ = run_cmd(["test", "-f", src], 5)
        if ok:
            run_cmd(["sudo", "cp", src, "/home/ubuntu/dev-server.js"], 10)
            print(f"    ✅ 从 {src} 恢复")
            return True
    print("    ❌ dev-server.js 无法恢复（本地无备份）")
    return False


def auto_fix(service_name, systemd_name):
    """
    增强自动修复：按服务类型使用不同修复策略
    返回 (success, detail_str)
    """
    print(f"    🔧 尝试修复 {service_name} ({systemd_name})...")
    details = []

    # ── nginx ──
    if systemd_name == "nginx":
        _fix_nginx_cert()
        details.append("证书权限已修复")
        ok, cfg_out = _sudo("nginx -t 2>&1", 10)
        if "successful" in cfg_out:
            details.append("配置验证通过")
        else:
            details.append(f"配置检查: {cfg_out[:50]}")
        _sudo("systemctl restart nginx", 15)
        time.sleep(3)
        ok = check_nginx()[0]
        if ok:
            print(f"    ✅ nginx 修复成功")
            return True, "; ".join(details) + "; nginx已重启"
        # 兜底：强行重载
        _sudo("nginx -s reload 2>/dev/null", 10)
        time.sleep(2)
        ok = check_nginx()[0]
        print(f"    {'✅' if ok else '❌'} nginx 修复后验证: {'通过' if ok else '失败'}")
        return ok, "; ".join(details) + "; " + ("nginx恢复" if ok else "修复失败")

    # ── br-dev-server ──
    if systemd_name in ("br-dev-server", "br-proxy"):
        if not _fix_proxy_file():
            return False, "dev-server.js 丢失且无法恢复"
        details.append("dev-server.js存在")
        # 查 3000 端口是否被其他进程占用
        ok, port_out = run_cmd(["ss", "-tlnp"], 5)
        if "3000" in port_out:
            for line in port_out.split("\n"):
                if "3000" in line:
                    m = re.search(r'pid=(\d+)', line)
                    if m:
                        ok_p, pname = run_cmd(["ps", "-p", m.group(1), "-o", "cmd="], 5)
                        if "dev-server" not in pname:
                            print(f"    ⚠️ 端口 3000 被其他进程占用(PID {m.group(1)})，杀掉...")
                            _sudo(f"kill {m.group(1)}", 5)
                            time.sleep(1)
                            details.append(f"清理端口占用")
                        break
        # systemd 重启
        _sudo(f"systemctl start br-dev-server 2>/dev/null || systemctl restart br-dev-server", 15)
        time.sleep(3)
        if check_url("http://127.0.0.1:3000/health")[0]:
            print(f"    ✅ br-dev-server 修复成功")
            return True, "; ".join(details) + "; systemd已重启"
        # 兜底：nohup
        print(f"    ⚠️ systemd 失败，尝试 nohup 直接启动...")
        _sudo("pkill -f 'node.*dev-server' 2>/dev/null; sleep 1; "
              "cd /home/ubuntu && nohup node dev-server.js > /dev/null 2>&1 &", 10)
        time.sleep(3)
        ok = check_url("http://127.0.0.1:3000/health")[0]
        result = "nohup启动成功" if ok else "修复失败"
        print(f"    {'✅' if ok else '❌'} {service_name}: {result}")
        return ok, "; ".join(details) + "; " + result

    # ── br-api ──
    if systemd_name == "br-api":
        _sudo("systemctl restart br-api", 15)
        time.sleep(5)
        ok = check_url("http://127.0.0.1:8100/health")[0]
        print(f"    {'✅' if ok else '❌'} br-api: {'已重启' if ok else '重启失败'}")
        return ok, "br-api已重启" if ok else "br-api重启失败"

    # ── shadowsocks (VPN) ──
    if systemd_name == "shadowsocks-libev":
        _sudo("systemctl restart shadowsocks-libev", 15)
        time.sleep(3)
        ok = check_vpn()[0]
        print(f"    {'✅' if ok else '❌'} VPN: {'已重启' if ok else '重启失败'}")
        return ok, "VPN已重启" if ok else "VPN重启失败"

    # ── 通用回退 ──
    ok, _ = run_cmd(["sudo", "systemctl", "restart", systemd_name], 15)
    if not ok:
        return False, "systemctl restart 失败"
    time.sleep(3)
    verifiers = {
        "br-api":          lambda: check_url("http://127.0.0.1:8100/health")[0],
        "br-dev-server":   lambda: check_url("http://127.0.0.1:3000/health")[0],
        "nginx":           lambda: check_nginx()[0],
        "shadowsocks-libev": lambda: check_vpn()[0],
    }
    verify = verifiers.get(systemd_name)
    if verify and verify():
        print(f"    ✅ {service_name} 修复成功")
        return True, "重启成功"
    print(f"    ❌ {service_name} 修复后验证失败")
    return False, "重启后验证失败"


# ============ 日志解析 ============

def parse_hourly_log(log_path):
    """解析过去 1 小时 nginx 日志，返回 (unique_ips, total_requests, total_duration_seconds)"""
    if not os.path.exists(log_path):
        return 0, 0, 0

    now_bj = datetime.now(BJ)
    window_start = now_bj - timedelta(hours=1)
    window_start_ts = window_start.timestamp()
    now_ts = now_bj.timestamp()

    # 只读最后 50000 行
    try:
        ok, out = run_cmd(["tail", "-n", "50000", log_path], 5)
        if not ok:
            return 0, 0, 0
        lines = out.split("\n")
    except Exception:
        return 0, 0, 0

    pat = re.compile(
        r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"'
    )
    ip_requests = defaultdict(list)

    for line in lines:
        m = pat.match(line)
        if not m:
            continue
        ip, time_str, request, status, _, ua = m.groups()
        try:
            ts = calendar.timegm(
                datetime.strptime(
                    time_str.split()[0], '%d/%b/%Y:%H:%M:%S'
                ).timetuple()
            )
        except (ValueError, IndexError):
            continue
        if ts < window_start_ts or ts > now_ts:
            continue
        if status not in ('200', '304', '206'):
            continue
        try:
            method, uri = request.split(' ')[:2]
        except ValueError:
            continue
        # 只统计有意义的页面/API/代理请求
        if any(uri.startswith(p) for p in ['/api/', '/health', '/proxy/', '/']) \
                and not uri.startswith('/static/'):
            ext = uri.split('/')[-1].split('?')[0]
            if '.' not in ext:
                ip_requests[ip].append(ts)

    if not ip_requests:
        return 0, 0, 0

    unique_ips = len(ip_requests)
    total_requests = sum(len(v) for v in ip_requests.values())

    # 会话分析（30 分钟超时切割）
    sessions = []
    for ip, timestamps in ip_requests.items():
        timestamps.sort()
        session_start = timestamps[0]
        last_ts = timestamps[0]
        for ts in timestamps[1:]:
            if ts - last_ts > 1800:
                dur = last_ts - session_start
                if dur > 0:
                    sessions.append(dur)
                session_start = ts
            last_ts = ts
        dur = last_ts - session_start
        if dur > 0:
            sessions.append(dur)

    total_duration = sum(sessions)
    return unique_ips, total_requests, total_duration


# ============ 邮件发送 ============

# 会抄送 MAIL_CC 的邮件类型：🔴系统异常 / 🟡已自动修复 / 🟡有告警；
#   "hint"（🟢正常有提示）与 "daily"（🟢每日汇总）属正常态，一律不抄送。
ABNORMAL_MAIL_KINDS = ("failed", "fixed", "warn")


def mail_cc_for(kind):
    """按邮件类型返回抄送地址；非异常类返回 None（不抄送）。"""
    return MAIL_CC if kind in ABNORMAL_MAIL_KINDS else None


def send_notification(subject, body, cc=None):
    """通过服务器端 send_mail.py 发送邮件

    cc: 抄送地址；为 None / 空 / 与收件人相同时不产生 --cc 参数。
    """
    try:
        cmd = [
            sys.executable, SEND_MAIL_SCRIPT, subject, body,
            "--to", MAIL_TO,
        ]
        if cc and cc != MAIL_TO:
            cmd += ["--cc", cc]
        result = subprocess.run(
            cmd,
            capture_output=True, text=True, timeout=60,
        )
        out = result.stdout.strip()
        print(f"    📧 {out}")
        return result.returncode == 0
    except Exception as e:
        print(f"    ❌ 邮件发送异常: {e}")
        return False


# ============ 播放时长统计 ============

def query_play_duration(since_ts=0):
    """通过 psql 查询 PostgreSQL 获取播放时长统计
    since_ts: 上次发送邮件的时间戳（UTC秒），统计该时间以来的阶段播放时长
    """
    cfg = {
        "host": os.getenv("BR_DB_HOST", "127.0.0.1"),
        "port": os.getenv("BR_DB_PORT", "5432"),
        "dbname": os.getenv("BR_DB_NAME", "radiobreeze"),
        "user": os.getenv("BR_DB_USER", "br_admin"),
        "password": os.getenv("BR_DB_PASSWORD", "Br@dio2026!"),
    }

    now_bj = datetime.now(BJ)
    now_str = now_bj.strftime('%Y-%m-%d %H:%M:%S')

    # "阶段" = 从上次邮件发送以来的播放时长
    # 兜底（since_ts == 0）：过去 24 小时
    if since_ts > 0:
        since_dt = datetime.fromtimestamp(since_ts, BJ)
        stage_start_str = since_dt.strftime('%Y-%m-%d %H:%M:%S')
    else:
        stage_start_bj = now_bj - timedelta(hours=24)
        stage_start_str = stage_start_bj.strftime('%Y-%m-%d %H:%M:%S')

    psql_cmd = [
        "psql",
        f"host={cfg['host']} port={cfg['port']} dbname={cfg['dbname']} "
        f"user={cfg['user']} password={cfg['password']}",
        "-t", "-A",
    ]

    # 阶段播放总时长（秒）
    sql_stage = (
        f"SELECT COALESCE(SUM(duration), 0) FROM user_history "
        f"WHERE played_at >= '{stage_start_str}' "
        f"AND played_at < '{now_str}'"
    )
    print(f"    🔍 SQL: {sql_stage[:120]}...")

    # 数据库最新记录时间
    sql_recent = "SELECT played_at FROM user_history ORDER BY played_at DESC LIMIT 1"
    ok2, out2 = run_cmd(psql_cmd + ["-c", sql_recent], 10)
    if ok2 and out2:
        print(f"    📊 数据库最新 played_at: {out2}")
        print(f"    📊 查询时间范围: {stage_start_str} -> {now_str}")

    ok, out = run_cmd(psql_cmd + ["-c", sql_stage], 10)
    stage_sec = int(out) if ok and out else 0

    # 阶段播放记录数
    sql_count = (
        f"SELECT COUNT(*) FROM user_history "
        f"WHERE played_at >= '{stage_start_str}' "
        f"AND played_at < '{now_str}'"
    )
    ok, out = run_cmd(psql_cmd + ["-c", sql_count], 10)
    stage_count = int(out) if ok and out else 0

    # 累计播放总时长（秒）
    sql_total = "SELECT COALESCE(SUM(duration), 0) FROM user_history"
    ok, out = run_cmd(psql_cmd + ["-c", sql_total], 10)
    total_sec = int(out) if ok and out else 0

    stage_min = round(stage_sec / 60)
    total_hours = round(total_sec / 3600, 1)

    return {
        "stage_min": stage_min,
        "stage_count": stage_count,
        "total_hours": total_hours,
        "total_sec": total_sec,
    }


# ============ 状态管理 ============

def load_state():
    try:
        if os.path.exists(STATE_FILE):
            with open(STATE_FILE, "r") as f:
                return json.load(f)
    except Exception:
        pass
    return {"last_send_time": 0, "last_status": "ok", "consecutive_failures": 0, "last_ok_send_time": 0}


def save_state(state):
    try:
        with open(STATE_FILE, "w") as f:
            json.dump(state, f)
    except Exception as e:
        print(f"    ⚠️ 状态写入失败: {e}")


# ============ 主流程 ============

def main():
    now = time.time()
    now_bj = datetime.now(BJ)
    now_str = now_bj.strftime("%Y-%m-%d %H:%M:%S")
    hour_str = now_bj.strftime("%Y-%m-%d %H:00")

    state = load_state()
    last_send = state.get("last_send_time", 0)
    time_since_last_send = now - last_send
    last_ok_send = state.get("last_ok_send_time", 0)
    time_since_last_ok = now - last_ok_send

    print(f"\n{'='*55}")
    print(f"🔍 BR 系统健康检测 — {now_str}")
    print(f"{'='*55}")

    # ====== 1. 服务检测 ======
    checks = []

    # br-api (8100)
    ok, st = check_url("http://127.0.0.1:8100/health")
    checks.append(("br-api (8100)", ok, st))
    print(f"  {'✅' if ok else '❌'} br-api: {st}")

    # br-auth (8200) — FastAPI 自带 /docs，替代不存在的 /health
    ok, st = check_url("http://127.0.0.1:8200/docs")
    checks.append(("br-auth (8200)", ok, st))
    print(f"  {'✅' if ok else '❌'} br-auth: {st}")

    # 本地代理 health
    proxy_ok, proxy_st = check_url("http://127.0.0.1:3000/health")
    checks.append(("本地代理 (3000)", proxy_ok, proxy_st))
    print(f"  {'✅' if proxy_ok else '❌'} 本地代理: {proxy_st}")

    # 代理转发功能（只在代理健康时检测）
    if proxy_ok:
        fn_ok, fn_st = check_proxy_function()
        checks.append(("代理转发功能", fn_ok, fn_st))
        print(f"  {'✅' if fn_ok else '❌'} 代理转发: {fn_st}")

    # CF Worker 代理（客户端出口链首选，无自愈手段 → 仅检测告警）
    cf_ok, cf_st = check_cf_proxy()
    checks.append(("CF代理 (Worker)", cf_ok, cf_st))
    print(f"  {'✅' if cf_ok else '❌'} CF代理: {cf_st}")

    # Nginx（通过域名 Host header，否则 127.0.0.1 不匹配 server_name
    ok, st = check_nginx()
    checks.append(("Nginx (443)", ok, st))
    print(f"  {'✅' if ok else '❌'} Nginx: {st}")

    # 旧域跳转（曾静默丢失，必须持续监测）
    old_redirect_ok, old_redirect_st = check_old_domain_redirect()
    checks.append(("旧域跳转 (globalbreezeradio.com)", old_redirect_ok, old_redirect_st))
    print(f"  {'✅' if old_redirect_ok else '❌'} 旧域跳转: {old_redirect_st}")

    # PostgreSQL
    ok = check_process("postgres")
    checks.append(("PostgreSQL", ok, "running" if ok else "not found"))
    print(f"  {'✅' if ok else '❌'} PostgreSQL: {'running' if ok else 'not found'}")

    # AI API — 检测所有已配置的 Provider
    ai_configured = any(os.getenv(k, "") for _, k, _, _, _ in AI_PROVIDER_CONFIGS) \
                    or bool(os.getenv("BR_AI_API_KEY", ""))
    ai_ok, ai_st = check_ai()
    checks.append(("AI API", ai_ok, ai_st))
    ai_icon = "✅" if ai_ok else ("⏭️" if not ai_configured else "❌")
    print(f"  {ai_icon} AI: {ai_st}")

    # VPN (ShadowSocks)
    vpn_ok, vpn_st = check_vpn()
    checks.append(("VPN (ShadowSocks)", vpn_ok, vpn_st))
    print(f"  {'✅' if vpn_ok else '❌'} VPN: {vpn_st}")

    # 磁盘 & 内存
    disk_pct = check_disk()
    mem_pct = check_memory()
    disk_warn = disk_pct >= 80
    mem_warn = mem_pct >= 90
    print(f"  {'⚠️' if disk_warn else '✅'} 磁盘: {disk_pct}%")
    print(f"  {'⚠️' if mem_warn else '✅'} 内存: {mem_pct}%")

    # 磁盘自动清理
    cleaned, clean_msg = auto_clean_logs()
    if cleaned:
        print(f"  🧹 {clean_msg}")

    # br-api 重启频率
    restart_count, restart_detail = check_br_api_restarts()
    restart_warn = restart_count > 3
    print(f"  {'⚠️' if restart_warn else '✅'} br-api重启: {restart_detail}")

    # SSL 证书
    ssl_days, ssl_msg = check_ssl_expiry()
    ssl_warn = ssl_days >= 0 and ssl_days < 7
    print(f"  {'⚠️' if ssl_warn else '✅'} SSL: {ssl_msg}")

    # PG 连接数
    pg_conn, pg_msg = check_pg_connections()
    pg_warn = pg_conn > 50
    print(f"  {'⚠️' if pg_warn else '✅'} PG: {pg_msg}")

    # br-api 错误统计
    api_errors, api_err_msg = check_br_api_errors()
    print(f"  {'⚠️' if api_errors > 10 else '✅'} br-api错误: {api_err_msg}")

    # 系统负载
    load_avg, load_detail = check_system_load()
    if load_avg > 0:
        print(f"  ℹ️ 系统: {load_detail}")

    # 关键端口
    failed_ports, port_detail = check_key_ports()
    if failed_ports:
        print(f"  ⚠️ 端口异常: {port_detail}")
    else:
        print(f"  ✅ 端口: {port_detail}")

    # Nginx 日志大小
    log_size, nginx_log_detail = check_nginx_log_size()
    print(f"  ℹ️ 日志: {nginx_log_detail}")

    # Crontab 任务
    missing_cron, cron_detail = check_cron_tasks()
    if missing_cron:
        print(f"  ⚠️ Crontab: {cron_detail}")
    else:
        print(f"  ✅ Crontab: {cron_detail}")

    # PostgreSQL 服务状态
    pg_svc_ok, pg_svc_detail = check_pg_service_status()
    if not pg_svc_ok:
        print(f"  ❌ PostgreSQL: {pg_svc_detail}")
    else:
        print(f"  ✅ PostgreSQL: {pg_svc_detail}")

    # ====== 2. 用户访问统计 ======
    unique_ips, total_reqs, total_dur = parse_hourly_log(NGINX_LOG)
    dur_min = round(total_dur / 60)
    print(f"\n  👥 过去1小时: {unique_ips} 独立IP, {total_reqs} 请求"
          f"{f', {dur_min}分钟收听' if dur_min > 0 else ''}")

    # ====== 3. 播放时长统计 ======
    print(f"\n  📊 播放时长统计...")
    pd = query_play_duration(since_ts=last_send)
    print(f"  🎵 阶段: {pd['stage_min']}分钟 ({pd['stage_count']}次播放)")
    print(f"  🏆 累计: {pd['total_hours']}小时")

    # ====== 3. 状态判定 ======
    # AI 不计入致命故障
    critical_checks = [
        (n, ok, s) for n, ok, s in checks
        if n != "AI API"
    ]
    all_critical_ok = all(ok for _, ok, _ in critical_checks) \
                      and not disk_warn and not mem_warn

    failed_items = [n for n, ok, _ in critical_checks if not ok]
    warn_items = []
    if disk_warn:
        warn_items.append(f"磁盘 {disk_pct}%")
    if mem_warn:
        warn_items.append(f"内存 {mem_pct}%")
    if not ai_ok:
        warn_items.append(f"AI {ai_st}")
    if restart_warn:
        warn_items.append(f"br-api {restart_detail}")
    if ssl_warn:
        warn_items.append(ssl_msg)
    if pg_warn:
        warn_items.append(pg_msg)
    if failed_ports:
        warn_items.append(f"端口异常: {port_detail}")
    if missing_cron:
        warn_items.append(f"Crontab: {cron_detail}")
    if not pg_svc_ok:
        warn_items.append(f"PostgreSQL: {pg_svc_detail}")

    # ====== 4. 自动修复 ======
    fixed_items = []
    # 修复映射：检测项名 → systemd 服务名
    repair_map = {
        "br-api (8100)":    "br-api",
        "br-auth (8200)":   "br-auth",
        "Nginx (443)":      "nginx",
        "本地代理 (3000)":   "br-dev-server",
        "代理转发功能":      "br-dev-server",
        "VPN (ShadowSocks)": "shadowsocks-libev",
        # CF代理 (Worker) 无 systemd 单元（云端 Worker，需 wrangler 重新部署），不在此映射
    }
    for f_name in failed_items[:]:
        sd_name = repair_map.get(f_name)
        if sd_name:
            fix_ok, fix_detail = auto_fix(f_name, sd_name)
            if fix_ok:
                fixed_items.append((f_name, fix_detail))

    # 修复后重新检查关键服务
    fixed_names = [f[0] for f in fixed_items] if fixed_items else []
    if fixed_items:
        time.sleep(2)
        still_failed = []
        for n, ok_now, _ in critical_checks:
            if n in fixed_names:
                # 对已修复的重新验证
                if "br-api" in n:
                    ok, _ = check_url("http://127.0.0.1:8100/health")
                elif "Nginx" in n:
                    ok, _ = check_nginx()
                elif "本地代理" in n or "代理转发" in n:
                    ok, _ = check_url("http://127.0.0.1:3000/health")
                else:
                    ok = True
                if not ok:
                    still_failed.append(n)
            elif not ok_now:
                # 原检测失败且未参与自愈 → 计入故障。
                # （旧代码为 n[1]：n 是检查项名字符串，n[1] 恒为名字第 2 个字符、
                #   永远为真，导致只要有任何一项被自动修复，其余故障会被静默吞掉）
                still_failed.append(n)
        failed_items = still_failed
    else:
        # 没有修复，保留原始故障列表
        pass

    # ====== 5. 构建邮件正文 ======
    lines = [
        f"🕐 {now_str}",
        "",
        "── 服务状态 ──",
    ]
    for n, ok, s in checks:
        if n == "AI API" and not ok and not ai_configured:
            icon = "⏭️"
        elif n == "AI API" and not ok:
            icon = "⚠️"
        else:
            icon = "✅" if ok else "❌"
        lines.append(f"  {icon} {n}: {s}")
    lines.append(f"  {'✅' if not disk_warn else '⚠️'} 磁盘: {disk_pct}%")
    lines.append(f"  {'✅' if not mem_warn else '⚠️'} 内存: {mem_pct}%")
    lines.append(f"  {'✅' if not restart_warn else '⚠️'} br-api重启: {restart_detail}")
    lines.append(f"  {'✅' if not ssl_warn else '⚠️'} SSL: {ssl_msg}")
    lines.append(f"  {'✅' if not pg_warn else '⚠️'} PG: {pg_msg}")
    if load_avg > 0:
        lines.append(f"  ℹ️ 系统: {load_detail}")
    lines.append(f"  {'✅' if not failed_ports else '⚠️'} 端口: {port_detail}")
    lines.append(f"  ℹ️ 日志: {nginx_log_detail}")
    lines.append(f"  {'✅' if not missing_cron else '⚠️'} Crontab: {cron_detail}")
    lines.append(f"  {'✅' if pg_svc_ok else '❌'} PostgreSQL服务: {pg_svc_detail}")
    lines.append("")
    lines.append(f"── 过去1小时访问 ──")
    lines.append(f"  独立 IP: {unique_ips}")
    lines.append(f"  总请求:  {total_reqs}")
    lines.append(f"  br-api错误: {api_errors}条")
    if dur_min > 0:
        lines.append(f"  收听时长: {dur_min} 分钟")
    lines.append("")
    lines.append(f"── 播放时长 ──")
    lines.append(f"  阶段: {pd['stage_min']}分钟 ({pd['stage_count']}次播放)")
    lines.append(f"  累计: {pd['total_hours']}小时")
    lines.append("")
    lines.append("=" * 40)
    lines.append("寰宇听风 · 每小时健康检测")

    body = "\n".join(lines)

    # ====== 6. 邮件决策 ======
    should_send = False
    subject = ""
    mail_kind = "daily"  # failed/fixed/warn 抄送 MAIL_CC；hint/daily 不抄送

    if failed_items:
        # 无法修复 → 🔴 立即报警（不等待，赶紧通知）
        subject = f"🔴 BR系统异常 - {hour_str}"
        detail = f"❌ 无法恢复: {', '.join(failed_items)}"
        if fixed_items:
            fix_strs = [f"{n}({d})" for n, d in fixed_items]
            detail += f"\n✅ 已自动修复: {'; '.join(fix_strs)}"
        body = detail + "\n" + body
        should_send = True
        mail_kind = "failed"
        state["consecutive_failures"] = state.get("consecutive_failures", 0) + 1
        state["last_status"] = "offline"

    elif fixed_items:
        # 修复成功 → 🟡 立即通知修复结果
        fix_strs = [f"{n}({d})" for n, d in fixed_items]
        subject = f"🟡 BR系统已自动修复 - {hour_str}"
        body = f"✅ 已自动修复: {'; '.join(fix_strs)}\n" + body
        should_send = True
        mail_kind = "fixed"
        state["last_status"] = "online"
        state["consecutive_failures"] = 0

    elif warn_items and not all_critical_ok:
        # 有告警但无致命故障（至少间隔 2 小时）
        if time_since_last_send > 7200 or last_send == 0:
            subject = f"🟡 BR系统有告警 - {hour_str}"
            body = f"⚠️ {', '.join(warn_items)}\n" + body
            should_send = True
            mail_kind = "warn"
            state["last_status"] = "warning"

    elif warn_items:
        # AI 冷启动等轻微告警（至少间隔 2 小时）
        if time_since_last_send > 7200 or last_send == 0:
            subject = f"🟢 BR系统正常（有提示） - {hour_str}"
            body = f"ℹ️ {', '.join(warn_items)}\n" + body
            should_send = True
            mail_kind = "hint"
            state["last_status"] = "ok"

    else:
        # 一切正常 → 仅每天 05:00 发汇总邮件
        if now_bj.hour == 5 and (time_since_last_ok > 72000 or last_ok_send == 0):
            subject = f"🟢 BR系统每日汇总 - {now_bj.strftime('%Y-%m-%d')}"
            should_send = True
            state["last_ok_send_time"] = now
        state["last_status"] = "ok"
        state["consecutive_failures"] = 0

    if should_send:
        cc = mail_cc_for(mail_kind)
        print(f"\n  📧 发送邮件: {subject[:50]}...{'  (抄送 ' + cc + ')' if cc else '  (不抄送)'}")
        send_notification(subject, body, cc=cc)
        state["last_send_time"] = now
    else:
        print(f"\n  📭 距上次发送仅 {time_since_last_send/60:.0f} 分钟，跳过")

    # 保存状态
    state["last_check_time"] = now
    save_state(state)

    # 输出摘要
    print(f"\n{'='*55}")
    if failed_items:
        print(f"状态: 🔴 异常 ({', '.join(failed_items)})")
    elif warn_items:
        print(f"状态: 🟡 有告警 ({', '.join(warn_items)})")
    else:
        print(f"状态: 🟢 一切正常")
    print(f"邮件: {'已发送' if should_send else '已跳过'}")
    print(f"下次: 整点 (crontab)")
    print()

    # ====== 7. 生成收听排行 TOP 10 ======
    try:
        ranking_script = "/var/www/breezeradio/server/generate_ranking.py"
        if os.path.exists(ranking_script):
            ok, out = run_cmd([sys.executable, ranking_script], 120)
            if ok:
                print(f"  📊 排行已更新")
            else:
                print(f"  ⚠️ 排行生成异常: {out[:60]}")
        else:
            print(f"  ⚠️ 排行脚本不存在: {ranking_script}")
    except Exception as e:
        print(f"  ⚠️ 排行生成异常: {e}")

    return 0 if not failed_items else 1


if __name__ == "__main__":
    sys.exit(main())
