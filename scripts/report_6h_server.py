#!/usr/bin/env python3
"""
服务器端自动报告脚本 - 每6小时分析 Nginx 日志、清理磁盘、检查测量进度、发送邮件

部署到服务器后，通过 crontab 自动执行，无需本地 CodeBuddy。
用法: python3 /home/ubuntu/report_6h_server.py [hours=6]

环境变量配置 (/home/ubuntu/.env_br_report):
    SMTP_SERVER=smtp.qq.com
    SMTP_PORT=587
    SMTP_USER=xxx@foxmail.com
    SMTP_PASSWORD=xxx
    MAIL_TO=xxx@foxmail.com
"""
import os, sys, re, json, time
import subprocess
import urllib.request
import smtplib
from email.mime.text import MIMEText
from email.header import Header
from collections import defaultdict, Counter
from datetime import datetime, timezone, timedelta
from urllib.parse import unquote

BJ = timezone(timedelta(hours=8))
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPORTS_DIR = os.path.join(SCRIPT_DIR, "reports")
os.makedirs(REPORTS_DIR, exist_ok=True)

# ──────────────── 邮件配置 ────────────────
def load_email_config():
    """从 .env_br_report 加载 SMTP 配置"""
    env_path = os.path.join(os.path.dirname(SCRIPT_DIR) if SCRIPT_DIR != "/home/ubuntu" else "/home/ubuntu", ".env_br_report")
    config = {
        "SMTP_SERVER": "smtp.qq.com",
        "SMTP_PORT": 587,
        "SMTP_USER": "",
        "SMTP_PASSWORD": "",
        "MAIL_TO": "",
    }
    if os.path.exists(env_path):
        with open(env_path) as f:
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


def send_email(subject: str, body: str, config: dict) -> bool:
    """通过 SMTP 发送邮件"""
    if not config.get("SMTP_PASSWORD"):
        print("⚠️ 未配置 SMTP_PASSWORD，跳过邮件发送")
        return False
    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风报告", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{config['SMTP_USER']}>"
    msg["To"] = f"<{config['MAIL_TO']}>"
    msg["Subject"] = Header(subject, "utf-8")
    port = int(config.get("SMTP_PORT", 587))
    try:
        if port == 465:
            with smtplib.SMTP_SSL(config["SMTP_SERVER"], port, timeout=30) as server:
                server.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                server.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        else:
            with smtplib.SMTP(config["SMTP_SERVER"], port, timeout=30) as server:
                server.starttls()
                server.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                server.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        print(f"📧 邮件已发送至 {config['MAIL_TO']}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False


# ──────────────── Nginx 日志分析 ────────────────
LOG_PAT = re.compile(
    r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"(?: "([^"]*)")?'
)
KW_PAT = re.compile(r'/api/v1/stations\?.*keyword=([^&\s]+)')
Q_PAT = re.compile(r'/api/v1/ai/search\?q=([^&\s]+)')


def parse_log(lines, since_ts):
    """解析日志，按IP分组合话"""
    ip_requests = defaultdict(list)
    search_terms = Counter()
    login_attempts = defaultdict(list)

    for line in lines:
        m = LOG_PAT.match(line)
        if not m:
            continue
        groups = m.groups()
        ip, time_str, request, status, _, ua = groups[:6]
        try:
            dt = datetime.strptime(time_str, "%d/%b/%Y:%H:%M:%S %z")
            ts = dt.timestamp()
        except Exception:
            continue
        if ts < since_ts:
            continue
        if status not in ("200", "304", "206"):
            continue
        method, uri = request.split(" ")[:2]
        if any(uri.startswith(p) for p in ["/api/", "/health", "/proxy/"]):
            ip_requests[ip].append((ts, uri, ua))
        elif "." not in uri.split("/")[-1] or uri == "/":
            ip_requests[ip].append((ts, uri, ua))

        if method == "POST" and uri in ("/auth/login", "/api/v1/auth/login"):
            login_attempts[ip].append(ts)

        kw_m = KW_PAT.search(uri)
        if kw_m:
            try:
                term = unquote(kw_m.group(1)).strip().lower()
                if term:
                    search_terms[term] += 1
            except Exception:
                pass
        q_m = Q_PAT.search(uri)
        if q_m:
            try:
                term = unquote(q_m.group(1)).strip().lower()
                if term:
                    search_terms[term] += 1
            except Exception:
                pass

    return ip_requests, search_terms, login_attempts


def analyze_sessions(ip_requests):
    """会话分析，30分钟超时"""
    timeout = 30 * 60
    sessions = []
    for ip, entries in ip_requests.items():
        entries.sort(key=lambda x: x[0])
        session_start = entries[0][0]
        last_ts = entries[0][0]
        session_entries = [entries[0]]
        for entry in entries[1:]:
            ts, uri, ua = entry
            if ts - last_ts > timeout:
                dur = last_ts - session_start
                if dur > 0:
                    sessions.append((ip, session_start, last_ts, dur, session_entries, session_entries[0][2]))
                session_start = ts
                session_entries = [entry]
            else:
                session_entries.append(entry)
            last_ts = ts
        dur = last_ts - session_start
        if dur > 0:
            sessions.append((ip, session_start, last_ts, dur, session_entries, session_entries[0][2]))
    sessions.sort(key=lambda x: -x[3])
    return sessions


def fetch_geo_batch(ips):
    """批量查询 IP 地理位置"""
    geo = {}
    if not ips:
        return geo
    try:
        data = json.dumps(list(ips)).encode("utf-8")
        req = urllib.request.Request(
            "http://ip-api.com/batch",
            data=data,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            results = json.loads(resp.read().decode("utf-8"))
        for r in results:
            if r.get("status") == "success":
                parts = [r.get("city", ""), r.get("regionName", ""), r.get("country", "")]
                geo[r["query"]] = ", ".join(p for p in parts if p)
    except Exception:
        pass
    return geo


def format_uri(uri):
    """简化URI显示"""
    if uri.startswith("/api/v1/stations?"):
        params = uri.split("?")[1].split("&")
        key_params = []
        for p in params:
            k = p.split("=")[0]
            v = p.split("=")[1] if "=" in p else ""
            if k in ("limit", "offset", "language", "keyword", "sort"):
                key_params.append(f"{k}={v}")
        return f"/api/v1/stations ({'&'.join(key_params)})" if key_params else "/api/v1/stations"
    if uri.startswith("/api/v1/ai/"):
        return f"/api/v1/ai/{uri.split('/')[-1].split('?')[0]}"
    if uri.startswith("/proxy/audio"):
        return "/proxy/audio (音频流)"
    if uri.startswith("/proxy/"):
        return uri
    if uri.startswith("/api/"):
        return uri.split("?")[0]
    return uri if uri else "/"


def generate_report(sessions, since_ts, until_ts, ip_geo=None, search_terms=None):
    """生成报告文本"""
    now_bj = datetime.now(BJ)
    since_str = datetime.fromtimestamp(since_ts, BJ).strftime("%Y-%m-%d %H:%M")
    until_str = datetime.fromtimestamp(until_ts, BJ).strftime("%Y-%m-%d %H:%M")
    report = []
    report.append("")
    report.append(f"{'='*60}")
    report.append(f"  寰宇听风 · 6小时访问报告")
    report.append(f"  域名: breezeradio.com.cn + stattools.com.cn")
    report.append(f"  时间窗口: {since_str} ~ {until_str}")
    report.append(f"  生成时间: {now_bj.strftime('%H:%M:%S')}")
    report.append(f"{'='*60}")
    report.append("")

    if not sessions:
        report.append("  📭 该时段暂无访问记录")
        return "\n".join(report)

    total_ips = len(set(s[0] for s in sessions))
    total_visits = len(sessions)
    total_requests = sum(len(s[4]) for s in sessions) if sessions else 0

    report.append(f"  📊 时段概览")
    report.append(f"  {'─'*56}")
    report.append(f"    独立访客IP: {total_ips}")
    report.append(f"    总会话数:   {total_visits}")
    report.append(f"    总请求数:   {total_requests}")

    if search_terms:
        top_terms = search_terms.most_common(10)
        report.append("")
        report.append(f"  🔍 热门搜索词")
        report.append(f"  {'─'*56}")
        report.append(f"    共 {len(search_terms)} 个不同搜索词，{sum(search_terms.values())} 次搜索")
        for term, cnt in top_terms:
            bar_len = min(cnt * 4, 30)
            bar = "█" * bar_len + "░" * (30 - bar_len)
            report.append(f"    {term:20s} ×{cnt:3d}  {bar}")

    report.append("")
    for idx, (ip, start_ts, end_ts, duration, entries, ua) in enumerate(sessions, 1):
        dur_min = duration / 60
        start_str = datetime.fromtimestamp(start_ts, BJ).strftime("%H:%M:%S")
        end_str = datetime.fromtimestamp(end_ts, BJ).strftime("%H:%M:%S")

        device = ""
        if "Android" in ua:
            device = "📱 Android"
        elif "iPhone" in ua or "iPad" in ua:
            device = "📱 iOS"
        elif "Windows" in ua:
            device = "💻 Windows"
        elif "Mac" in ua:
            device = "🍎 Mac"
        else:
            device = "🌐 浏览器"

        location = (ip_geo or {}).get(ip, "")
        report.append(f"  #{idx}  {device}  {ip}")
        report.append(f"  {'─'*56}")
        if location:
            report.append(f"    📍 {location}")
        report.append(f"    时间: {start_str} ~ {end_str}  ({dur_min:.1f} 分钟)")
        report.append(f"    请求: {len(entries)} 次")

        seen_uris = set()
        for ts, uri, _ in entries:
            rel = int(ts - start_ts)
            time_mark = f"{rel//60:02d}:{rel%60:02d}"
            short = format_uri(uri)
            if short not in seen_uris:
                seen_uris.add(short)
                report.append(f"      ⏱ +{time_mark}  {short}")
        report.append(f"    UA: {ua[:60]}")
        report.append("")

    return "\n".join(report)


# ──────────────── 磁盘清理 ────────────────
def run_cmd(cmd, timeout=30):
    """执行 shell 命令，返回 stdout"""
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, timeout=timeout, text=True)
        return r.stdout.strip()
    except subprocess.TimeoutExpired:
        print(f"  ⚠️ 命令超时: {cmd[:60]}")
        return ""
    except Exception as e:
        print(f"  ⚠️ 命令失败: {e}")
        return ""


def run_cleanup():
    """执行磁盘清理"""
    lines = []
    lines.append("")
    lines.append(f"{'='*60}")
    lines.append(f"  🧹 服务器磁盘清理报告")
    lines.append(f"{'='*60}")

    out = run_cmd("df -h / | tail -1")
    m = re.search(r"(\d+)%", out)
    before_pct = int(m.group(1)) if m else 0
    lines.append(f"  清理前磁盘使用率: {before_pct}%")

    run_cmd("sudo apt-get clean -qq 2>/dev/null", timeout=30)
    run_cmd("sudo apt-get autoremove --purge -y -qq 2>/dev/null", timeout=60)
    lines.append("  ✅ apt 缓存已清理")

    run_cmd("sudo journalctl --vacuum-time=3d -q 2>/dev/null", timeout=30)
    lines.append("  ✅ systemd 日志已清理 (保留3天)")

    run_cmd("sudo find /tmp -type f -atime +1 -delete 2>/dev/null", timeout=30)
    lines.append("  ✅ /tmp 临时文件已清理")

    run_cmd("sudo find /var/log -name '*.gz' -mtime +3 -delete 2>/dev/null", timeout=15)
    run_cmd("sudo find /var/log -name '*.1' -mtime +3 -delete 2>/dev/null", timeout=15)
    lines.append("  ✅ 旧日志文件已清理 (>3天)")

    dkr = run_cmd("which docker && docker images -q 2>/dev/null | wc -l || echo 'no_docker'", timeout=10)
    if "no_docker" not in dkr:
        # ⚠️ 共享服务器：另有 breeder-platform / stattools 容器在跑，其镜像无 registry 源、只能本地 build。
        # 严禁 container prune（会删掉已停止的容器）与 image prune -a（会删掉有 tag 的镜像），
        # 只清 docker 构建缓存 + 悬空镜像（dangling, <none>:<none>）。
        run_cmd("docker builder prune -f 2>/dev/null", timeout=30)
        run_cmd("docker image prune -f 2>/dev/null", timeout=30)
        lines.append("  ✅ Docker 构建缓存/悬空镜像已清理")

    out = run_cmd("df -h / | tail -1")
    m = re.search(r"(\d+)%", out)
    after_pct = int(m.group(1)) if m else before_pct
    freed = before_pct - after_pct
    if freed > 0:
        lines.append(f"  清理后磁盘使用率: {after_pct}% (释放 {freed}% 空间)")
    else:
        lines.append(f"  清理后磁盘使用率: {after_pct}%")

    big_dir = run_cmd("du -sh /var/log /tmp /home/ubuntu/radio-pwa-backups /var/lib/docker 2>/dev/null | sort -rh | head -5", timeout=15)
    if big_dir.strip():
        lines.append("  大目录占用:")
        for d in big_dir.strip().split("\n"):
            lines.append(f"    {d}")

    lines.append(f"{'='*60}")
    lines.append("")
    return "\n".join(lines)


# ──────────────── 测量进度检查 ────────────────
def check_measurement_progress():
    """检查响度测量和连通性检测进度"""
    lines = []
    lines.append("")
    lines.append(f"{'='*60}")
    lines.append(f"  📡 测量进度报告")
    lines.append(f"{'='*60}")

    # 直接数据库查询
    try:
        sys.path.insert(0, "/home/ubuntu")
        from db_config import get_conn
        conn = get_conn()
        cur = conn.cursor()

        cur.execute("SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL")
        loud_measured = cur.fetchone()[0]
        cur.execute("SELECT COUNT(*) FROM stations")
        total = cur.fetchone()[0]
        cur.execute("SELECT ROUND(AVG(loudness_db)::numeric,1)::float, MIN(loudness_db)::float, MAX(loudness_db)::float FROM stations WHERE loudness_db IS NOT NULL AND loudness_db > -50")
        avg_l, min_l, max_l = cur.fetchone() or (0, 0, 0)

        cur.execute("SELECT COUNT(*) FROM stations WHERE lastcheckok = true")
        online = cur.fetchone()[0]
        cur.execute("SELECT ROUND(AVG(delay_ms))::int, MIN(delay_ms)::int, MAX(delay_ms)::int FROM stations WHERE delay_ms > 0")
        avg_d, min_d, max_d = cur.fetchone() or (0, 0, 0)
        cur.execute("SELECT COUNT(*) FROM stations WHERE delay_ms IS NULL OR delay_ms <= 0")
        no_delay = cur.fetchone()[0]
        cur.execute("SELECT COUNT(*) FROM stations WHERE lastchecktime > NOW() - INTERVAL '1 hour'")
        recent_1h = cur.fetchone()[0]
        conn.close()

        if loud_measured:
            pct = loud_measured * 100 // total if total > 0 else 0
            lines.append(f"  🔊 响度测量")
            lines.append(f"  {'─'*56}")
            lines.append(f"    已测量:  {loud_measured} / {total}  ({pct}%)")
            if avg_l:
                lines.append(f"    LUFS:    avg={avg_l}  min={min_l}  max={max_l}")

        if online:
            online_pct = online * 100 // total if total > 0 else 0
            lines.append(f"")
            lines.append(f"  📡 连通性 & 延迟")
            lines.append(f"  {'─'*56}")
            lines.append(f"    在线率:  {online} / {total} ({online_pct}%)")
            lines.append(f"    延迟:    avg={avg_d}ms  min={min_d}ms  max={max_d}ms")
            lines.append(f"    无延迟:  {no_delay} 个")
            lines.append(f"    1h内检测: {recent_1h} 个")
    except Exception as e:
        lines.append(f"  ⚠️ 数据库查询失败: {e}")

    # Screen 会话状态
    try:
        screens = run_cmd("screen -ls 2>&1", timeout=5)
        loud_running = "smart_loud" in screens
        conn_running = "smart_conn" in screens

        if loud_running:
            log = run_cmd("tail -3 /home/ubuntu/loudness_smart.log 2>/dev/null || echo 'N/A'", timeout=5)
            for l in log.strip().split("\n")[-3:]:
                if "OK=" in l:
                    lines.append(f"    🔊 响度: {l.strip()}")
        if conn_running:
            log = run_cmd("tail -3 /home/ubuntu/loudness_conn.log 2>/dev/null || echo 'N/A'", timeout=5)
            for l in log.strip().split("\n")[-3:]:
                if "OK=" in l:
                    lines.append(f"    📡 连通: {l.strip()}")

        if not loud_running and not conn_running:
            lines.append(f"    后台无活跃测量任务")
    except Exception as e:
        lines.append(f"  ⚠️ screen 检查失败: {e}")

    lines.append(f"{'='*60}")
    lines.append("")
    return "\n".join(lines)


# ──────────────── 主流程 ────────────────
def main():
    hours = int(sys.argv[1]) if len(sys.argv) > 1 else 6
    config = load_email_config()

    now_bj = datetime.now(BJ)
    period_key = now_bj.strftime("%Y-%m-%d_%H")
    today_str = now_bj.strftime("%Y-%m-%d")

    # 防重复检查
    local_reports_dir = os.path.join(SCRIPT_DIR, "reports") if SCRIPT_DIR != "/home/ubuntu" else "/home/ubuntu/reports"
    os.makedirs(local_reports_dir, exist_ok=True)
    report_path = os.path.join(local_reports_dir, f"visit_report_{period_key}.txt")
    if os.path.exists(report_path):
        file_age = time.time() - os.path.getmtime(report_path)
        if file_age < 3600:
            print(f"⏭️ 跳过：报告 {os.path.basename(report_path)} 已在 {file_age/60:.0f} 分钟前生成")
            return

    until_ts = now_bj.timestamp()
    since_ts = (now_bj - timedelta(hours=hours)).timestamp()

    # 分析 Nginx 日志
    report_body = ""
    problems = []   # 异常收集：仅异常时才发邮件（2026-10-18 用户要求）
    log_paths = ["/var/log/nginx/access.log", "/var/log/nginx/stattools_access.log"]
    ip_requests = defaultdict(list)
    search_terms = Counter()

    for lp in log_paths:
        try:
            with open(lp) as f:
                lines = f.readlines()
            ip_r, terms, _ = parse_log(lines, since_ts)
            for ip, entries in ip_r.items():
                ip_requests[ip].extend(entries)
            search_terms += terms
            print(f"✅ 已分析日志: {lp} ({len(lines)} 行)")
        except FileNotFoundError:
            print(f"  ⚠️ 日志文件不存在: {lp}")
            problems.append(f"日志文件不存在: {lp}")

    sessions = analyze_sessions(ip_requests)
    unique_ips = set(s[0] for s in sessions)
    ip_geo = fetch_geo_batch(unique_ips)
    report_body = generate_report(sessions, since_ts, until_ts, ip_geo, search_terms)

    # 磁盘清理
    try:
        report_body += run_cleanup()
    except Exception as e:
        print(f"⚠️ 磁盘清理异常: {e}")
        problems.append(f"磁盘清理异常: {e}")

    # 测量进度检查
    try:
        report_body += check_measurement_progress()
    except Exception as e:
        print(f"⚠️ 测量检查异常: {e}")
        problems.append(f"测量检查异常: {e}")

    # 清理后磁盘仍高占用 → 视为异常
    try:
        _df = run_cmd("df -h / | tail -1")
        _m = re.search(r"(\d+)%", _df)
        if _m and int(_m.group(1)) >= 85:
            problems.append(f"磁盘占用 {_m.group(1)}%（≥85%）")
    except Exception:
        pass

    # 保存报告
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(report_body)
    print(f"📝 报告已保存: {report_path}")

    # 邮件：仅异常时发送；正常只留档
    if problems:
        subject = f"❌ 寰宇听风 {today_str} 访问报告（异常）"
        body = "⚠️ 异常项:\n  - " + "\n  - ".join(problems) + "\n\n" + report_body
        send_email(subject, body, config)
    else:
        print("⏭️ 报告正常，跳过邮件（仅异常时发送）")

    print("✅ 报告生成完成")


if __name__ == "__main__":
    main()
