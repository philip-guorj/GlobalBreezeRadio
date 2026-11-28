#!/usr/bin/env python3
"""
BR Admin 管理后台 — admin.globalbreezeradio.com
FastAPI + Jinja2，端口 8300

启动: uvicorn admin_server:app --host 0.0.0.0 --port 8300
"""
import ast
import json
import logging
import os
import platform
import re
import secrets
import subprocess
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import quote

import httpx
import psycopg2
import psycopg2.extras
from fastapi import FastAPI, Form, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, FileResponse
from jinja2 import Environment, FileSystemLoader

from db_config import get_conn

# 运营看板实时指标（可选模块：缺失时看板路由给出提示，不影响其余后台功能）
try:
    from ops_metrics import collect_ops
    OPS_AVAILABLE = True
except ImportError:
    OPS_AVAILABLE = False
    collect_ops = None

logger = logging.getLogger("admin_server")

# 导入 AI 服务（可选）
try:
    from ai_service import ai_service
    AI_AVAILABLE = True
except ImportError:
    AI_AVAILABLE = False
    ai_service = None

# ========== 表配置 ==========
TABLE_CONFIG = {
    "users": {
        "title": "👥 用户",
        "pk": "id",
        "list_cols": ["id", "email", "name", "listen_count", "total_duration", "created_at", "last_login"],
        "edit_cols": ["email", "name"],
        "readonly_cols": ["id", "token", "token_exp", "created_at", "last_login"],
        "search_cols": ["u.email", "u.name", "u.device_id"],
        "display": "users",
        "count_sql": "SELECT COUNT(*) FROM users",
        "join_list": """SELECT u.id, u.email, u.name,
                  (SELECT COUNT(*) FROM user_history h WHERE h.user_id = u.id) AS listen_count,
                  (SELECT COALESCE(SUM(h.duration), 0) FROM user_history h WHERE h.user_id = u.id) AS total_duration,
                  u.created_at, u.last_login
                  FROM users u""",
        "list_display_cols": ["id", "email", "name", "listen_count", "total_duration", "created_at", "last_login"],
    },
    "stations": {
        "title": "📻 电台",
        "pk": "id",
        "list_cols": ["id", "name", "country", "state", "language", "clickcount", "lastcheckok", "is_active"],
        "edit_cols": ["name", "country", "countrycode", "state", "language", "tags", "url", "url_resolved", "homepage", "stream_type", "codec", "bitrate", "is_active", "loudness_db", "gain_db", "geo_lat", "geo_long", "audio_type"],
        "readonly_cols": ["id", "station_uuid", "created_at", "updated_at", "search_vector"],
        "search_cols": ["name", "country", "state", "language", "tags", "station_uuid"],
        "display": "电台",
        "count_sql": "SELECT COUNT(*) FROM stations",
    },
    "history": {
        "title": "📜 收听记录",
        "pk": "id",
        "table": "user_history",
        "list_cols": ["id", "user_id", "station_id", "ip_address", "played_at", "duration", "source"],
        "edit_cols": ["duration", "source"],
        "readonly_cols": ["id", "played_at", "user_id", "station_id", "ip_address"],
        "search_cols": [],
        "display": "收听记录",
        "count_sql": "SELECT COUNT(*) FROM user_history",
        "join_list": """SELECT uh.id, uh.user_id, u.email as user_email, uh.station_id,
          s.name as station_name, uh.nickname, uh.ip_address, uh.played_at, uh.duration, uh.source,
          uh.client_version
          FROM user_history uh
          LEFT JOIN users u ON u.id=uh.user_id
          LEFT JOIN stations s ON uh.station_id::text = s.station_uuid::text OR uh.station_id::text = s.id::text
          ORDER BY uh.id DESC""",
        "list_display_cols": ["station_name", "played_at", "user_email", "nickname", "client_version", "ip_address", "ip_region", "duration", "source", "id"],
    },
    "favorites": {
        "title": "⭐ 收藏",
        "pk": "id",
        "table": "user_favorites",
        "list_cols": ["id", "user_id", "station_id", "added_at"],
        "edit_cols": ["user_id", "station_id"],
        "readonly_cols": ["id", "added_at"],
        "search_cols": [],
        "display": "收藏",
        "count_sql": "SELECT COUNT(*) FROM user_favorites",
        "join_list": """SELECT uf.id, uf.user_id, u.email as user_email,
          uf.station_id, s.name as station_name, uf.added_at
          FROM user_favorites uf
          LEFT JOIN users u ON u.id=uf.user_id
          LEFT JOIN stations s ON s.id=uf.station_id
          ORDER BY uf.id DESC""",
        "list_display_cols": ["id", "user_email", "station_name", "added_at"],
    },
    "preferences": {
        "title": "⚙️ 用户偏好",
        "pk": "user_email",
        "table": "user_preferences",
        "list_cols": ["user_email", "preferred_audio_type", "preferred_energy", "preferred_pitch", "preferred_speech_ratio", "preferred_character", "analyzed_stations_count", "last_updated"],
        "edit_cols": ["preferred_audio_type", "preferred_energy", "preferred_pitch", "preferred_speech_ratio", "preferred_character"],
        "readonly_cols": ["user_email", "analyzed_stations_count", "last_updated"],
        "search_cols": ["user_email"],
        "display": "用户偏好",
        "count_sql": "SELECT COUNT(*) FROM user_preferences",
    },
    "listening_anon_log": {
        "title": "🎧 匿名收听",
        "pk": "id",
        "list_cols": ["id", "ip_address", "station_id", "played_at", "duration", "source"],
        "edit_cols": [],
        "readonly_cols": ["id", "ip_address", "station_id", "duration", "source", "played_at"],
        "search_cols": ["ip_address", "source"],
        "display": "匿名收听",
        "count_sql": "SELECT COUNT(*) FROM listening_anon_log",
        "join_list": """SELECT lal.id, lal.ip_address, lal.station_id,
          s.name as station_name, lal.played_at, lal.duration, lal.source, lal.client_version
          FROM listening_anon_log lal
          LEFT JOIN stations s ON s.id=lal.station_id
          ORDER BY lal.id DESC""",
        "list_display_cols": ["station_name", "played_at", "ip_address", "id", "ip_region", "duration", "source", "client_version"],
    },
    "station_share_log": {
        "title": "🔗 分享记录",
        "pk": "id",
        "list_cols": ["id", "ip_address", "user_id", "station_uuid", "shared_at"],
        "edit_cols": [],
        "readonly_cols": ["id", "ip_address", "user_id", "station_uuid", "short_code", "shared_at"],
        "search_cols": ["ip_address", "station_uuid"],
        "display": "分享记录",
        "count_sql": "SELECT COUNT(*) FROM station_share_log",
    },
    "invite_codes": {
        "title": "🎟️ 邀请码",
        "pk": "code",
        "list_cols": ["code", "vip_days", "quota", "used_count", "active", "expires_at", "created_at", "note"],
        "edit_cols": ["vip_days", "quota", "active", "expires_at", "note"],
        "readonly_cols": ["created_at", "used_count"],
        "search_cols": ["code", "note"],
        "display": "邀请码",
        "count_sql": "SELECT COUNT(*) FROM invite_codes",
        "order_by": "created_at DESC",
    },
    "station_reports": {
        "title": "⚠️ 举报记录",
        "pk": "id",
        "list_cols": ["id", "station_name", "reason", "detail", "contact_email", "device_id", "status", "review_note", "created_at"],
        "readonly_cols": ["id", "station_uuid", "station_name", "reason", "detail", "contact_email", "device_id", "ip_address", "created_at"],
        "search_cols": ["station_name", "reason", "status", "contact_email"],
        "display": "举报记录",
        "count_sql": "SELECT COUNT(*) FROM station_reports",
        "join_list": """SELECT r.id, COALESCE(s.name, r.station_name) as station_name, r.reason, r.detail,
                  r.contact_email, r.device_id, r.status, r.review_note, r.created_at
                  FROM station_reports r
                  LEFT JOIN stations s ON s.station_uuid = CASE
                      WHEN r.station_uuid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      THEN r.station_uuid::uuid ELSE NULL END
                  ORDER BY r.created_at DESC""",
        "list_display_cols": ["id", "station_name", "reason", "detail", "contact_email", "device_id", "status", "review_note", "created_at"],
        "order_by": "created_at DESC",
    },
}

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("admin_server")

# ========== 举报状态六态流转（2026-10-18，App Store 1.2 内容治理） ==========
# pending 待处理 → verified 已核实 → handled 已处置 → feedbacked 已反馈 → closed 处理完毕
# dismissed 已驳回（误报/无效，可从任意阶段进入）
REPORT_STATUSES = {
    "pending":    {"label": "待处理",   "fg": "#b45309", "bg": "#fef3c7"},
    "verified":   {"label": "已核实",   "fg": "#1d4ed8", "bg": "#dbeafe"},
    "handled":    {"label": "已处置",   "fg": "#6d28d9", "bg": "#ede9fe"},
    "feedbacked": {"label": "已反馈",   "fg": "#047857", "bg": "#d1fae5"},
    "closed":     {"label": "处理完毕", "fg": "#374151", "bg": "#e5e7eb"},
    "dismissed":  {"label": "已驳回",   "fg": "#6b7280", "bg": "#f3f4f6"},
}
# 处理结果反馈邮件：复用服务器 send_mail.py（与 hourly_health 同一机制）
SEND_MAIL_SCRIPT = os.getenv("BR_SEND_MAIL_SCRIPT", "/home/ubuntu/send_mail.py")

# ========== 配置 ==========
ADMIN_USER = os.getenv("BR_ADMIN_USER", "admin")
ADMIN_PASS = os.getenv("BR_ADMIN_PASSWORD", "br@dmin2026")
SESSION_HOURS = 12
REMOTE_DIR = "/var/www/breezeradio"

# ========== FastAPI ==========
app = FastAPI(title="BR Admin Panel", version="1.0")

# ========== 内存监控 ==========
MEMORY_MB_LIMIT = 384


def _start_memory_monitor():
    def _check():
        while True:
            try:
                with open("/proc/self/status") as f:
                    for line in f:
                        if line.startswith("VmRSS:"):
                            rss_mb = int(line.split()[1]) // 1024
                            if rss_mb > MEMORY_MB_LIMIT:
                                logger.warning(f"[memmon] RSS {rss_mb}MB > {MEMORY_MB_LIMIT}MB，主动退出")
                                os._exit(0)
                            break
            except Exception:
                pass
            time.sleep(60)
    t = threading.Thread(target=_check, daemon=True)
    t.start()
    logger.info(f"[memmon] 已启动，阈值 {MEMORY_MB_LIMIT}MB")


@app.on_event("startup")
def _on_startup():
    _start_memory_monitor()


@app.on_event("startup")
def _on_startup_schema():
    """新台登记审核：幂等 schema 兜底（分组容错，任一组失败不阻塞其他组）。

    station_submissions 可能由别的 DB 账号建（本账号无 ALTER 权限），故补列独立成组；
    admin_settings 由本账号自建，必须保证建成（否则审核页「登记开关」500）。
    """
    try:
        conn = get_conn()
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[startup] 新台登记审核 schema ensure 跳过（DB 未就绪）: {e}")
        return
    try:
        with conn.cursor() as cur:
            # 组1：登记表（已存在则 NOOP）
            try:
                cur.execute(open(Path(__file__).parent / "migrate_station_submissions.sql").read())
                conn.commit()
            except Exception as e:  # noqa: BLE001
                conn.rollback()
                logger.warning(f"[startup] 登记表迁移跳过: {e}")
            # 组2：播出时间列（stations/station_submissions；缺表属主权限时仅告警）
            try:
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT ''")
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_start TIME")
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_end TIME")
                cur.execute("ALTER TABLE stations ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT ''")
                cur.execute("ALTER TABLE stations ADD COLUMN IF NOT EXISTS broadcast_start TIME")
                cur.execute("ALTER TABLE stations ADD COLUMN IF NOT EXISTS broadcast_end TIME")
                conn.commit()
            except Exception as e:  # noqa: BLE001
                conn.rollback()
                logger.warning(f"[startup] 播出时间列兜底跳过（可能缺表属主权限）: {e}")
            # 组3：admin_settings 登记开关表（本账号可建，必须成功）
            try:
                cur.execute(
                    """CREATE TABLE IF NOT EXISTS admin_settings (
                           key        TEXT PRIMARY KEY,
                           value      TEXT NOT NULL DEFAULT '',
                           updated_at TIMESTAMP,
                           updated_by TEXT DEFAULT ''
                       )""")
                cur.execute(
                    "INSERT INTO admin_settings (key, value) VALUES ('station_register_enabled', 'true') "
                    "ON CONFLICT (key) DO NOTHING")
                conn.commit()
                logger.info("[startup] 新台登记审核 schema ensure 完成")
            except Exception as e:  # noqa: BLE001
                conn.rollback()
                logger.warning(f"[startup] admin_settings 创建失败（登记开关功能不可用）: {e}")
    finally:
        conn.close()

# ========== Jinja2 ==========
_tpl_dir = Path(__file__).parent / "admin_templates"
_env = Environment(loader=FileSystemLoader(str(_tpl_dir)), autoescape=True)

# 自定义过滤器
def fmt_bytes(n):
    if not n:
        return "-"
    for u in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024:
            return f"{n:.1f} {u}"
        n /= 1024
    return f"{n:.1f} PB"

def pct_color(n):
    if not n:
        return "green"
    n = float(n)
    return "red" if n >= 80 else "orange" if n >= 50 else "green"

def format_duration(seconds):
    """把秒数格式化为人类可读的收听时长，如 78 -> 1分18秒"""
    if seconds is None:
        return "-"
    try:
        s = int(seconds)
    except (TypeError, ValueError):
        return str(seconds)
    if s <= 0:
        return "-"
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    if h:
        return f"{h}小时{m}分"
    if m:
        return f"{m}分{sec}秒"
    return f"{sec}秒"

def format_hms(seconds):
    """把秒数格式化为小时显示，如 3661 -> 1.0小时（不含秒，统一以小时为单位）"""
    if seconds is None:
        return "-"
    try:
        s = int(seconds)
    except (TypeError, ValueError):
        return str(seconds)
    if s <= 0:
        return "0小时"
    return f"{s / 3600:.1f}小时"

def flag_of(cc):
    """国家/地区代码（如 CN）转地区 flag emoji（如 🇨🇳）"""
    if not cc or len(cc) != 2:
        return ""
    u = cc.upper()
    if len(u) != 2:
        return ""
    return chr(0x1F1E6 + ord(u[0]) - 65) + chr(0x1F1E6 + ord(u[1]) - 65)

_env.filters["fmt_bytes"] = fmt_bytes
_env.filters["pct_color"] = pct_color
_env.filters["format_duration"] = format_duration
_env.filters["format_hms"] = format_hms
_env.filters["flag_of"] = flag_of

# TIMESTAMPTZ → 北京时间显示：库内时间戳全部是 UTC 存储，后台查看者在北京，
# 任何直接打印时间戳的地方（日志行、时间列）统一 +8h 转北京时区再格式化。
from zoneinfo import ZoneInfo
_BJTZ = ZoneInfo("Asia/Shanghai")

def _bj_dt(v):
    """datetime(带 tz) → 北京时区；已是 naive 的（本地时间）原样返回。"""
    if v is None:
        return None
    if v.tzinfo is not None:
        return v.astimezone(_BJTZ)
    return v

def _bj_iso(v):
    """datetime(带 tz) → 北京时区 ISO 字符串；None → None。"""
    v = _bj_dt(v)
    return v.isoformat() if v else None

# 用户手填的时间窗（如「收听时长明细」的起止输入框）：查看者在北京，
# 填的是北京时间，转 UTC 后再交给查询（SQL 侧 NOW() 也是 UTC）。
def _bj_str_to_utc(s: str) -> str:
    """'YYYY-MM-DD HH:MM:SS'（北京时间）→ UTC 同格式字符串。"""
    from datetime import datetime as _dt
    t = _dt.strptime(s, "%Y-%m-%d %H:%M:%S").replace(tzinfo=_BJTZ)
    return t.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

# ========== IP 地理查询 ==========
_ip_region_cache: dict[str, tuple[str, float]] = {}
_IP_CACHE_TTL = 3600  # 1 小时缓存

def lookup_ip_region(ip: str) -> str:
    """根据 IP 查询地理位置（国家+地区+城市），返回如 '中国 广东省 深圳市'，失败返回空字符串"""
    if not ip or ip.startswith(("127.", "10.", "172.16.", "192.168.", "::1", "0.")):
        return ""
    now = time.time()
    if ip in _ip_region_cache:
        region, ts = _ip_region_cache[ip]
        if now - ts < _IP_CACHE_TTL:
            return region
    try:
        resp = httpx.get(f"http://ip-api.com/json/{ip}?lang=zh-CN", timeout=3.0)
        if resp.status_code == 200:
            data = resp.json()
            if data.get("status") == "success":
                parts = [p for p in [data.get("country", ""), data.get("regionName", ""), data.get("city", "")] if p]
                region = " ".join(parts)
                _ip_region_cache[ip] = (region, now)
                return region
    except Exception:
        pass
    _ip_region_cache[ip] = ("", now)
    return ""


def enrich_ip_regions(rows: list) -> None:
    """批量富化行中的 ip_address 字段，添加 ip_region"""
    for row in rows:
        ip = row.get("ip_address", "") or ""
        if ip:
            row["ip_region"] = lookup_ip_region(ip)
        else:
            row["ip_region"] = ""


# ========== 会话 ==========
SESSION_SECRET = os.getenv("BR_ADMIN_SECRET", "br-admin-secret-2026-change-me")

def make_session() -> str:
    """创建签名 token（无需服务器端存储，多 worker 兼容）"""
    import hmac, hashlib, base64
    expiry = datetime.utcnow() + timedelta(hours=SESSION_HOURS)
    payload = f"{ADMIN_USER}:{int(expiry.timestamp())}"
    sig = hmac.new(SESSION_SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()[:16]
    token = base64.urlsafe_b64encode(f"{payload}:{sig}".encode()).decode()
    return token

def check_session(token: str | None) -> bool:
    """验证签名 token"""
    if not token:
        return False
    try:
        import hmac, hashlib, base64
        decoded = base64.urlsafe_b64decode(token.encode()).decode()
        parts = decoded.rsplit(":", 2)
        if len(parts) != 3:
            return False
        user, ts_str, sig = parts
        payload = f"{user}:{ts_str}"
        expected_sig = hmac.new(SESSION_SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()[:16]
        if not hmac.compare_digest(sig, expected_sig):
            return False
        expiry = datetime.utcfromtimestamp(int(ts_str))
        if datetime.utcnow() > expiry:
            return False
        return True
    except Exception:
        return False

def require_admin(request: Request):
    token = request.cookies.get("admin_token")
    if not check_session(token):
        return RedirectResponse(url="/admin/login")
    return None


# ========== 辅助函数 ==========

def get_server_stats() -> dict:
    s = {}
    try:
        if os.name == "nt":
            # Windows 家服（迁移目标）：用 wmic 取 best-effort；任一命令缺失也不影响主 API
            try:
                out = subprocess.run(["wmic", "cpu", "get", "loadpercentage"],
                                     capture_output=True, text=True, timeout=5).stdout
                vals = [v.strip() for v in out.split("\n") if v.strip().isdigit()]
                if vals:
                    s["cpu_usage"] = float(vals[0])
            except Exception:
                pass
            try:
                out = subprocess.run(["wmic", "OS", "get", "TotalVisibleMemorySize,FreePhysicalMemory"],
                                     capture_output=True, text=True, timeout=5).stdout
                lines = [l.split() for l in out.split("\n")
                         if l.strip() and "Memory" not in l]
                if lines and len(lines[0]) >= 2:
                    tot = int(lines[0][0]) * 1024
                    free = int(lines[0][1]) * 1024
                    s.update(mem_total=tot, mem_used=tot - free, mem_avail=free)
                    s["mem_pct"] = round((tot - free) / tot * 100, 1)
            except Exception:
                pass
            try:
                drive = (Path(__file__).drive or "C:") + "\\"
                out = subprocess.run(
                    ["wmic", "logicaldisk", "where", f"caption='{drive}'",
                     "get", "size,freespace"],
                    capture_output=True, text=True, timeout=5).stdout
                lines = [l.split() for l in out.split("\n")
                         if l.strip() and "Size" not in l]
                if lines and len(lines[0]) >= 2:
                    tot = int(lines[0][1])
                    free = int(lines[0][0])
                    s.update(disk_total=tot, disk_used=tot - free,
                             disk_avail=free,
                             disk_pct=round((tot - free) / tot * 100, 1))
            except Exception:
                pass
            try:
                out = subprocess.run(["wmic", "os", "get", "lastbootuptime"],
                                     capture_output=True, text=True, timeout=5).stdout
                lines = [l.strip() for l in out.split("\n")
                         if l.strip() and "Boot" not in l]
                if lines:
                    s["uptime"] = lines[0][:14]  # yyyymmddHHMMSS
            except Exception:
                pass
            s["load_avg"] = None
        else:
            # Linux（现状生产，逻辑不变）
            out = subprocess.run(["top", "-bn1"], capture_output=True, text=True, timeout=5).stdout
            for line in out.split("\n"):
                if "%Cpu" in line or "Cpu(s)" in line:
                    parts = line.split(",")
                    idle = [p for p in parts if "id" in p]
                    if idle:
                        s["cpu_usage"] = round(100 - float(idle[0].strip().split()[0]), 1)
                    break
            out = subprocess.run(["free", "-b"], capture_output=True, text=True, timeout=5).stdout
            for line in out.split("\n"):
                if line.startswith("Mem:"):
                    p = line.split()
                    s.update(mem_total=int(p[1]), mem_used=int(p[2]), mem_avail=int(p[6]))
                    s["mem_pct"] = round((int(p[1]) - int(p[6])) / int(p[1]) * 100, 1)
                    break
            out = subprocess.run(["df", "-B1", REMOTE_DIR], capture_output=True, text=True, timeout=5).stdout
            for line in out.split("\n")[1:]:
                if line.strip():
                    p = line.split()
                    s.update(disk_total=int(p[1]), disk_used=int(p[2]), disk_avail=int(p[3]), disk_pct=float(p[4].replace("%","")))
                    break
            out = subprocess.run(["uptime", "-p"], capture_output=True, text=True, timeout=5).stdout.strip()
            s["uptime"] = out.replace("up ", "")
            out = subprocess.run(["cat", "/proc/loadavg"], capture_output=True, text=True, timeout=5).stdout.strip()
            s["load_avg"] = out.split()[:3]
    except Exception as e:
        logger.warning(f"获取服务器状态失败: {e}")
    return s

def get_db_stats() -> dict:
    d = {}
    try:
        conn = get_conn()
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM users"); d["user_count"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM stations"); d["station_count"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM user_history"); d["history_count"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM listening_anon_log"); d["anon_history_count"] = cur.fetchone()[0]
            d["total_history_count"] = d["history_count"] + d["anon_history_count"]
            cur.execute("SELECT COUNT(*) FROM user_favorites"); d["fav_count"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(DISTINCT user_id) FROM user_history WHERE played_at > NOW() - INTERVAL '7 days'"); d["active_users_7d"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(DISTINCT user_id) FROM user_entitlements WHERE is_active AND (expires_at IS NULL OR expires_at > NOW())"); d["vip_count"] = cur.fetchone()[0]
            cur.execute("SELECT COALESCE(SUM(amount),0) FROM vip_orders WHERE status='success' AND amount IS NOT NULL"); d["paid_amount"] = float(cur.fetchone()[0])
            cur.execute("SELECT pg_database_size('radiobreeze')"); d["db_size"] = cur.fetchone()[0]

            # ---- 新增：仪表盘分类指标 ----
            # 用户情况
            cur.execute("SELECT COUNT(*) FROM users WHERE created_at >= NOW() - INTERVAL '1 day'")
            d["today_new_users"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(DISTINCT user_id) FROM user_entitlements WHERE created_at >= NOW() - INTERVAL '1 day' AND is_active AND (expires_at IS NULL OR expires_at > NOW())")
            d["today_new_vip"] = cur.fetchone()[0]
            # 收听情况
            # 收听情况（anonymous 侧只统计未 merge 进账号的行，避免与 user_history 双计）
            cur.execute("SELECT COUNT(*) FROM (SELECT station_id FROM user_history WHERE station_id IS NOT NULL UNION SELECT station_id FROM listening_anon_log WHERE station_id IS NOT NULL AND merged_user_id IS NULL) s")
            d["listening_stations_total"] = cur.fetchone()[0]
            cur.execute("SELECT COALESCE(SUM(duration),0) FROM user_history"); d["listening_duration_total"] = cur.fetchone()[0]
            cur.execute("SELECT COALESCE(SUM(duration),0) FROM listening_anon_log WHERE merged_user_id IS NULL"); d["listening_duration_total"] += cur.fetchone()[0]
            cur.execute("SELECT COALESCE(SUM(duration),0) FROM user_history WHERE played_at >= NOW() - INTERVAL '24 hours'"); d["listening_duration_login_24h"] = cur.fetchone()[0]
            cur.execute("SELECT COALESCE(SUM(duration),0) FROM listening_anon_log WHERE played_at >= NOW() - INTERVAL '24 hours' AND merged_user_id IS NULL"); d["listening_duration_anon_24h"] = cur.fetchone()[0]
            d["listening_duration_24h"] = d["listening_duration_login_24h"] + d["listening_duration_anon_24h"]
            # 电台情况
            cur.execute("SELECT COUNT(*) FROM stations WHERE created_at >= NOW() - INTERVAL '24 hours'"); d["stations_24h_added"] = cur.fetchone()[0]
            cur.execute(
                "SELECT s.name, s.station_uuid, COUNT(*) AS plays FROM ("
                " SELECT station_id FROM user_history WHERE played_at >= NOW() - INTERVAL '24 hours'"
                " UNION ALL SELECT station_id FROM listening_anon_log WHERE played_at >= NOW() - INTERVAL '24 hours' AND merged_user_id IS NULL"
                ") t JOIN stations s ON s.id = t.station_id"
                " GROUP BY s.id, s.station_uuid, s.name ORDER BY plays DESC LIMIT 5"
            )
            d["top_stations_24h"] = [[r[0], r[1], int(r[2])] for r in cur.fetchall()]
            # 用户来源
            cur.execute("SELECT s.country, COUNT(*) AS plays FROM ("
                " SELECT station_id FROM user_history WHERE played_at >= NOW() - INTERVAL '24 hours'"
                " UNION ALL SELECT station_id FROM listening_anon_log WHERE played_at >= NOW() - INTERVAL '24 hours' AND merged_user_id IS NULL"
                ") t JOIN stations s ON s.id = t.station_id"
                " WHERE s.country IS NOT NULL AND s.country <> '' GROUP BY s.country ORDER BY plays DESC LIMIT 3"
            )
            d["login_countries_24h"] = [[r[0], int(r[1])] for r in cur.fetchall()]
            for _k, _src in [("login_devices_web","Web"),("login_devices_google_android","play"),("login_devices_android","Android"),("login_devices_ios","iOS")]:
                cur.execute("SELECT COUNT(*) FROM user_history WHERE source=%s", (_src,))
                d[_k] = cur.fetchone()[0]
        conn.close()
    except Exception as e:
        logger.warning(f"获取数据库统计失败: {e}")
    return d

def run_sql(sql: str, limit=200):
    sql = sql.strip()
    if not sql:
        return [], [], None, None
    try:
        conn = get_conn()
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql)
            if sql.upper().lstrip().startswith(("SELECT", "WITH", "EXPLAIN", "SHOW")):
                rows = cur.fetchmany(limit)
                conn.close()
                if not rows:
                    return [], [], None, None
                cols = list(rows[0].keys())
                data = [[str(r.get(c, ""))[:200] for c in cols] for r in rows]
                return cols, data, None, None
            conn.commit()
            aff = cur.rowcount
            conn.close()
            return [], [], None, f"✅ 执行成功，影响 {aff} 行"
    except Exception as e:
        return [], [], str(e), None

# 用户列表可排序列白名单：前端 sort 参数 -> SQL 排序表达式（严禁拼接任意列名）
USER_SORT_COLUMNS = {
    "id": "u.id",
    "email": "u.email",
    "name": "u.name",
    "device_id": "u.device_id",
    "created_at": "u.created_at",
    "last_login": "u.last_login",
    "listen_count": "listen_count",
    "fav_count": "fav_count",
    "total_duration": "total_duration",
    "vip_active": "vip_active",
    "vip_expires_at": "vip_expires_at",
}
USER_SORT_DEFAULT = "id"


def normalize_user_sort(sort: str, direction: str):
    """把前端排序参数收敛到白名单列 + asc/desc，返回 (sort_key, order_col, direction)。

    direction 一律返回小写（前端 URL/模板用），SQL 关键字在 get_users 里再转大写。
    """
    key = (sort or "").strip().lower()
    if key not in USER_SORT_COLUMNS:
        key = USER_SORT_DEFAULT
    direction = "asc" if (direction or "").strip().lower() == "asc" else "desc"
    return key, USER_SORT_COLUMNS[key], direction


def get_users(offset=0, limit=50, q="", sort="", direction="desc"):
    """服务端分页 + 服务端全量排序（排序作用于整张表，而非当前页）。"""
    _, order_col, direction = normalize_user_sort(sort, direction)
    order_dir = "ASC" if direction == "asc" else "DESC"
    conn = get_conn()
    where, params = "", []
    if q:
        like = f"%{q}%"
        where = "WHERE u.email ILIKE %s OR u.name ILIKE %s OR u.device_id ILIKE %s"
        params = [like, like, like]
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"SELECT COUNT(*) FROM users u {where}", params); total = cur.fetchone()["count"]
        cur.execute(f"""
            SELECT u.*,
              (SELECT COUNT(*) FROM user_history WHERE user_id=u.id) as listen_count,
              (SELECT SUM(COALESCE(duration, 0)) FROM user_history WHERE user_id=u.id) as total_duration,
              (SELECT COUNT(*) FROM user_favorites WHERE user_id=u.id) as fav_count,
              (SELECT bool_or(is_active AND (expires_at IS NULL OR expires_at > NOW()))
                 FROM user_entitlements ue WHERE ue.user_id=u.id) as vip_active,
              (SELECT MAX(expires_at) FROM user_entitlements ue
                 WHERE ue.user_id=u.id AND ue.is_active AND (ue.expires_at IS NULL OR ue.expires_at > NOW())) as vip_expires_at,
              (SELECT bool_or(is_active AND expires_at IS NULL)
                 FROM user_entitlements ue WHERE ue.user_id=u.id) as vip_permanent
            FROM users u {where}
            ORDER BY {order_col} {order_dir} NULLS LAST, u.id DESC
            LIMIT %s OFFSET %s
        """, params + [limit, offset])
        rows = cur.fetchall()
    conn.close()
    return rows, total

def get_analytics(period="7d"):
    interval = {"1d": "1 day", "7d": "7 days", "30d": "30 days", "90d": "90 days"}.get(period, "7 days")
    data = {}
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"SELECT DATE(played_at AT TIME ZONE 'Asia/Shanghai') as day, COUNT(*) as listens, COUNT(DISTINCT user_id) as users FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["daily_listens"] = cur.fetchall()
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' GROUP BY s.id,s.name,s.country ORDER BY listens DESC LIMIT 10")
        data["top_stations"] = cur.fetchall()
        cur.execute(f"SELECT s.country, COUNT(*) as listens FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' AND s.country!='' GROUP BY s.country ORDER BY listens DESC LIMIT 15")
        data["country_dist"] = cur.fetchall()
        cur.execute(f"SELECT EXTRACT(HOUR FROM played_at AT TIME ZONE 'Asia/Shanghai')::int as hour, COUNT(*) as listens FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY hour ORDER BY hour")
        data["hourly_dist"] = cur.fetchall()
        cur.execute(f"SELECT COUNT(*) as total_listens, COUNT(DISTINCT user_id) as unique_users, COUNT(DISTINCT station_id) as unique_stations FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["summary"] = cur.fetchone()
        # 匿名收听数据（仅统计未 merge 进账号的行，与 user_history 不重复）
        cur.execute(f"SELECT DATE(played_at AT TIME ZONE 'Asia/Shanghai') as day, COUNT(*) as listens, COUNT(DISTINCT ip_address) as anon_users FROM listening_anon_log WHERE merged_user_id IS NULL AND played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["anon_daily_listens"] = cur.fetchall()
        cur.execute(f"SELECT EXTRACT(HOUR FROM played_at AT TIME ZONE 'Asia/Shanghai')::int as hour, COUNT(*) as listens FROM listening_anon_log WHERE merged_user_id IS NULL AND played_at > NOW() - INTERVAL '{interval}' GROUP BY hour ORDER BY hour")
        data["anon_hourly_dist"] = cur.fetchall()
        cur.execute(f"SELECT COUNT(*) as total_listens, COUNT(DISTINCT ip_address) as unique_ips, COUNT(DISTINCT station_id) as unique_stations FROM listening_anon_log WHERE merged_user_id IS NULL AND played_at > NOW() - INTERVAL '{interval}'")
        data["anon_summary"] = cur.fetchone()
        # 匿名热门电台 Top 10
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens FROM listening_anon_log lal JOIN stations s ON s.id=lal.station_id WHERE lal.merged_user_id IS NULL AND lal.played_at > NOW() - INTERVAL '{interval}' GROUP BY s.id,s.name,s.country ORDER BY listens DESC LIMIT 10")
        data["anon_top_stations"] = cur.fetchall()

        # ============ 收听时长统计 ============
        # 登录用户时长汇总
        cur.execute(f"SELECT COALESCE(SUM(duration), 0) as total_seconds, COALESCE(AVG(duration), 0)::int as avg_seconds, COUNT(*) as listen_count FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["duration_summary"] = cur.fetchone()

        # 匿名用户时长汇总（仅未 merge）
        cur.execute(f"SELECT COALESCE(SUM(duration), 0) as total_seconds, COALESCE(AVG(duration), 0)::int as avg_seconds, COUNT(*) as listen_count FROM listening_anon_log WHERE merged_user_id IS NULL AND played_at > NOW() - INTERVAL '{interval}'")
        data["anon_duration_summary"] = cur.fetchone()

        # 每日时长趋势（登录）
        cur.execute(f"SELECT DATE(played_at AT TIME ZONE 'Asia/Shanghai') as day, COALESCE(SUM(duration), 0) as total_seconds FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["daily_duration"] = cur.fetchall()

        # 每日时长趋势（匿名，仅未 merge）
        cur.execute(f"SELECT DATE(played_at AT TIME ZONE 'Asia/Shanghai') as day, COALESCE(SUM(duration), 0) as total_seconds FROM listening_anon_log WHERE merged_user_id IS NULL AND played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["anon_daily_duration"] = cur.fetchall()

        # 按总时长排序的电台 TOP 10（登录）
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens, COALESCE(SUM(uh.duration), 0) as total_seconds, COALESCE(AVG(uh.duration), 0)::int as avg_seconds FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' AND uh.duration > 0 GROUP BY s.id,s.name,s.country ORDER BY total_seconds DESC LIMIT 10")
        data["top_stations_by_duration"] = cur.fetchall()

        # 按总时长排序的电台 TOP 10（匿名，仅未 merge）
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens, COALESCE(SUM(lal.duration), 0) as total_seconds, COALESCE(AVG(lal.duration), 0)::int as avg_seconds FROM listening_anon_log lal JOIN stations s ON s.id=lal.station_id WHERE lal.merged_user_id IS NULL AND lal.played_at > NOW() - INTERVAL '{interval}' AND lal.duration > 0 GROUP BY s.id,s.name,s.country ORDER BY total_seconds DESC LIMIT 10")
        data["anon_top_stations_by_duration"] = cur.fetchall()

        # ============ 字幕使用时长统计 ============
        # 数据来源：user_feature_events（前端 subtitle-client.js 上报）
        # feature='subtitle_use'，meta 为 JSON 字符串：{"durationSec": 120, "stationId": "32220", "localMode": false}
        # 每日汇总：柱状图数据
        cur.execute(f"""
            SELECT DATE(created_at AT TIME ZONE 'Asia/Shanghai') as day,
                   COUNT(*) as events,
                   COUNT(DISTINCT user_id) as users,
                   COALESCE(SUM((meta::jsonb->>'durationSec')::int), 0) as total_seconds,
                   COALESCE(AVG((meta::jsonb->>'durationSec')::int), 0)::int as avg_seconds
            FROM user_feature_events
            WHERE feature = 'subtitle_use'
              AND created_at > NOW() - INTERVAL '{interval}'
            GROUP BY day ORDER BY day
        """)
        data["subtitle_daily"] = cur.fetchall()
        # 字幕使用摘要卡片
        cur.execute(f"""
            SELECT COUNT(*) as events,
                   COUNT(DISTINCT COALESCE(NULLIF(user_id, ''), NULLIF(device_id, ''), ip_address)) as users,
                   COALESCE(SUM((meta::jsonb->>'durationSec')::int), 0) as total_seconds
            FROM user_feature_events
            WHERE feature = 'subtitle_use'
              AND created_at > NOW() - INTERVAL '{interval}'
        """)
        data["subtitle_summary"] = cur.fetchone() or {"events": 0, "users": 0, "total_seconds": 0}
    conn.close()
    return data


# ========== 实时收听 & 每小时收听时长（范围 B：仪表盘）==========

def get_realtime_listeners(window_s: int = 300) -> dict:
    """读 listening_active 最近 window_s 秒内活跃会话（客户端心跳 / proxy / CF 上报）。

    口径 = 「正在收听」的近似：客户端 listen-heartbeat.js 每 30s 打一次点，
    proxy/CF 在请求开始时打一次；窗口取 300s 是为了容忍长连接只开头报一次、
    以及心跳偶发抖动，避免听歌超过 90 秒就归零。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 惰性建表兜底（正式建表走 server/migrate_listening_active.sql / 启动 ensure）
            cur.execute(
                """CREATE TABLE IF NOT EXISTS listening_active (
                     session_key TEXT PRIMARY KEY, source TEXT NOT NULL, client_ip TEXT NOT NULL,
                     url TEXT, url_host TEXT, station_uuid TEXT,
                     last_seen TIMESTAMP NOT NULL DEFAULT NOW(), created_at TIMESTAMP NOT NULL DEFAULT NOW())"""
            )
            cur.execute(
                """SELECT count(*) AS sessions,
                          count(DISTINCT client_ip) AS listeners,
                          -- 「台」优先按 station_uuid 去重：HLS 的播放列表与音频分片
                          -- 常在不同域名，按 host 去重会把一个台拆成好几台；
                          -- 只有完全没有 uuid 的老数据才退回按 host 估。
                          CASE WHEN count(*) FILTER (WHERE COALESCE(station_uuid, '') <> '') > 0
                               THEN count(DISTINCT station_uuid) FILTER (WHERE COALESCE(station_uuid, '') <> '')
                               ELSE count(DISTINCT COALESCE(NULLIF(url_host, ''), split_part(session_key, '|', 3)))
                          END AS stations,
                          max(last_seen) AS last_update
                     FROM listening_active
                    WHERE last_seen > NOW() - make_interval(secs => %s)""",
                (window_s,),
            )
            row = cur.fetchone()

            # 明细：谁（掩码后的 IP）在听哪个台，供首屏滚动条展示
            cur.execute(
                """SELECT la.client_ip, la.source, la.last_seen,
                          EXTRACT(EPOCH FROM (NOW() - la.last_seen))::int AS age_s,
                          COALESCE(NULLIF(s.name, ''), NULLIF(la.url_host, ''), '未知电台') AS station_name,
                          COALESCE(s.countrycode, '') AS cc
                     FROM listening_active la
                     LEFT JOIN stations s
                            ON s.station_uuid::text = la.station_uuid
                            OR (la.station_uuid ~ '^[0-9]+$' AND s.id::text = la.station_uuid)
                    WHERE la.last_seen > NOW() - make_interval(secs => %s)
                    ORDER BY la.last_seen DESC
                    LIMIT 40""",
                (window_s,),
            )
            recent = []
            for r in cur.fetchall():
                ip = (r[0] or '').strip()
                if ':' in ip:                      # IPv6 只留前 4 段
                    parts = ip.split(':')
                    ip_mask = ':'.join(parts[:4]) + ':…'
                else:                              # IPv4 掩掉后两段
                    parts = ip.split('.')
                    ip_mask = '.'.join(parts[:2]) + '.*.*' if len(parts) == 4 else ip
                recent.append({
                    "client": ip_mask,
                    "source": r[1] or '',
                    "age_s": int(r[3]) if r[3] is not None else 0,
                    "station": r[4] or '未知电台',
                    "cc": (r[5] or '').strip(),
                })

        return {
            "listeners": int(row[1]) if row else 0,
            "sessions": int(row[0]) if row else 0,
            "stations": int(row[2]) if row else 0,
            "window_s": window_s,
            "last_update": str(row[3]) if row and row[3] else None,
            "recent": recent,
        }
    finally:
        conn.close()


def _login_shade(pct: int) -> str:
    """把登录占比（0-100）映射成从浅蓝到深蓝的连续色，越深 = 登录占比越高。

    用连续渐变而不是固定分档：真实数据里大多数小时都是「登录为主」，
    硬分档会让 24 根柱几乎同色，反而丢掉差异。
    """
    lo, hi = (207, 227, 253), (13, 59, 140)   # #cfe3fd -> #0d3b8c
    t = max(0, min(100, pct)) / 100
    r, g, b = (round(lo[i] + (hi[i] - lo[i]) * t) for i in range(3))
    return f"#{r:02x}{g:02x}{b:02x}"


def get_listening_hourly(range_key: str = "last24h") -> dict:
    """过去 24 小时每小时收听时长（滚动窗口，含当前这一小时）。

    登录 user_history + 匿名 listening_anon_log 合并，按整点 SUM(duration)。
    纯读库、不依赖前端上报。range_key 保留兼容签名，现在固定为滚动 24 小时。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 以库时间为锚点，避免 Python 时区与库会话时区不一致导致错位
            # played_at 是 timestamp without time zone（库会话时区 Asia/Shanghai），
            # 锚点必须同样转成无时区 timestamp，否则 aware/naive 字典键匹配不上，
            # 会出现「24 格全为 0」的假象。
            cur.execute("SELECT date_trunc('hour', NOW())::timestamp")
            anchor = cur.fetchone()[0]
            # 2026-11-22 起：时长聚合前按 (scope, session_id, station) 去重，
            # 避免同 session 的自动上报被拆成多行后重复计入（与 api_server 合并键对齐）。
            # 同时过滤 client='idle-farm' 的挂机打标行（挂机用户不计入时长）。
            # 并加「24h 内同 scope+station 只算 1 条 MAX(duration)」窗口约束：
            # 即使历史入库了 4 条 <7200s 的不同 session，也只取最大的一条，
            # 与上报侧「已有 ≥7200s 拒收」的语义对齐。
            cur.execute(
                """SELECT t.b AS bucket,
                           COALESCE(SUM(t.sec_user), 0)::bigint AS user_seconds,
                           COALESCE(SUM(t.sec_anon), 0)::bigint AS anon_seconds,
                           COALESCE(SUM(t.listens), 0)::bigint AS listens,
                           COALESCE(SUM(t.users), 0)::bigint AS approx_users
                      FROM (
                        SELECT b AS b, COALESCE(SUM(duration), 0) AS sec_user, 0 AS sec_anon,
                               COUNT(*) AS listens, COUNT(DISTINCT user_id) AS users
                          FROM (
                              SELECT b, user_id, MAX(duration) AS duration, station_id
                                FROM (
                                  SELECT date_trunc('hour', played_at) AS b, user_id,
                                         MAX(duration) AS duration, station_id
                                    FROM user_history
                                   WHERE played_at >= date_trunc('hour', NOW()) - INTERVAL '23 hours'
                                     AND client IS DISTINCT FROM 'idle-farm'
                                     AND session_id IS NOT NULL AND session_id <> ''
                                   GROUP BY 1, user_id, session_id, station_id
                                  UNION ALL
                                  SELECT date_trunc('hour', played_at) AS b, user_id,
                                         MAX(duration) AS duration, station_id
                                    FROM user_history
                                   WHERE played_at >= date_trunc('hour', NOW()) - INTERVAL '23 hours'
                                     AND client IS DISTINCT FROM 'idle-farm'
                                     AND (session_id IS NULL OR session_id = '')
                                   GROUP BY 1, user_id, station_id
                                ) _uh_sess
                               GROUP BY 1, user_id, station_id
                          ) _uh
                         GROUP BY 1
                        UNION ALL
                        SELECT b AS b, 0, COALESCE(SUM(duration), 0),
                               COUNT(*),
                               COUNT(DISTINCT who)
                          FROM (
                              SELECT b, who, MAX(duration) AS duration, station_id
                                FROM (
                                  SELECT date_trunc('hour', played_at) AS b,
                                         COALESCE(NULLIF(device_id, ''), ip_address) AS who,
                                         MAX(duration) AS duration, station_id
                                    FROM listening_anon_log
                                   WHERE merged_user_id IS NULL
                                     AND played_at >= date_trunc('hour', NOW()) - INTERVAL '23 hours'
                                     AND client IS DISTINCT FROM 'idle-farm'
                                     AND session_id IS NOT NULL AND session_id <> ''
                                   GROUP BY 1, who, station_id
                                  UNION ALL
                                  SELECT date_trunc('hour', played_at) AS b,
                                         COALESCE(NULLIF(device_id, ''), ip_address) AS who,
                                         MAX(duration) AS duration, station_id
                                    FROM listening_anon_log
                                   WHERE merged_user_id IS NULL
                                     AND played_at >= date_trunc('hour', NOW()) - INTERVAL '23 hours'
                                     AND client IS DISTINCT FROM 'idle-farm'
                                     AND (session_id IS NULL OR session_id = '')
                                   GROUP BY 1, who, station_id
                                ) _aal_sess
                               GROUP BY 1, who, station_id
                          ) _aal
                         GROUP BY 1
                      ) t
                     GROUP BY t.b
                     ORDER BY t.b"""
            )
            rows = cur.fetchall()
        by_bucket = {r[0]: r for r in rows}
        hours = []
        for i in range(23, -1, -1):
            b = anchor - timedelta(hours=i)
            r = by_bucket.get(b)
            u = int(r[1]) if r else 0
            a = int(r[2]) if r else 0
            total = u + a
            hours.append({
                "hour": b.hour,
                "hhmm": b.strftime("%H:00"),
                "label": b.strftime("%m-%d %H:00"),
                # 桶边界（库时区、无时区 timestamp 字符串），供前端点柱子下钻明细
                "from_iso": b.strftime("%Y-%m-%d %H:%M:%S"),
                "to_iso": (b + timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S"),
                "is_current": i == 0,
                "total_seconds": total,
                "user_seconds": u,
                "anon_seconds": a,
                # 登录用户占比（%），柱子颜色唯一的非冗余维度：越深 = 登录占比越高
                "login_pct": int(round(u * 100 / total)) if total else 0,
                "color": _login_shade(int(round(u * 100 / total))) if total else "#ececec",
                "listens": int(r[3]) if r else 0,
                "approx_users": int(r[4]) if r else 0,
            })
        total = sum(x["total_seconds"] for x in hours)
        return {
            "range": "last24h",
            "hours": hours,
            "start_label": hours[0]["hhmm"] if hours else "",
            "total_seconds": total,
            "day_total_seconds": total,  # 兼容旧模板键名
            "max_seconds": max((x["total_seconds"] for x in hours), default=0),
        }
    finally:
        conn.close()


# IP → 城市显示名（批量查询 + 内存缓存，供收听明细「听众」列展示）
# 复用 ip-api.com 免费 batch 端点（100/批，45 req/min），与 country_lang_map 同服务。
# GeoLite2-City.mmdb 实测城市/subdivision 全空，只有国家，故改用 ip-api。
_city_cache: dict = {}  # {ip: (label|None, ts)}
CITY_CACHE_TTL = 3600
CITY_BATCH_URL = "http://ip-api.com/batch?lang=zh-CN&fields=status,country,regionName,city,query"


def lookup_cities(ips) -> dict:
    """批量把 IP 解析成城市显示名：城市 > 省 > 国家；取不到则忽略。

    内存缓存 1 小时；私网/空 IP 跳过。查询失败不影响主流程（返回已缓存部分）。
    """
    now = time.time()
    result = {}
    pending = []
    seen = set()
    private_prefixes = ("127.", "10.", "172.16.", "192.168.", "::1", "0.")
    for ip in ips or []:
        if not ip or ip in seen:
            continue
        seen.add(ip)
        if ip.startswith(private_prefixes):
            continue
        if ip in _city_cache:
            label, ts = _city_cache[ip]
            if now - ts < CITY_CACHE_TTL:
                if label:
                    result[ip] = label
                continue
        pending.append(ip)

    for i in range(0, len(pending), 100):
        batch = pending[i:i + 100]
        try:
            resp = httpx.post(CITY_BATCH_URL, json=batch, timeout=10.0)
            if resp.status_code != 200:
                logger.warning("city batch HTTP %d", resp.status_code)
                continue
            items = resp.json()
            returned = set()
            for item in items:
                q = item.get("query")
                if not q:
                    continue
                returned.add(q)
                label = (item.get("city") or item.get("regionName")
                         or item.get("country") or "")
                _city_cache[q] = (label or None, now)
                if label:
                    result[q] = label
            # 接口未返回的 IP 也缓存空值，避免每次都重试
            for ip in batch:
                if ip not in returned:
                    _city_cache[ip] = (None, now)
        except Exception as e:
            logger.warning("city batch error: %s", e)
    return result


def get_listening_hour_detail(from_bj: str, to_bj: str, limit: int = 200) -> dict:
    """某一小时的收听明细（仪表盘点柱子下钻）。

    口径与 get_listening_hourly 完全一致：取 played_at ∈ [from, to) 的记录，
    时长按整条会话记在 played_at 所属小时，不做跨小时分摊——所以这里列出的
    记录之和 = 那根柱子的高度，不会出现「点进去对不上数」。

    2026-11-22 起：明细 / 合计 / 电台 Top 三处都按 (scope, session_id, station)
    去重（session_id 为空时退化为旧行为），避免同一 session 的自动上报被拆成
    多行后重复计入；同时明细表新增 session 列方便排查。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1) 拉出窗口内全部记录（含 session_id / user_id / device_id / ip），
            #    Python 侧按 (scope, dedup_key) 取 max(duration) 去重，再聚合。
            #    登录 scope_key = user_id；匿名 scope_key = device_id || ip。
            #    过滤 client='idle-farm' 的挂机打标行。
            cur.execute(
                """SELECT 'login' AS kind,
                          COALESCE(uh.user_id, 0)::text AS scope_key,
                          COALESCE(uh.session_id, '') AS session_key,
                          uh.station_id,
                          MAX(uh.duration) AS duration,
                          MAX(uh.played_at) AS played_at,
                          MAX(uh.client) AS client,
                          MAX(uh.client_version) AS client_version,
                          MAX(uh.source) AS source,
                          MAX(COALESCE(NULLIF(u.name, ''), NULLIF(uh.nickname, ''),
                                       NULLIF(u.email, ''), 'user#' || uh.user_id::text)) AS who,
                          MAX(COALESCE(uh.ip_address, '')) AS ip
                     FROM user_history uh
                     LEFT JOIN users u ON u.id = uh.user_id
                    WHERE uh.played_at >= %s::timestamp AT TIME ZONE 'Asia/Shanghai' AND uh.played_at < %s::timestamp AT TIME ZONE 'Asia/Shanghai'
                      AND uh.client IS DISTINCT FROM 'idle-farm'
                    GROUP BY 1, 2, 3, 4
                UNION ALL
                SELECT 'anon' AS kind,
                       COALESCE(NULLIF(lal.device_id, ''), lal.ip_address, 'anon')::text AS scope_key,
                       COALESCE(lal.session_id, '') AS session_key,
                       lal.station_id,
                       MAX(lal.duration) AS duration,
                       MAX(lal.played_at) AS played_at,
                       MAX(lal.client) AS client,
                       MAX(lal.client_version) AS client_version,
                       MAX(lal.source) AS source,
                       MAX(COALESCE(NULLIF(lal.ip_address, ''), NULLIF(lal.device_id, ''), '—')) AS who,
                       MAX(COALESCE(lal.ip_address, '')) AS ip
                  FROM listening_anon_log lal
                 WHERE lal.merged_user_id IS NULL AND lal.played_at >= %s::timestamp AT TIME ZONE 'Asia/Shanghai' AND lal.played_at < %s::timestamp AT TIME ZONE 'Asia/Shanghai'
                   AND lal.client IS DISTINCT FROM 'idle-farm'
                 GROUP BY 1, 2, 3, 4""",
                (from_bj, to_bj, from_bj, to_bj),
            )
            raw = cur.fetchall()

            # Python 侧 24h 窗口约束：同 (scope, station) 只保留 1 条 MAX(duration)
            # 即使历史入库了 4 条 <7200s 的不同 session，也只算最大的一条，
            # 与上报侧「已有 ≥7200s 拒收」的语义对齐。
            # 注意：明细表展示的是窗口内的实际记录（已按 session 去重），
            # 但合计 / Top / listens / people 按 24h 约束后的行数算，
            # 保证「明细之和 = 柱子高度」。
            from collections import defaultdict
            scope_station = defaultdict(list)
            for r in raw:
                kind, scope_key, session_key, station_id, duration, played_at, client, cv, source, who, ip = r
                scope_station[(kind, scope_key, station_id)].append(r)
            capped_rows = []
            for key, rows in scope_station.items():
                # 取 MAX(duration) 行
                best = max(rows, key=lambda r: int(r[4] or 0))
                capped_rows.append(best)
            deduped = capped_rows
            # 明细表仍展示窗口内全部 deduped 行（按 session 去重），
            # 但合计 / Top / listens / people 用 capped_rows
            # 为保持「明细之和 = 柱子」，明细也只显示 capped 行
            records_source = capped_rows

            # 聚合：kind -> (listens, seconds, people)
            agg = {"login": [0, 0, set()], "anon": [0, 0, set()]}
            for r in capped_rows:
                kind, scope_key, session_key, station_id, duration, played_at, client, cv, source, who, ip = r
                duration = int(duration or 0)
                if kind == "login":
                    agg["login"][0] += 1
                    agg["login"][1] += duration
                    agg["login"][2].add(scope_key)
                else:
                    agg["anon"][0] += 1
                    agg["anon"][1] += duration
                    agg["anon"][2].add(scope_key)

            u = int(agg["login"][1]); a = int(agg["anon"][1])
            n = int(agg["login"][0]) + int(agg["anon"][0])
            p = len(agg["login"][2]) + len(agg["anon"][2])

            # 电台 Top：按 24h 约束后的行再 SUM
            station_sec = defaultdict(int)
            station_listens = defaultdict(int)
            for r in capped_rows:
                station_sec[r[3]] += int(r[4] or 0)
                station_listens[r[3]] += 1
            stations_total = len(station_sec)
            top_pairs = sorted(station_sec.items(), key=lambda x: -x[1])[:10]
            cur.execute(
                """SELECT id, name, country FROM stations WHERE id = ANY(%s)""",
                ([s for s,_ in top_pairs],),
            )
            name_map = {r[0]: (r[1], r[2]) for r in cur.fetchall()}
            top_stations = []
            for sid, sec in top_pairs:
                name, country = name_map.get(sid, ('（电台已删除）', ''))
                top_stations.append({
                    "name": name or "（已删除）",
                    "country": country or "",
                    "seconds": int(sec or 0),
                    "listens": int(station_listens.get(sid, 0)),
                })

            # 明细表：按 played_at DESC，取前 limit 条（只显示 24h 约束后的行）
            capped_sorted = sorted(capped_rows, key=lambda r: r[5] or 0, reverse=True)
            records = []
            for r in capped_sorted[:limit]:
                kind, scope_key, session_key, station_id, duration, played_at, client, cv, source, who, ip = r
                # 明细时刻按北京时区显示（played_at 是 TIMESTAMPTZ，UTC 存储）
                _p = _bj_dt(played_at)
                records.append({
                    "played_at": _p.strftime("%H:%M:%S") if _p else "",
                    "duration": int(duration or 0),
                    "kind": kind,
                    "who": who or "—",
                    "ip": ip or "",
                    "city": "",
                    "station_id": station_id,
                    "station": f"#{station_id}",  # 占位，下面 JOIN 补真名
                    "country": "",
                    "client": client or "",
                    "version": cv or "",
                    "source": source or "",
                    "session": session_key or "",
                })
            # 把 station_id 补真名（一次 JOIN，避免 N+1）
            if records:
                sids = [r["station_id"] for r in records]
                cur.execute(
                    """SELECT id, name, country FROM stations WHERE id = ANY(%s)""",
                    (sids,),
                )
                smap = {r[0]: (r[1], r[2]) for r in cur.fetchall()}
                for rec in records:
                    nm, cty = smap.get(rec["station_id"], (None, ""))
                    rec["station"] = nm or "（已删除）"
                    rec["country"] = cty or ""
                # IP → 城市（一次批量查询，避免 N+1；失败不影响明细）
                city_map = lookup_cities([rec["ip"] for rec in records])
                for rec in records:
                    rec["city"] = city_map.get(rec["ip"], "")

        total = u + a
        return {
            "from": from_bj,
            "to": to_bj,
            "label": from_bj[5:10] + " " + from_bj[11:16] + " – " + to_bj[11:16],
            "total_seconds": total,
            "user_seconds": u,
            "anon_seconds": a,
            "login_pct": int(round(u * 100 / total)) if total else 0,
            "listens": n,
            "people": p,
            "stations": stations_total,
            "top_stations": top_stations,
            "records": records,
            "records_truncated": len(capped_sorted) > limit,
        }
    finally:
        conn.close()

def get_listening_daily(days: int = 30) -> dict:
    """过去 N 天每天收听时长（日视图柱状图用）。

    登录 user_history + 匿名 listening_anon_log 合并，按日 SUM(duration)。
    纯读库，不依赖前端上报。日锚点用 date_trunc('day', NOW())::timestamp，
    避免 Python 时区与库会话时区不一致错位（参照 get_listening_hourly 锚点规则）。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT date_trunc('day', NOW())::timestamp"
            )
            anchor = cur.fetchone()[0]
            days_back = days - 1
            cur.execute(
                """SELECT t.d AS d,
                           COALESCE(SUM(t.sec_user), 0)::bigint AS sec_user,
                           COALESCE(SUM(t.sec_anon), 0)::bigint AS sec_anon
                     FROM (
                       SELECT date_trunc('day', played_at)::timestamp AS d,
                              COALESCE(SUM(duration), 0)::bigint AS sec_user, 0 AS sec_anon
                         FROM user_history
                        WHERE played_at >= date_trunc('day', NOW()) - INTERVAL '%d days'
                        GROUP BY 1
                       UNION ALL
                       SELECT date_trunc('day', played_at)::timestamp,
                              0, COALESCE(SUM(duration), 0)::bigint
                         FROM listening_anon_log
                        WHERE merged_user_id IS NULL
                          AND played_at >= date_trunc('day', NOW()) - INTERVAL '%d days'
                        GROUP BY 1
                     ) t
                    GROUP BY t.d
                    ORDER BY t.d""" % (days_back, days_back)
            )
            rows = cur.fetchall()
        by_day = {r[0]: r for r in rows}
        days_list = []
        for i in range(days - 1, -1, -1):
            d = anchor - timedelta(days=i)
            r = by_day.get(d)
            u = int(r[1]) if r else 0
            a = int(r[2]) if r else 0
            days_list.append({
                "label": d.strftime("%m-%d"),
                "total_seconds": u + a,
                "user_seconds": u,
                "anon_seconds": a,
                "login_pct": int(round(u * 100 / (u + a))) if (u + a) else 0,
                "color": _login_shade(int(round(u * 100 / (u + a)))) if (u + a) else "#ececec",
            })
        total = sum(x["total_seconds"] for x in days_list)
        peak = max(days_list, key=lambda x: x["total_seconds"]) if days_list else None
        return {
            "range": "last%d" % days,
            "days": days_list,
            "start_label": "%s-%02d" % (anchor.year, anchor.month),
            "total_seconds": total,
            "max_seconds": max((x["total_seconds"] for x in days_list), default=0),
            "peak": peak,
            "peak_label": peak["label"] if peak else "",
        }
    finally:
        conn.close()


# ========== 数据库管理 CRUD ==========

def get_table_name(table_key: str) -> str:
    """获取实际表名（有些用别名）"""
    cfg = TABLE_CONFIG.get(table_key, {})
    return cfg.get("table", table_key)

def get_column_info(table_name: str) -> list[dict]:
    """获取表的列信息"""
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute("""
            SELECT column_name, data_type, is_nullable, column_default
            FROM information_schema.columns
            WHERE table_name = %s AND table_schema = 'public'
            ORDER BY ordinal_position
        """, (table_name,))
        cols = cur.fetchall()
    conn.close()
    return cols


_TEXT_TYPES = ("text", "character varying", "character", "varchar", "char", "citext")
_TRUE_VALUES = {"true", "t", "1", "yes", "on"}

#: 需要规范成合法 JSON 文本的列类型
_JSON_TYPES = ("json", "jsonb")


def _json_text(v):
    """把任意形态的 JSON 值规范成合法 JSON 文本。

    背景：后台编辑表单提交上来的是字符串，而 JSONB 列回填进表单时曾用
    Jinja 直接渲染 Python dict，得到 `{'mixed': 3}`（单引号）——写回 jsonb
    列会报 "invalid input syntax for type json ... Token \\"'\\" is invalid"。
    这里做兜底：dict/list 直接序列化；字符串先按 JSON 解析校验，失败再尝试
    用 literal_eval 修复 Python repr（历史表单/导出的脏写法）。
    """
    if v is None:
        return None
    if isinstance(v, (dict, list, bool, int, float)):
        return json.dumps(v, ensure_ascii=False)
    s = str(v).strip()
    if s == "":
        return None
    try:
        json.loads(s)
        return s
    except (ValueError, TypeError):
        pass
    try:
        repaired = ast.literal_eval(s)
    except (ValueError, SyntaxError, TypeError):
        raise ValueError(f"不是合法 JSON（{s[:60]}）")
    return json.dumps(repaired, ensure_ascii=False)


def _form_value(data_type: str, v):
    """编辑表单回填值：JSON/JSONB 列序列化成合法 JSON 文本，其余原样。"""
    if v is None:
        return ""
    if (data_type or "").lower() in _JSON_TYPES and not isinstance(v, str):
        try:
            return json.dumps(v, ensure_ascii=False)
        except (TypeError, ValueError):
            return ""
    return v


def coerce_for_db(data_type: Optional[str], v):
    """把表单提交的字符串按列类型转换成数据库可接受的值。

    表单所有字段都以字符串提交，空串 '' 直接写进 INTEGER / TIMESTAMPTZ / BOOLEAN /
    JSONB 列会触发 "invalid input syntax for type ..."，这是编辑记录报错的根因。
    文本类列保留空串，其余类型的空串一律转成 NULL（等价于"清空该字段"）。
    """
    dt = (data_type or "").lower()
    if v is None:
        return None
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return "" if any(t in dt for t in _TEXT_TYPES) else None
        if dt == "boolean":
            return s.lower() in _TRUE_VALUES
        if dt in _JSON_TYPES:
            return _json_text(s)
        return s
    return v


def column_types(table_name: str) -> dict:
    """列名 -> 数据类型"""
    return {c["column_name"]: c["data_type"] for c in get_column_info(table_name)}


def ts_columns(table_key: str, list_cols: list, rows: list) -> list:
    """DB 浏览页：哪些显示列是时间类、应拆成「日期 / 时间」两列。

    双重判定：① 任一行的值本身是 datetime；② 基础表该列声明为 timestamp。
    值可能是全 NULL 时靠 ② 兜底；join 查询的计算列查不到声明则跳过，无害。
    """
    found = {c for c in list_cols if any(isinstance(r.get(c), datetime) for r in rows)}
    try:
        types = column_types(get_table_name(table_key))
        for c in list_cols:
            if c in types and "timestamp" in types[c].lower():
                found.add(c)
    except Exception:  # noqa: BLE001
        pass
    return [c for c in list_cols if c in found]


def fetch_rows(table_key: str, offset=0, limit=50, q="", status=""):
    """获取表数据（支持搜索、状态筛选和分页）

    status: 仅举报记录表生效（六态筛选）；其他表忽略。
    """
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    pk = cfg["pk"]

    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 查询数据
        if "join_list" in cfg:
            base_sql = cfg["join_list"]
            list_cols = cfg.get("list_display_cols", cfg["list_cols"])
        else:
            list_cols = cfg["list_cols"]
            base_sql = f"SELECT {', '.join(list_cols)} FROM {real_table}"

        # join_list 可能自带 ORDER BY：先切出来，筛选条件必须插在它之前，
        # 否则 "ORDER BY xxx WHERE ..." 语法错误（旧版拼 WHERE 也踩过同样的坑）
        order_idx = base_sql.upper().rfind("ORDER BY")
        if order_idx != -1:
            base_head, base_tail = base_sql[:order_idx], base_sql[order_idx:]
        else:
            base_head, base_tail = base_sql, ""

        # 组装筛选条件（搜索 + 状态），同一组条件同时用于数据与计数，
        # 修正旧版「计数不跟随搜索/筛选」导致的分页口径不一致
        conds, cond_params = [], []
        search_cols = cfg.get("search_cols", [])
        if q and search_cols:
            like_parts = [f"CAST({c} AS TEXT) ILIKE %s" for c in search_cols]
            conds.append("(" + " OR ".join(like_parts) + ")")
            cond_params += [f"%{q}%"] * len(search_cols)
        if status and table_key == "station_reports":
            # 用限定名 r.status，避免与 join 别名列歧义
            conds.append("r.status = %s")
            cond_params.append(status)
        if conds:
            cond_sql = " AND ".join(conds)
            if "WHERE" in base_head.upper():
                base_head += f" AND {cond_sql}"
            else:
                base_head += f" WHERE {cond_sql}"
            count_sql = f"SELECT COUNT(*) FROM ({base_head}) AS _c"
        else:
            count_sql = cfg.get("count_sql", f"SELECT COUNT(*) FROM {real_table}")
        cur.execute(count_sql, cond_params)
        total = cur.fetchone()[cur.description[0][0]]

        # 数据 SQL：head(含条件) + tail(排序) + LIMIT/OFFSET
        data_sql = base_head + base_tail
        if "ORDER BY" not in data_sql.upper():
            data_sql += f" ORDER BY {cfg.get('order_by', pk + ' DESC')}"
        data_sql += " LIMIT %s OFFSET %s"
        cur.execute(data_sql, cond_params + [limit, offset])
        rows = cur.fetchall()
    conn.close()
    return rows, total, list_cols

def fetch_one(table_key: str, record_id):
    """获取单条记录"""
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    pk = cfg["pk"]
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"SELECT * FROM {real_table} WHERE {pk} = %s", (record_id,))
        row = cur.fetchone()
    conn.close()
    return row

def insert_record(table_key: str, data: dict):
    """插入记录"""
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    types = column_types(real_table)
    cols = []
    vals = []
    for k, v in data.items():
        if k in cfg.get("readonly_cols", []):
            continue
        try:
            coerced = coerce_for_db(types.get(k), v)
        except ValueError as e:
            return None, f"字段 {k}: {e}"
        cols.append(k)
        vals.append(coerced)
    if not cols:
        return None, "没有可插入的字段"
    placeholders = ", ".join(["%s"] * len(cols))
    col_str = ", ".join(cols)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"INSERT INTO {real_table} ({col_str}) VALUES ({placeholders}) RETURNING {cfg['pk']}", vals)
            new_id = cur.fetchone()[cfg['pk']]
            conn.commit()
        conn.close()
        return new_id, None
    except Exception as e:
        conn.rollback()
        conn.close()
        return None, str(e)

def update_record(table_key: str, record_id, data: dict):
    """更新记录"""
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    pk = cfg["pk"]
    types = column_types(real_table)
    sets = []
    vals = []
    for k, v in data.items():
        if k in cfg.get("readonly_cols", []) or k == pk:
            continue
        try:
            coerced = coerce_for_db(types.get(k), v)
        except ValueError as e:
            return False, f"字段 {k}: {e}"
        sets.append(f"{k} = %s")
        vals.append(coerced)
    if not sets:
        return False, "没有可修改的字段"
    vals.append(record_id)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE {real_table} SET {', '.join(sets)} WHERE {pk} = %s", vals)
            conn.commit()
        conn.close()
        return True, None
    except Exception as e:
        conn.rollback()
        conn.close()
        return False, str(e)

def delete_record(table_key: str, record_id):
    """删除记录"""
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    pk = cfg["pk"]
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(f"DELETE FROM {real_table} WHERE {pk} = %s", (record_id,))
            conn.commit()
        conn.close()
        return True, None
    except Exception as e:
        conn.rollback()
        conn.close()
        return False, str(e)


# ========== 路由 ==========

@app.get("/admin/login")
def login_page(error: str = ""):
    tpl = _env.get_template("login.html")
    return HTMLResponse(tpl.render(error=error))

@app.post("/admin/login")
def login_post(username: str = Form(...), password: str = Form(...)):
    if username == ADMIN_USER and password == ADMIN_PASS:
        tok = make_session()
        resp = RedirectResponse(url="/admin/", status_code=302)
        resp.set_cookie("admin_token", tok, httponly=True, max_age=SESSION_HOURS * 3600, secure=True, samesite="lax")
        return resp
    tpl = _env.get_template("login.html")
    return HTMLResponse(tpl.render(error="用户名或密码错误"))

@app.get("/admin/logout")
def logout():
    resp = RedirectResponse(url="/admin/login", status_code=302)
    resp.delete_cookie("admin_token")
    return resp

@app.get("/admin/", response_class=HTMLResponse)
def dashboard(request: Request):
    redir = require_admin(request)
    if redir:
        return redir
    svr = get_server_stats()
    db = get_db_stats()
    listening = get_listening_hourly("last24h")
    listening30 = get_listening_daily(30)
    tpl = _env.get_template("dashboard.html")
    return HTMLResponse(tpl.render(section="dashboard", svr=svr, db=db, listening=listening, listening30=listening30))


@app.get("/admin/api/listening/realtime")
def listening_realtime_api(request: Request, window: int = 300):
    """实时收听数（客户端心跳 + proxy/CF 上报），前端轮询。"""
    redir = require_admin(request)
    if redir:
        return redir
    return get_realtime_listeners(window)


@app.get("/admin/api/listening/hourly")
def listening_hourly_api(request: Request, range_key: str = "last24h"):
    """过去 24 小时每小时收听时长（滚动 24 格），纯读库。"""
    redir = require_admin(request)
    if redir:
        return redir
    return get_listening_hourly(range_key)


@app.get("/admin/api/listening/hour")
def listening_hour_api(request: Request, frm: str = Query(..., alias="from"), to: str = Query(...)):
    """某一小时的收听明细（仪表盘点柱下钻）。口径与 hourly 统计完全一致。"""
    redir = require_admin(request)
    if redir:
        return redir

    def _parse(s: str):
        # 用户填的是北京时间，打北京时区标记（跨度校验在两个北京时刻上做，语义不变）
        return datetime.fromisoformat(s.strip().replace("T", " ")).replace(tzinfo=_BJTZ)

    try:
        start, end = _parse(frm), _parse(to)
    except Exception:
        return JSONResponse({"detail": "时间格式应为 YYYY-MM-DD HH:MM:SS"}, status_code=400)
    if end <= start or (end - start) > timedelta(hours=3):
        return JSONResponse({"detail": "时间窗非法（需 0 < 跨度 ≤ 3 小时）"}, status_code=400)
    return get_listening_hour_detail(
        start.strftime("%Y-%m-%d %H:%M:%S"),
        end.strftime("%Y-%m-%d %H:%M:%S")
    )

@app.get("/admin/users", response_class=HTMLResponse)
def users_page(request: Request, offset: int = 0, limit: int = 50, q: str = "",
               sort: str = "", sort_dir: str = Query("desc", alias="dir"),
               msg: str = "", msg_type: str = "ok"):
    redir = require_admin(request)
    if redir:
        return redir
    # 排序收敛到白名单列，并作用在整张表（服务端 ORDER BY），不是当前页
    sort, _, sort_dir = normalize_user_sort(sort, sort_dir)
    users, total = get_users(offset, limit, q, sort, sort_dir)
    tpl = _env.get_template("users.html")
    return HTMLResponse(tpl.render(section="users", users=users, total=total,
                                   offset=offset, limit=limit, q=q, msg=msg, msg_type=msg_type,
                                   sort=sort, dir=sort_dir))


def _users_list_query(request: Request) -> str:
    """保留用户列表的搜索/排序状态，供编辑等操作后的重定向使用。"""
    parts = []
    q = (request.query_params.get("q") or "").strip()
    sort = (request.query_params.get("sort") or "").strip()
    sort_dir = (request.query_params.get("dir") or "").strip()
    if sort:
        parts.append(f"sort={quote(sort)}")
        parts.append(f"dir={quote(sort_dir or 'desc')}")
    if q:
        parts.append(f"q={quote(q)}")
    return ("&" + "&".join(parts)) if parts else ""


@app.post("/admin/users/{user_id}/edit")
async def users_edit(request: Request, user_id: int):
    """编辑用户邮箱/名称（统一用户管理入口）"""
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    qs = _users_list_query(request)
    email = (form.get("email") or "").strip()
    name = (form.get("name") or "").strip()
    if not email:
        return RedirectResponse(url=f"/admin/users?msg={quote('邮箱不能为空')}&msg_type=err{qs}", status_code=302)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET email=%s, name=%s WHERE id=%s", (email, name, user_id))
            if cur.rowcount == 0:
                conn.rollback()
                conn.close()
                return RedirectResponse(url=f"/admin/users?msg={quote('用户不存在')}&msg_type=err{qs}", status_code=302)
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        return RedirectResponse(url=f"/admin/users?msg={quote(str(e))}&msg_type=err{qs}", status_code=302)
    conn.close()
    return RedirectResponse(url=f"/admin/users?msg={quote('用户已更新')}&msg_type=ok{qs}", status_code=302)


@app.post("/admin/users/{user_id}/delete")
async def users_delete(request: Request, user_id: int):
    """删除用户，并级联删除其全部关联数据（收听记录/收藏/会员等）

    通过 information_schema 找出所有含 user_id 列的子表，先清子表再删主表，
    保证无外键冲突；收听记录(user_history)随之删除。
    """
    redir = require_admin(request)
    if redir:
        return redir
    qs = _users_list_query(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT c.table_name
                FROM information_schema.columns c
                JOIN information_schema.tables t
                  ON t.table_schema = c.table_schema AND t.table_name = c.table_name
                WHERE c.table_schema = 'public'
                  AND c.column_name = 'user_id'
                  AND c.table_name != 'users'
            """)
            child_tables = [r[0] for r in cur.fetchall()]
            # 每个子表独立保存点：某张表删除失败时只回退该步，不污染整笔事务
            cur.execute("SAVEPOINT br_del")
            for tbl in child_tables:
                try:
                    cur.execute(f'DELETE FROM "{tbl}" WHERE user_id = %s', (user_id,))
                except Exception:
                    cur.execute("ROLLBACK TO SAVEPOINT br_del")
                    cur.execute("SAVEPOINT br_del")
            cur.execute("DELETE FROM users WHERE id = %s", (user_id,))
            if cur.rowcount == 0:
                conn.rollback()
                conn.close()
                return RedirectResponse(url=f"/admin/users?msg={quote('用户不存在')}&msg_type=err{qs}", status_code=302)
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        return RedirectResponse(url=f"/admin/users?msg={quote('删除失败: ' + str(e))}&msg_type=err{qs}", status_code=302)
    conn.close()
    return RedirectResponse(url=f"/admin/users?msg={quote('用户已删除（含全部关联数据）')}&msg_type=ok{qs}", status_code=302)


@app.get("/admin/api/user/{user_id}/detail")
def user_detail(user_id: int):
    """获取用户详细信息（登录记录、收听记录、收藏列表）"""
    conn = get_conn()
    detail = {}
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 用户基本信息
            cur.execute("""
                SELECT id, email, name, device_id, created_at, last_login,
                       (SELECT COUNT(*) FROM user_history WHERE user_id=%s) as listen_count,
                       (SELECT COUNT(*) FROM user_favorites WHERE user_id=%s) as fav_count
                FROM users WHERE id = %s
            """, (user_id, user_id, user_id))
            row = cur.fetchone()
            if not row:
                return {"error": "用户不存在"}
            detail["user"] = {k: (_bj_iso(v) if (isinstance(v, datetime) and v.tzinfo is not None) else (v.isoformat() if hasattr(v, 'isoformat') else str(v))) for k, v in row.items()}

            # 最近登录记录（从 user_history 中的收听行为推断）
            cur.execute("""
                SELECT DATE(played_at AT TIME ZONE 'Asia/Shanghai') as time, COUNT(*) as listens, COUNT(DISTINCT station_id) as stations
                FROM user_history WHERE user_id = %s
                GROUP BY DATE(played_at AT TIME ZONE 'Asia/Shanghai')
                ORDER BY DATE(played_at AT TIME ZONE 'Asia/Shanghai') DESC LIMIT 30
            """, (user_id,))
            detail["login_history"] = [{k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in r.items()} for r in cur.fetchall()]

            # 最近收听记录
            cur.execute("""
                SELECT uh.id, uh.station_id, s.name as station_name, uh.played_at, uh.duration, uh.source, uh.ip_address, uh.client_version
                FROM user_history uh
                LEFT JOIN stations s ON s.id = uh.station_id
                WHERE uh.user_id = %s
                ORDER BY uh.id DESC LIMIT 50
            """, (user_id,))
            recent = cur.fetchall()
            for r in recent:
                ip = r.get("ip_address") or ""
                if ip:
                    r["ip_region"] = lookup_ip_region(ip)
                else:
                    r["ip_region"] = ""
            detail["recent_history"] = [{k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in r.items()} for r in recent]

            # 收藏列表
            cur.execute("""
                SELECT uf.id, uf.station_id, s.name as station_name, uf.added_at
                FROM user_favorites uf
                LEFT JOIN stations s ON s.id = uf.station_id
                WHERE uf.user_id = %s
                ORDER BY uf.id DESC LIMIT 50
            """, (user_id,))
            detail["favorites"] = [{k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in r.items()} for r in cur.fetchall()]
    except Exception as e:
        detail["error"] = str(e)
    finally:
        conn.close()
    return detail


@app.get("/admin/api/user/{user_id}/profile")
def user_profile(user_id: int):
    """获取用户画像：常听 Top 10、收藏统计、AI 分析报告"""
    conn = get_conn()
    profile = {}
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 用户基本信息
            cur.execute("""
                SELECT id, email, name, device_id, created_at, last_login,
                       (SELECT COUNT(*) FROM user_history WHERE user_id=%s) as listen_count,
                       (SELECT COUNT(*) FROM user_favorites WHERE user_id=%s) as fav_count
                FROM users WHERE id = %s
            """, (user_id, user_id, user_id))
            row = cur.fetchone()
            if not row:
                return {"error": "用户不存在"}
            profile["user"] = {k: (_bj_iso(v) if (isinstance(v, datetime) and v.tzinfo is not None) else (v.isoformat() if hasattr(v, 'isoformat') else str(v))) for k, v in row.items()}
            
            # 常听电台 Top 10
            cur.execute("""
                SELECT s.id, s.name, s.country, s.countrycode, s.language, s.tags,
                       COUNT(*) as listen_count,
                       SUM(COALESCE(uh.duration, 0)) as total_duration,
                       MIN(played_at) as first_listen, 
                       MAX(played_at) as last_listen
                FROM user_history uh
                LEFT JOIN stations s ON s.id = uh.station_id
                WHERE uh.user_id = %s
                GROUP BY s.id, s.name, s.country, s.countrycode, s.language, s.tags
                ORDER BY listen_count DESC
                LIMIT 10
            """, (user_id,))
            top10 = []
            for r in cur.fetchall():
                top10.append({
                    "id": r["id"],
                    "name": r["name"],
                    "country": r["country"],
                    "countrycode": r["countrycode"],
                    "language": r["language"],
                    "tags": r["tags"],
                    "listen_count": int(r["listen_count"]),
                    "total_duration_sec": int(r["total_duration"] or 0),
                    "first_listen": _bj_iso(r["first_listen"]),
                    "last_listen": _bj_iso(r["last_listen"]),
                })
            profile["top_stations"] = top10
            
            # 收藏电台统计
            cur.execute("""
                SELECT s.country, s.language, COUNT(*) as fav_count
                FROM user_favorites uf
                LEFT JOIN stations s ON s.id = uf.station_id
                WHERE uf.user_id = %s
                GROUP BY s.country, s.language
                ORDER BY fav_count DESC
                LIMIT 10
            """, (user_id,))
            profile["fav_by_country_lang"] = [
                {"country": r["country"], "language": r["language"], "count": int(r["fav_count"])}
                for r in cur.fetchall()
            ]
            
            # 收听时间分布（北京小时）
            cur.execute("""
                SELECT EXTRACT(HOUR FROM played_at AT TIME ZONE 'Asia/Shanghai') as hour, COUNT(*) as count
                FROM user_history
                WHERE user_id = %s
                GROUP BY EXTRACT(HOUR FROM played_at AT TIME ZONE 'Asia/Shanghai')
                ORDER BY hour
            """, (user_id,))
            hour_dist = {}
            for r in cur.fetchall():
                hour_dist[int(r["hour"])] = int(r["count"])
            # 键名 2026-11-28 起为北京时区（历史名 utc_hour_distribution 为旧口径残留，暂保留避免破前端）
            profile["utc_hour_distribution"] = hour_dist
            
            # 总收听时长
            cur.execute("""
                SELECT SUM(COALESCE(duration, 0)) as total_seconds
                FROM user_history WHERE user_id = %s
            """, (user_id,))
            total_secs = int((cur.fetchone()["total_seconds"] or 0))
            profile["total_listen_seconds"] = total_secs
            profile["total_listen_hours"] = round(total_secs / 3600, 1)
            
            # 收听天数
            cur.execute("""
                SELECT COUNT(DISTINCT DATE(played_at AT TIME ZONE 'Asia/Shanghai')) as days
                FROM user_history WHERE user_id = %s
            """, (user_id,))
            profile["active_days"] = int(cur.fetchone()["days"])

            # 最近收听记录（带客户端版本，便于排查不同端/版本的行为差异）
            cur.execute("""
                SELECT uh.played_at, s.name as station_name, uh.duration, uh.source, uh.client_version
                FROM user_history uh
                LEFT JOIN stations s ON s.id = uh.station_id
                WHERE uh.user_id = %s
                ORDER BY uh.id DESC
                LIMIT 20
            """, (user_id,))
            profile["recent_history"] = [
                {
                    "played_at": r["played_at"].isoformat() if r["played_at"] else None,
                    "station_name": r["station_name"],
                    "duration": int(r["duration"] or 0),
                    "source": r["source"],
                    "client_version": r["client_version"] or "",
                }
                for r in cur.fetchall()
            ]

            # ===== 会员 / 充值 / 邀请码 =====
            try:
                cur.execute(
                    """
                    SELECT platform, source, expires_at, is_active, ref_code,
                           (expires_at IS NULL) as is_permanent
                    FROM user_entitlements WHERE user_id=%s ORDER BY created_at DESC
                    """,
                    (user_id,),
                )
                ents = []
                vip_active = False
                vip_permanent = False
                vip_expires = None
                invite = None
                now = datetime.now(timezone.utc)
                for r in cur.fetchall():
                    p = r["platform"]
                    src = r["source"]
                    exp = r["expires_at"]
                    active = r["is_active"]
                    perm = r["is_permanent"]
                    if active and (perm or (exp and exp > now)):
                        vip_active = True
                        if perm:
                            vip_permanent = True
                        if exp and (vip_expires is None or exp > vip_expires):
                            vip_expires = exp
                    if src == "invite_code" and r["ref_code"]:
                        invite = {"code": r["ref_code"], "days": None}
                    ents.append({
                        "platform": p,
                        "source": src,
                        "expires_at": exp.isoformat() if exp else None,
                        "is_active": active,
                        "is_permanent": perm,
                        "ref_code": r["ref_code"],
                    })
                profile["vip_active"] = vip_active
                profile["vip_permanent"] = vip_permanent
                profile["vip_expires_at"] = vip_expires.isoformat() if vip_expires else None
                profile["entitlements"] = ents
                profile["invite_used"] = invite

                # 充值记录（统一流水表）
                cur.execute(
                    """
                    SELECT created_at, channel, platform, amount, vip_days, vip_expires_at, status, operator
                    FROM vip_orders WHERE user_id=%s ORDER BY created_at DESC
                    """,
                    (user_id,),
                )
                recs = []
                for r in cur.fetchall():
                    recs.append({
                        "created_at": r["created_at"].isoformat() if r["created_at"] else None,
                        "channel": r["channel"],
                        "platform": r["platform"],
                        "amount": float(r["amount"]) if r["amount"] is not None else None,
                        "vip_days": r["vip_days"],
                        "vip_expires_at": r["vip_expires_at"].isoformat() if r["vip_expires_at"] else None,
                        "status": r["status"],
                        "operator": r["operator"],
                    })
                profile["recharge_records"] = recs
            except Exception as ve:
                profile["vip_error"] = str(ve)

    except Exception as e:
        import traceback
        profile["error"] = str(e) + ": " + traceback.format_exc()
    finally:
        conn.close()
    
    # AI 分析（如果有 AI 服务，带超时保护）
    print(f"[DEBUG] AI_AVAILABLE={AI_AVAILABLE}, ai_service={ai_service}, available={ai_service.available() if ai_service else 'N/A'}")
    if AI_AVAILABLE and ai_service and ai_service.available():
        try:
            import threading
            result_container = {}
            
            def _do_ai_analysis():
                try:
                    result_container['analysis'] = _analyze_user_profile(profile)
                except Exception as e:
                    result_container['error'] = str(e)
            
            thread = threading.Thread(target=_do_ai_analysis)
            thread.daemon = True
            thread.start()
            thread.join(timeout=60)  # 60 秒超时
            
            if thread.is_alive():
                profile["ai_analysis_error"] = "AI 分析超时（30s）"
            elif 'analysis' in result_container:
                profile["ai_analysis"] = result_container['analysis']
            elif 'error' in result_container:
                profile["ai_analysis_error"] = result_container['error']
        except Exception as e:
            profile["ai_analysis_error"] = str(e)
    
    return profile


def _infer_user_platform(conn, user_id: int) -> str:
    """推断用户实际使用的端（iOS APP / 安卓 APP / Web），不依赖管理员输入。

    优先级：已有 entitlement 的 platform → 会话 browser/ua 里的 iphone/android 痕迹
    → device_id 的 web- 前缀 → 兜底 ios。
    """
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT platform FROM user_entitlements WHERE user_id=%s ORDER BY updated_at DESC LIMIT 1",
                (user_id,),
            )
            r = cur.fetchone()
            if r and r[0]:
                p = str(r[0]).lower()
                if p in ("ios", "android", "web"):
                    return p
            cur.execute(
                "SELECT browser FROM user_usage_sessions WHERE user_id=%s::text ORDER BY last_active_at DESC LIMIT 1",
                (user_id,),
            )
            r = cur.fetchone()
            if r and r[0]:
                b = str(r[0]).lower()
                if "iphone" in b or "ipad" in b or "ios" in b:
                    return "ios"
                if "android" in b:
                    return "android"
            cur.execute(
                "SELECT ua FROM user_page_views WHERE user_id=%s::text ORDER BY created_at DESC LIMIT 1",
                (user_id,),
            )
            r = cur.fetchone()
            if r and r[0]:
                ua = str(r[0]).lower()
                if "iphone" in ua or "ipad" in ua:
                    return "ios"
                if "android" in ua:
                    return "android"
            cur.execute("SELECT device_id FROM users WHERE id=%s", (user_id,))
            r = cur.fetchone()
            if r and r[0] and str(r[0]).startswith("web-"):
                return "web"
    except Exception as exc:  # noqa: BLE001
        # 事务可能已被上面某条查询打断，回滚以免污染后续 _do_extend_vip 的连接
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        logger.warning("推断用户端失败 uid=%s: %s", user_id, exc)
    return "ios"


def _vip_admin_guard(request: Request):
    """校验 admin 登录，返回 (ok, error_response)。"""
    if not check_session(request.cookies.get("admin_token")):
        return False, JSONResponse({"status": "err", "error": "未登录"}, status_code=403)
    return True, None


def _current_operator() -> str:
    return os.getenv("BR_ADMIN_USER", "admin")


@app.post("/admin/api/user/{user_id}/vip/grant")
async def admin_grant_vip(request: Request, user_id: int):
    """手动发放 VIP（N 天），平台按用户实际 App 端自动判定。"""
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    days = int(body.get("days", 0) or 0)
    if days <= 0:
        return JSONResponse({"status": "err", "error": "天数必须大于 0"}, status_code=400)
    operator = _current_operator()
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            platform = _infer_user_platform(conn, user_id)
            txn = "manual:" + uuid.uuid4().hex
            expires_at = datetime.now(timezone.utc) + timedelta(days=days)
            cur.execute(
                """
                INSERT INTO user_entitlements
                  (user_id, platform, source, product_id, original_transaction_id, expires_at, is_active, created_at, updated_at)
                VALUES (%s, %s, 'manual', NULL, %s, %s, TRUE, NOW(), NOW())
                """,
                (user_id, platform, txn, expires_at),
            )
            cur.execute(
                """
                INSERT INTO vip_orders
                  (user_id, channel, platform, order_no, vip_days, vip_expires_at, status, operator, created_at)
                VALUES (%s, 'manual', %s, %s, %s, %s, 'success', %s, NOW())
                """,
                (user_id, platform, txn, days, expires_at, operator),
            )
        conn.commit()
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        conn.close()
        return JSONResponse({"status": "err", "error": str(e)}, status_code=500)
    conn.close()
    try:
        from entitlement import invalidate_vip_cache

        invalidate_vip_cache(user_id)
    except Exception:  # noqa: BLE001
        pass
    return JSONResponse({"status": "ok", "platform": platform, "expires_at": expires_at.isoformat()})


def _do_extend_vip(conn, user_id: int, days: int, operator: str) -> dict:
    """在 user_id 当前最大生效到期日上 +N 天（无有效到期则从 now 起）。

    写一条 source='manual' 的 user_entitlements + 一条 vip_orders 流水，并失效该用户 VIP 缓存。
    返回 {'platform':..., 'expires_at':...}；失败抛异常由调用方回滚。
    """
    with conn.cursor() as cur:
        platform = _infer_user_platform(conn, user_id)
        txn = "manual:" + uuid.uuid4().hex
        now = datetime.now(timezone.utc)
        cur.execute(
            "SELECT MAX(expires_at) FROM user_entitlements WHERE user_id=%s AND is_active AND expires_at > NOW()",
            (user_id,),
        )
        r = cur.fetchone()
        base = r[0] if r and r[0] else None
        if base is None or base < now:
            base = now
        expires_at = base + timedelta(days=days)
        cur.execute(
            """
            INSERT INTO user_entitlements
              (user_id, platform, source, product_id, original_transaction_id, expires_at, is_active, created_at, updated_at)
            VALUES (%s, %s, 'manual', NULL, %s, %s, TRUE, NOW(), NOW())
            """,
            (user_id, platform, txn, expires_at),
        )
        cur.execute(
            """
            INSERT INTO vip_orders
              (user_id, channel, platform, order_no, vip_days, vip_expires_at, status, operator, created_at)
            VALUES (%s, 'manual', %s, %s, %s, %s, 'success', %s, NOW())
            """,
            (user_id, platform, txn, days, expires_at, operator),
        )
    conn.commit()
    try:
        from entitlement import invalidate_vip_cache

        invalidate_vip_cache(user_id)
    except Exception:  # noqa: BLE001
        pass
    return {"platform": platform, "expires_at": expires_at}


@app.post("/admin/api/user/{user_id}/vip/extend")
async def admin_extend_vip(request: Request, user_id: int):
    """延长 VIP（在当前最大生效到期日基础上 +N 天）。"""
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    days = int(body.get("days", 0) or 0)
    if days <= 0:
        return JSONResponse({"status": "err", "error": "天数必须大于 0"}, status_code=400)
    operator = _current_operator()
    conn = get_conn()
    try:
        res = _do_extend_vip(conn, user_id, days, operator)
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        conn.close()
        return JSONResponse({"status": "err", "error": str(e)}, status_code=500)
    conn.close()
    return JSONResponse({"status": "ok", "platform": res["platform"], "expires_at": res["expires_at"].isoformat()})


@app.post("/admin/api/vip/extend-by-email")
async def admin_extend_vip_by_email(request: Request):
    """按登录邮箱发放/延长 VIP：找到该邮箱用户，在其最大生效到期日上 +N 天。

    对应「对方把登录邮箱发给我，我后台帮他续期」的场景。
    """
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    email = (body.get("email") or "").strip().lower()
    days = int(body.get("days", 0) or 0)
    if not email:
        return JSONResponse({"status": "err", "error": "缺少邮箱"}, status_code=400)
    if days <= 0:
        return JSONResponse({"status": "err", "error": "天数必须大于 0"}, status_code=400)
    operator = _current_operator()
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM users WHERE email ILIKE %s", (email,))
        rows = cur.fetchall()
    if len(rows) != 1:
        conn.close()
        if len(rows) == 0:
            return JSONResponse({"status": "err", "error": f"未找到邮箱 {email} 的用户"}, status_code=404)
        return JSONResponse(
            {"status": "err", "error": f"邮箱 {email} 对应 {len(rows)} 个用户（id: {[r[0] for r in rows]}），请在 VIP 用户页按 ID 精确操作"},
            status_code=409,
        )
    user_id = rows[0][0]
    try:
        res = _do_extend_vip(conn, user_id, days, operator)
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        conn.close()
        return JSONResponse({"status": "err", "error": str(e)}, status_code=500)
    conn.close()
    return JSONResponse(
        {"status": "ok", "user_id": user_id, "email": email, "platform": res["platform"], "expires_at": res["expires_at"].isoformat()}
    )


@app.post("/admin/api/user/{user_id}/vip/revoke")
async def admin_revoke_vip(request: Request, user_id: int):
    """撤销（退款）：取消该用户全部生效 VIP 时长。"""
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    operator = _current_operator()
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT COUNT(*) FROM user_entitlements WHERE user_id=%s AND is_active",
                (user_id,),
            )
            cnt = cur.fetchone()[0]
            cur.execute(
                "UPDATE user_entitlements SET is_active=FALSE, updated_at=NOW() WHERE user_id=%s AND is_active",
                (user_id,),
            )
            platform = _infer_user_platform(conn, user_id)
            cur.execute(
                """
                INSERT INTO vip_orders
                  (user_id, channel, platform, order_no, vip_days, status, operator, created_at)
                VALUES (%s, 'manual', %s, %s, NULL, 'revoked', %s, NOW())
                """,
                (user_id, platform, "manual:revoke:" + uuid.uuid4().hex, operator),
            )
        conn.commit()
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        conn.close()
        return JSONResponse({"status": "err", "error": str(e)}, status_code=500)
    conn.close()
    try:
        from entitlement import invalidate_vip_cache

        invalidate_vip_cache(user_id)
    except Exception:  # noqa: BLE001
        pass
    return JSONResponse({"status": "ok", "revoked": cnt})


# ==================== VIP 用户 / 微信付款凭证（会员运营） ====================
# 数据口径（重要）：
#   * 会员状态的唯一真源是 user_entitlements（is_active + expires_at），后台只做
#     「聚合展示 + 发放/延长/撤销」，聚合视图见 server/migrate_vip_admin.sql（v_vip_users）。
#     严禁另建 VIP 物理表 —— 双真源必然漂移。
#   * 付款凭证来自 vip_payment_proofs（用户上传截图 + OCR 自动核验），订单台账 vip_orders。
#   * 开通/延长的天数口径必须与 api_server 的微信自动开通（/api/v2/vip/wechat/submit）
#     和 /api/v2/admin/vip/wechat/review 一致：在已有有效到期日上顺延、不缩短；永久保持永久。

VIP_STATUS_LABELS = {
    "permanent": "永久",
    "active": "有效",
    "expiring": "即将到期",
    "expired": "已过期",
    "revoked": "已停用",
    "none": "无权益",
}
# (前景色, 背景色)：沿用 layout.html 的 badge 配色习惯，新增「即将到期」的橙色
VIP_STATUS_COLORS = {
    "permanent": ("#c62828", "#fdecea"),
    "active": ("#188038", "#e6f4ea"),
    "expiring": ("#e37400", "#fef7e0"),
    "expired": ("#5f6368", "#f1f3f4"),
    "revoked": ("#d93025", "#fce8e6"),
    "none": ("#5f6368", "#f1f3f4"),
}
VIP_SOURCE_LABELS = {
    "invite_code": "邀请码",
    "wechat_pay": "微信",
    "apple_iap": "Apple 内购",
    "google_play": "Google Play",
    "manual": "后台手动",
}
VIP_PLATFORM_LABELS = {"ios": "iOS", "android": "安卓", "web": "Web"}
VIP_PROOF_STATUS_LABELS = {"pending": "待审核", "verified": "已通过", "rejected": "已驳回"}

# 可排序白名单（防注入：只允许这些列进入 ORDER BY）
_VIP_USER_SORTS = {
    "expires_at": "expires_at",
    "remaining_days": "remaining_days",
    "user_id": "user_id",
    "registered_at": "registered_at",
    "first_grant_at": "first_grant_at",
    "last_change_at": "last_change_at",
    "proof_at": "proof_at",
}


def _vip_users_filters(status: str, source: str, platform: str, q: str):
    """构造 v_vip_users 的 WHERE 子句与参数（全部参数化）。"""
    where, params = [], []
    status = (status or "").strip()
    if status == "valid":
        where.append("vip_active")
    elif status in VIP_STATUS_LABELS:
        where.append("vip_status = %s")
        params.append(status)
    if source:
        where.append("sources LIKE %s")
        params.append(f"%{source}%")
    if platform:
        where.append("platforms LIKE %s")
        params.append(f"%{platform}%")
    q = (q or "").strip()
    if q:
        where.append("(email ILIKE %s OR name ILIKE %s OR transfer_no = %s OR user_id::text = %s)")
        like = f"%{q}%"
        params.extend([like, like, q, q])
    return (" WHERE " + " AND ".join(where)) if where else "", params


def _wx_plan_by_amount(amount):
    """按付款凭证金额反推套餐；与 api_server._vip_wx_plan_by_amount 同口径。
    本地实现避免 import api_server 触发其应用的初始化副作用。"""
    if amount is None:
        return None
    try:
        a = float(amount)
    except (TypeError, ValueError):
        return None
    plans = [
        ("annual", float(os.getenv("BR_VIP_WX_AMOUNT", "28.00")), int(os.getenv("BR_VIP_WX_DAYS", "365"))),
        ("lifetime", float(os.getenv("BR_VIP_WX_LIFETIME_AMOUNT", "99.00")), None),
    ]
    for pid, amt, days in plans:
        if abs(a - amt) <= 0.011:
            return {"id": pid, "amount": amt, "days": days}
    return None


def _grant_vip_lifetime(cur, user_id: int, platform: str, source: str,
                        product_id: str, txn: str):
    """发放永久权益（expires_at=NULL）。已有永久权益时幂等更新，不缩短。"""
    cur.execute(
        """
        INSERT INTO user_entitlements
          (user_id, platform, source, product_id, original_transaction_id,
           expires_at, is_active, created_at, updated_at)
        VALUES (%s, %s, %s, %s, %s, NULL, TRUE, NOW(), NOW())
        ON CONFLICT (user_id, platform, source, original_transaction_id)
        DO UPDATE SET expires_at = NULL, is_active = TRUE, updated_at = NOW()
        """,
        (user_id, platform, source, product_id, txn),
    )
    return None


def _grant_vip_days(cur, user_id: int, platform: str, days: int, source: str,
                    product_id: str, txn: str):
    """给用户累加 N 天会员权益，返回新的到期时间（None = 永久）。

    口径与 api_server 的微信开通完全一致：在已有有效到期日上顺延、不缩短；
    已是永久会员（存在 expires_at IS NULL 的有效权益）则保持永久。
    """
    cur.execute(
        "SELECT BOOL_OR(expires_at IS NULL) FROM user_entitlements "
        "WHERE user_id=%s AND is_active=TRUE AND (expires_at IS NULL OR expires_at > NOW())",
        (user_id,),
    )
    r = cur.fetchone()
    if r and r[0]:
        expires_at = None
    else:
        cur.execute(
            "SELECT MAX(expires_at) FROM user_entitlements "
            "WHERE user_id=%s AND is_active=TRUE AND expires_at > NOW()",
            (user_id,),
        )
        r = cur.fetchone()
        latest = r[0] if r and r[0] else None
        now = datetime.now(timezone.utc)
        base = latest if latest and latest > now else now
        expires_at = base + timedelta(days=days)
    cur.execute(
        """
        INSERT INTO user_entitlements
          (user_id, platform, source, product_id, original_transaction_id,
           expires_at, is_active, created_at, updated_at)
        VALUES (%s, %s, %s, %s, %s, %s, TRUE, NOW(), NOW())
        ON CONFLICT (user_id, platform, source, original_transaction_id)
        DO UPDATE SET expires_at = EXCLUDED.expires_at, is_active = TRUE, updated_at = NOW()
        """,
        (user_id, platform, source, product_id, txn, expires_at),
    )
    return expires_at


def _wechat_proof_verify(conn, cur, uid: int, platform: str, transfer_no: str,
                         amount, cur_status: str, days: int, operator: str,
                         permanent: bool = False):
    """核验通过一条微信凭证：开通/顺延会员 + 记订单台账。

    返回新的到期时间（None=永久）；不满足条件时返回错误字符串（调用方转 400）。
    护栏：已核验过的凭证不再重复开通；同一转账单号已有生效权益时拒绝（防重复发放）。
    """
    if cur_status == "verified":
        return "该凭证已核验开通过（提交时自动开通会员），无需重复通过；如需补发请用「发放/延长」"
    txn = "wechat:" + (transfer_no or "")
    cur.execute(
        "SELECT 1 FROM user_entitlements WHERE original_transaction_id=%s AND is_active "
        "AND (expires_at IS NULL OR expires_at > NOW()) LIMIT 1",
        (txn,),
    )
    if cur.fetchone():
        return "该转账单号已有生效会员权益，已阻止重复发放"
    plat = platform if platform in ("ios", "android", "web") else _infer_user_platform(conn, uid)
    if permanent:
        product_id = "wechat:lifetime"
        expires_at = _grant_vip_lifetime(cur, uid, plat, "wechat_pay", product_id, txn)
    else:
        product_id = f"wechat:{days}d"
        expires_at = _grant_vip_days(cur, uid, plat, days, "wechat_pay", product_id, txn)
    cur.execute(
        """
        INSERT INTO vip_orders
          (user_id, channel, platform, order_no, amount, vip_days, vip_expires_at,
           status, operator, created_at)
        VALUES (%s, 'wechat_pay', %s, %s, %s, %s, %s, 'success', %s, NOW())
        """,
        (uid, plat, txn, amount, (None if permanent else days), expires_at, operator),
    )
    return expires_at


@app.get("/admin/vip", response_class=HTMLResponse)
def vip_users_page(request: Request, offset: int = 0, limit: int = 50,
                   status: str = "", source: str = "", platform: str = "",
                   q: str = "", sort: str = "expires_at", dir: str = "asc",
                   msg: str = "", msg_type: str = "ok"):
    """VIP 用户一览：状态 / 到期 / 来源 / 付款凭证，并可直接发放、延长、撤销。"""
    redir = require_admin(request)
    if redir:
        return redir
    sort_key = _VIP_USER_SORTS.get(sort, "expires_at")
    sort_dir = "DESC" if (dir or "").lower() == "desc" else "ASC"
    where_sql, params = _vip_users_filters(status, source, platform, q)

    summary = {"vip_total": 0, "expiring": 0, "expired": 0, "revoked": 0, "new_this_month": 0}
    payment = {"pending_proofs": 0, "income_this_month": 0, "income_total": 0,
               "verified_total": 0, "rejected_total": 0}
    rows, total = [], 0
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT COUNT(*) FILTER (WHERE vip_active) AS vip_total,
                       COUNT(*) FILTER (WHERE vip_status = 'expiring') AS expiring,
                       COUNT(*) FILTER (WHERE vip_status = 'expired') AS expired,
                       COUNT(*) FILTER (WHERE vip_status = 'revoked') AS revoked,
                       COUNT(*) FILTER (WHERE first_grant_at >= date_trunc('month', NOW())) AS new_this_month
                FROM v_vip_users
                """
            )
            summary.update(cur.fetchone() or {})
            cur.execute(
                """
                SELECT COUNT(*) FILTER (WHERE status = 'pending') AS pending_proofs,
                       COALESCE(SUM(amount) FILTER (WHERE status = 'verified'
                                AND created_at >= date_trunc('month', NOW())), 0) AS income_this_month,
                       COALESCE(SUM(amount) FILTER (WHERE status = 'verified'), 0) AS income_total,
                       COUNT(*) FILTER (WHERE status = 'verified') AS verified_total,
                       COUNT(*) FILTER (WHERE status = 'rejected') AS rejected_total
                FROM vip_payment_proofs
                """
            )
            payment.update(cur.fetchone() or {})
            cur.execute(f"SELECT COUNT(*) AS n FROM v_vip_users{where_sql}", params)
            total = cur.fetchone()["n"]
            cur.execute(
                f"""
                SELECT * FROM v_vip_users{where_sql}
                ORDER BY {sort_key} {sort_dir} NULLS LAST, user_id
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            rows = [dict(r) for r in cur.fetchall()]
    except Exception as e:  # noqa: BLE001
        logger.exception("VIP 用户页查询失败")
        return HTMLResponse(
            "<div style='padding:24px;color:#d93025'>查询失败：%s<br><br>"
            "若是首次部署，请先在服务器执行 <code>python3 apply_vip_admin_sql.py</code> "
            "创建 v_vip_users 视图。</div>" % e,
            status_code=500,
        )
    finally:
        conn.close()

    base_pairs = [("status", status), ("source", source), ("platform", platform), ("q", q)]
    preserve = "".join(f"&{k}={quote(str(v))}" for k, v in base_pairs if v)
    tpl = _env.get_template("vip_users.html")
    return HTMLResponse(tpl.render(
        section="vip", rows=rows, total=total, offset=offset, limit=limit,
        status=status, source=source, platform=platform, q=q,
        sort=sort_key, dir=sort_dir.lower(), preserve=preserve,
        summary=summary, payment=payment, msg=msg, msg_type=msg_type,
        status_labels=VIP_STATUS_LABELS, status_colors=VIP_STATUS_COLORS,
        source_labels=VIP_SOURCE_LABELS, platform_labels=VIP_PLATFORM_LABELS,
    ))


@app.get("/admin/vip/proofs", response_class=HTMLResponse)
def vip_proofs_page(request: Request, offset: int = 0, limit: int = 50,
                    status: str = "", q: str = "", msg: str = "", msg_type: str = "ok"):
    """微信付款凭证：查看截图、对账、人工核验/驳回。"""
    redir = require_admin(request)
    if redir:
        return redir
    where, params = [], []
    status = (status or "").strip()
    if status in VIP_PROOF_STATUS_LABELS:
        where.append("p.status = %s")
        params.append(status)
    q = (q or "").strip()
    if q:
        where.append("(p.transfer_no = %s OR u.email ILIKE %s OR u.name ILIKE %s OR p.user_id::text = %s "
                     "OR p.owner_email ILIKE %s OR p.owner_name ILIKE %s OR p.device_id ILIKE %s OR p.contact_email ILIKE %s)")
        like = f"%{q}%"
        params.extend([q, like, like, q, like, like, like, like])
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""

    counts = {"pending": 0, "verified": 0, "rejected": 0}
    filtered = {"n": 0, "amount": 0}
    rows = []
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT status, COUNT(*) AS n FROM vip_payment_proofs GROUP BY status"
            )
            for r in cur.fetchall():
                counts[r["status"]] = r["n"]
            cur.execute(
                f"""
                SELECT COUNT(*) AS n, COALESCE(SUM(p.amount), 0) AS amount
                FROM vip_payment_proofs p
                LEFT JOIN users u ON u.id = p.user_id
                {where_sql}
                """,
                params,
            )
            filtered.update(cur.fetchone() or {})
            cur.execute(
                f"""
                SELECT p.id, p.user_id, p.platform, p.transfer_no, p.amount, p.payee,
                       p.method, p.status, p.review_note, p.reviewed_by, p.reviewed_at,
                       p.vip_expires_at, p.created_at, p.screenshot_path, p.contact_email,
                       p.owner_name, p.owner_email, p.device_id,
                       u.email, u.name
                FROM vip_payment_proofs p
                LEFT JOIN users u ON u.id = p.user_id
                {where_sql}
                ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.created_at DESC
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            rows = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    base_pairs = [("status", status), ("q", q)]
    preserve = "".join(f"&{k}={quote(str(v))}" for k, v in base_pairs if v)
    tpl = _env.get_template("vip_proofs.html")
    return HTMLResponse(tpl.render(
        section="vip_proofs", rows=rows, counts=counts, filtered=filtered,
        offset=offset, limit=limit, status=status, q=q, preserve=preserve,
        msg=msg, msg_type=msg_type,
        status_labels=VIP_PROOF_STATUS_LABELS,
        source_labels=VIP_SOURCE_LABELS, platform_labels=VIP_PLATFORM_LABELS,
    ))


@app.get("/admin/vip/proofs/{proof_id}/image")
def vip_proof_image(request: Request, proof_id: int):
    """查看付款凭证截图（文件在服务器私有目录，仅登录管理员可读）。"""
    redir = require_admin(request)
    if redir:
        return redir
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT screenshot_path FROM vip_payment_proofs WHERE id=%s", (proof_id,))
            row = cur.fetchone()
    finally:
        conn.close()
    raw = (row[0] if row else "") or ""
    # 只允许读取凭证目录内的文件（防路径穿越）：生产目录 + 沙箱目录 + 环境变量配置
    allowed = tuple(
        os.path.realpath(d)
        for d in ("/var/www/breezeradio/vip-proofs", "/var/www/breezeradio-dev/vip-proofs",
                  os.getenv("BR_VIP_WX_PROOF_DIR", ""))
        if d
    )
    real = os.path.realpath(raw)
    if not raw or not any(real.startswith(d + os.sep) for d in allowed):
        return HTMLResponse("凭证不存在或路径非法", status_code=404)
    if not os.path.isfile(real):
        return HTMLResponse("凭证截图文件缺失（可能已被清理）", status_code=404)
    return FileResponse(real)


@app.post("/admin/api/vip/proofs/{proof_id}/review")
async def admin_vip_proof_review(request: Request, proof_id: int):
    """人工审核微信付款凭证：verify=开通会员 / reject=驳回（附备注）。

    护栏见 _wechat_proof_verify：已核验的凭证或同单号已有权益时拒绝重复发放。
    """
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    action = (body.get("action") or "").strip()
    note = (body.get("note") or "").strip()
    if action not in ("verify", "reject"):
        return JSONResponse({"status": "err", "error": "action 必须是 verify 或 reject"},
                            status_code=400)
    permanent = (body.get("permanent") is True)
    try:
        days = int(body.get("days") or os.getenv("BR_VIP_WX_DAYS", "365"))
    except (TypeError, ValueError):
        days = int(os.getenv("BR_VIP_WX_DAYS", "365"))
    if not permanent and days <= 0:
        return JSONResponse({"status": "err", "error": "天数必须大于 0"}, status_code=400)

    operator = _current_operator()
    conn = get_conn()
    resp = None            # 提前返回的错误 (status_code, message)
    expires_at = None
    uid = None
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT user_id, platform, transfer_no, status, amount, contact_email "
                "FROM vip_payment_proofs WHERE id=%s",
                (proof_id,),
            )
            row = cur.fetchone()
            if not row:
                resp = (404, "凭证不存在")
            else:
                uid, platform, transfer_no, cur_status, amount, contact_email = row
                # ¥99 凭证默认按永久发放；前端可显式传 permanent 覆盖（管理员人工改判）
                _plan = _wx_plan_by_amount(amount)
                if body.get("permanent") is None and _plan and _plan["days"] is None:
                    permanent = True
                if action == "verify":
                    r = _wechat_proof_verify(conn, cur, uid, platform, transfer_no,
                                             amount, cur_status, days, operator,
                                             permanent=permanent)
                    if isinstance(r, str):
                        resp = (400, r)
                    else:
                        expires_at = r
                if not resp:
                    cur.execute(
                        """
                        UPDATE vip_payment_proofs
                        SET status=%s, review_note=%s, reviewed_by=%s, reviewed_at=NOW(),
                            vip_expires_at=%s, updated_at=NOW()
                        WHERE id=%s
                        """,
                        ("verified" if action == "verify" else "rejected", note, operator,
                         expires_at, proof_id),
                    )
        if resp:
            conn.rollback()
        else:
            conn.commit()
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        logger.exception("凭证审核失败 proof_id=%s", proof_id)
        resp = (500, f"操作失败：{e}")
    finally:
        conn.close()

    if resp:
        return JSONResponse({"status": "err", "error": resp[1]}, status_code=resp[0])
    if action == "verify" and uid:
        try:
            from entitlement import invalidate_vip_cache

            invalidate_vip_cache(uid)
        except Exception:  # noqa: BLE001
            pass
        # 人工核对通过后补发一次开通确认邮件（付款页填写的联系邮箱；尽力发送，失败不影响审核）
        if contact_email:
            try:
                _exp_txt = expires_at.strftime("%Y-%m-%d") if expires_at else "永久 / Lifetime"
                _send_report_feedback_mail(
                    contact_email,
                    "寰宇听风 VIP 已开通 · BreezeRadio VIP Activated",
                    "您好：\n\n您的微信付款已核对通过，寰宇听风 VIP 已开通。\n"
                    f"- 转账单号：{transfer_no}\n"
                    f"- 有效期至：{_exp_txt}\n\n"
                    "祝收听愉快！如有疑问，请回复本邮件或联系 feedback@globalbreezeradio.com。\n\n"
                    "----------------------------------------\n\n"
                    "Hi,\n\nYour WeChat payment has been verified and your BreezeRadio VIP is now active.\n"
                    f"- Transfer no: {transfer_no}\n- Valid until: {_exp_txt}\n\n"
                    "Enjoy the music! Questions? Reply to this email or contact feedback@globalbreezeradio.com.",
                )
            except Exception:  # noqa: BLE001
                logger.warning("开通确认邮件发送失败 proof_id=%s", proof_id)
    return JSONResponse({
        "status": "ok", "action": action, "proof_id": proof_id,
        "expires_at": expires_at.isoformat() if expires_at else None,
    })


def _analyze_user_profile(profile: dict) -> dict:
    """AI 分析用户收听画像"""
    user = profile["user"]
    top10 = profile.get("top_stations", [])
    fav_stats = profile.get("fav_by_country_lang", [])
    hour_dist = profile.get("utc_hour_distribution", {})
    total_hours = profile.get("total_listen_hours", 0)
    active_days = profile.get("active_days", 0)
    
    # 构建电台特征列表
    station_features = []
    for s in top10:
        parts = [s.get("name", "")]
        if s.get("country"):
            parts.append(s["country"])
        if s.get("language"):
            parts.append(s["language"])
        if s.get("tags"):
            parts.append(s["tags"])
        station_features.append(" | ".join(parts))
    
    # 构建收藏统计字符串
    fav_summary = []
    for f in fav_stats:
        country = f.get("country", "Unknown") or "Unknown"
        lang = f.get("language", "Unknown") or "Unknown"
        fav_summary.append(f"{country} ({lang}): {f['count']}")
    
    # 时区推断（基于收听高峰）。hour_dist 已是**北京小时**（EXTRACT(... AT TIME ZONE 'Asia/Shanghai')），
    # 查看者也在北京：高峰就是本地时间本身，「当地」列同值（不再 +8 换算，避免双重偏移）。
    if hour_dist:
        peak_hour = max(hour_dist, key=hour_dist.get)
        local_peak = peak_hour % 24
        profile["inferred_timezone"] = "Asia/Shanghai (UTC+8)"
        profile["peak_listen_hour_utc"] = peak_hour
        profile["peak_listen_hour_local"] = f"{local_peak:02d}:00"
    
    # 构建 prompt
    prompt = f"""你是一位专业的用户行为分析师。请分析以下电台收听数据，生成用户画像报告。

用户基本信息：
- 名称：{user.get('name', 'Unknown')}
- 注册日期：{user.get('created_at', 'Unknown')}
- 最后活跃：{user.get('last_login', 'Unknown')}

收听统计：
- 总收听时长：{total_hours} 小时
- 活跃天数：{active_days} 天
- 总收听次数：{profile.get('user', {}).get('listen_count', 0)} 次
- 收藏电台数：{profile.get('user', {}).get('fav_count', 0)} 个

常听电台 Top 10：
{chr(10).join(f"{i+1}. {s['name']} ({s.get('country', '')} / {s.get('language', '')}) - 收听{s['listen_count']}次" for i, s in enumerate(top10))}

收藏电台分布：
{chr(10).join(f"- {f}" for f in fav_summary)}

UTC 收听时间分布（小时）：
{dict(sorted(hour_dist.items()))}

请从以下维度分析：
1. **收听偏好**：偏好的语言、国家、内容类型（新闻/音乐/谈话等）
2. **收听场景**：根据收听时间推断（早起/通勤/工作背景/睡前等）
3. **用户类型**：例如"新闻爱好者"、"音乐探索者"、"背景音用户"等
4. **活跃模式**：每日收听时长、频率、规律性

输出格式为 JSON：
{{
  "preference": "偏好描述（中文，50字以内）",
  "scene": "推测的收听场景（中文，50字以内）",
  "user_type": "用户类型标签",
  "activity_pattern": "活跃模式描述（中文，50字以内）",
  "highlights": ["亮点 1", "亮点 2", "亮点 3"]
}}

只返回 JSON，不要其他文字。"""

    content, provider_name = ai_service.chat([
        {"role": "system", "content": "你是一位专业的用户行为分析师，擅长从收听数据中提炼用户画像。只返回 JSON。"},
        {"role": "user", "content": prompt},
    ], temperature=0.3, max_tokens=1024, provider="agnes")
    
    if content:
        from ai_service import _robust_json_loads
        analysis = _robust_json_loads(content)
        if analysis:
            return analysis
        logger.warning(f"AI 分析结果无法解析: {content[:200]}")
        return {"raw": content[:500]}
    
    return {"error": "AI 服务不可用"}


# ========== 新台登记审核（station_submissions） ==========

STATION_SUBMISSION_STATUS_LABELS = {"pending": "待审核", "approved": "已通过", "rejected": "已驳回"}


@app.get("/admin/stations/submissions", response_class=HTMLResponse)
def station_submissions_page(request: Request, offset: int = 0, limit: int = 50,
                            status: str = "", q: str = "", msg: str = "", msg_type: str = "ok"):
    """用户「新台登记」队列：人工审核（通过 → 写入 stations 表 / 驳回）。"""
    redir = require_admin(request)
    if redir:
        return redir
    where, params = [], []
    status = (status or "").strip()
    if status in STATION_SUBMISSION_STATUS_LABELS:
        where.append("s.status = %s")
        params.append(status)
    q = (q or "").strip()
    if q:
        like = f"%{q}%"
        where.append("(s.name ILIKE %s OR s.url ILIKE %s)")
        params.extend([like, like])
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""

    counts = {"pending": 0, "approved": 0, "rejected": 0}
    rows = []
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT status, COUNT(*) AS n FROM station_submissions GROUP BY status")
            for r in cur.fetchall():
                counts[r["status"]] = r["n"]
            cur.execute(
                f"""
                SELECT s.id, s.name, s.url, s.homepage, s.favicon, s.country, s.countrycode,
                       s.language, s.codec, s.bitrate, s.tags, s.description,
                       s.timezone, s.broadcast_start, s.broadcast_end,
                       s.submitter_email, s.status, s.admin_notes, s.station_id, s.reviewed_at
                FROM station_submissions s
                {where_sql}
                ORDER BY CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END, s.id DESC
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            rows = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    tpl = _env.get_template("station_submissions.html")
    return HTMLResponse(tpl.render(
        section="station_submissions", rows=rows, counts=counts,
        offset=offset, limit=limit, status=status, q=q,
        msg=msg, msg_type=msg_type,
        status_labels=STATION_SUBMISSION_STATUS_LABELS,
    ))


@app.post("/admin/api/stations/submissions/{sub_id}/review")
async def admin_station_submission_review(request: Request, sub_id: int):
    """新台登记人工审核：approve = 写入 stations 并标记通过 / reject = 驳回（附备注）。"""
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    action = (body.get("action") or "").strip()
    note = (body.get("note") or "").strip()
    if action not in ("approve", "reject"):
        return JSONResponse({"status": "err", "error": "action 必须是 approve 或 reject"},
                            status_code=400)

    operator = _current_operator()
    conn = get_conn()
    resp = None
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT id, name, url, homepage, favicon, country, countrycode, language,
                          codec, bitrate, tags, timezone, broadcast_start, broadcast_end, status
                   FROM station_submissions WHERE id=%s""",
                (sub_id,),
            )
            row = cur.fetchone()
            if not row:
                resp = (404, "提交记录不存在")
            else:
                (sid, sname, surl, shome, sfav, scountry, scc, slang,
                 scodec, sbit, stags, sstz, sbstart, sbend, sstatus) = row
                if sstatus != "pending":
                    resp = (400, f"该记录已处理（{sstatus}），不能重复审核")
                elif action == "reject":
                    cur.execute(
                        "UPDATE station_submissions SET status='rejected', admin_notes=%s, reviewed_at=NOW() WHERE id=%s",
                        (note or f"管理员驳回（{operator}）", sid),
                    )
                else:
                    # 通过前再查一次重复（提交后库内可能已收录该台）
                    cur.execute("SELECT id, name FROM stations WHERE url=%s OR url_resolved=%s LIMIT 1", (surl, surl))
                    dup = cur.fetchone()
                    if not dup:
                        if scc:
                            cur.execute("SELECT id, name FROM stations WHERE is_active=TRUE AND LOWER(name)=LOWER(%s) AND countrycode=%s LIMIT 1", (sname, scc))
                        else:
                            cur.execute("SELECT id, name FROM stations WHERE is_active=TRUE AND LOWER(name)=LOWER(%s) AND (countrycode IS NULL OR countrycode='') LIMIT 1", (sname,))
                        dup = cur.fetchone()
                    if dup:
                        resp = (409, f"该电台已收录（ID: {dup[0]}, 名称: {dup[1]}），请改选驳回")
                    else:
                        new_station_uuid = str(uuid.uuid4())
                        cur.execute(
                            """INSERT INTO stations
                               (station_uuid, name, url, url_resolved, homepage, favicon, country, countrycode,
                                language, codec, bitrate, tags, timezone, broadcast_start, broadcast_end,
                                is_active, lastcheckok, lastchecktime)
                               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, true, true, NOW())
                               RETURNING id""",
                            (new_station_uuid, sname, surl, surl, shome, sfav, scountry, scc, slang,
                             scodec, sbit, stags, sstz or "", sbstart, sbend),
                        )
                        station_id = cur.fetchone()[0]
                        cur.execute(
                            """UPDATE station_submissions
                               SET status='approved', station_id=%s, reviewed_at=NOW(), admin_notes=%s
                               WHERE id=%s""",
                            (station_id, f"管理员通过（{operator}）" + (f"；{note}" if note else ""), sid),
                        )
        if resp:
            conn.rollback()
        else:
            conn.commit()
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        logger.exception("新台登记审核失败 sub_id=%s", sub_id)
        resp = (500, f"操作失败：{e}")
    finally:
        conn.close()

    if resp:
        return JSONResponse({"status": "err", "error": resp[1]}, status_code=resp[0])
    return {"status": "ok"}


# ---------- 新台登记后台设置（登记开关） ----------

_REGISTER_SETTING_KEY = "station_register_enabled"


def _station_register_setting() -> tuple:
    """读取登记开关：(enabled, updated_at, updated_by)；表/行缺失时视为开启。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT value, updated_at, updated_by FROM admin_settings WHERE key=%s",
                (_REGISTER_SETTING_KEY,),
            )
            row = cur.fetchone()
    finally:
        conn.close()
    if not row:
        return True, None, ""
    return (row[0] or "true").strip().lower() != "false", row[1], (row[2] or "")


@app.get("/admin/api/station-register/settings")
def station_register_settings_get(request: Request):
    """新台登记开关状态（admin 审核页「后台设置」卡片读取）。

    开关表缺失/DB 异常时默认放行（enabled=true 并带 db_error 标记），不阻塞审核页。
    """
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        enabled, updated_at, updated_by = _station_register_setting()
        return {
            "enabled": enabled,
            "updated_at": updated_at.isoformat() if updated_at else None,
            "updated_by": updated_by,
        }
    except Exception as e:  # noqa: BLE001
        logger.warning("登记开关读取失败: %s", e)
        return {"enabled": True, "updated_at": None, "updated_by": "", "db_error": str(e)}


@app.post("/admin/api/station-register/settings")
async def station_register_settings_set(request: Request):
    """开/关「新台登记」：关闭后 /api/v1/stations/register 返回 503，PWA 侧展示「已暂停」。"""
    ok, err = _vip_admin_guard(request)
    if not ok:
        return err
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"status": "err", "error": "参数错误"}, status_code=400)
    if not isinstance(body.get("enabled"), bool):
        return JSONResponse({"status": "err", "error": "enabled 必须是布尔值"}, status_code=400)
    enabled = body["enabled"]
    note = (body.get("note") or "").strip()
    operator = _current_operator()
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO admin_settings (key, value, updated_at, updated_by)
                   VALUES (%s, %s, NOW(), %s)
                   ON CONFLICT (key) DO UPDATE
                   SET value=EXCLUDED.value, updated_at=NOW(), updated_by=EXCLUDED.updated_by""",
                (_REGISTER_SETTING_KEY, "true" if enabled else "false",
                 f"{'开启' if enabled else '关闭'}新台登记（{operator}）" + (f"；{note}" if note else "")),
            )
        conn.commit()
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        logger.exception("新台登记开关保存失败")
        return JSONResponse({"status": "err", "error": f"保存失败：{e}"}, status_code=500)
    finally:
        conn.close()
    return {"status": "ok", "enabled": enabled}


@app.get("/admin/api/user/{user_id}/toggle-fav", response_class=HTMLResponse)
def toggle_favorite(user_id: int, station_id: int, action: str = "add"):
    """切换用户收藏状态"""
    redir = require_admin(getattr(request, 'request', request))
    if redir:
        return redir
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            if action == "add":
                cur.execute("""
                    INSERT INTO user_favorites (user_id, station_id) VALUES (%s, %s)
                    ON CONFLICT (user_id, station_id) DO NOTHING
                """, (user_id, station_id))
            else:
                cur.execute("DELETE FROM user_favorites WHERE user_id=%s AND station_id=%s", (user_id, station_id))
            conn.commit()
        return {"status": "ok"}
    except Exception as e:
        conn.rollback()
        return {"error": str(e)}
    finally:
        conn.close()


# ========== 数据库表 CRUD 路由 ==========

def _redirect_users_to_manager(table_key):
    """统一入口：数据库浏览页的 users 表重定向到专用用户管理页"""
    if table_key == "users":
        return RedirectResponse(url="/admin/users", status_code=302)
    return None


@app.get("/admin/db/{table_key}", response_class=HTMLResponse)
def db_table(request: Request, table_key: str, offset: int = 0, limit: int = 50,
             q: str = "", edit: str = "", msg: str = "", msg_type: str = "ok"):
    redir = require_admin(request)
    if redir:
        return redir
    r2 = _redirect_users_to_manager(table_key)
    if r2:
        return r2
    if table_key not in TABLE_CONFIG:
        return HTMLResponse("<div class='error-box'>未知表: " + table_key + "</div>", status_code=404)
    cfg = TABLE_CONFIG[table_key]
    status_filter = (request.query_params.get("status") or "").strip().lower()
    rows, total, list_cols = fetch_rows(table_key, offset, limit, q, status=status_filter)
    ts_cols = ts_columns(table_key, list_cols, rows)
    
    # 富化 IP 地理区域（对有 ip_address 的表）
    if rows and "ip_address" in list_cols:
        enrich_ip_regions(rows)
        if "ip_region" not in list_cols:
            # 在 ip_address 后插入 ip_region 列
            idx = list_cols.index("ip_address") + 1
            list_cols.insert(idx, "ip_region")
    
    # 编辑表单
    show_form = False
    edit_id = None
    form_cols = []
    form_action = f"/admin/db/{table_key}/add"
    if edit:
        show_form = True
        edit_id = edit
        record = fetch_one(table_key, edit)
        if record:
            form_action = f"/admin/db/{table_key}/{edit}/edit"
            col_info = get_column_info(get_table_name(table_key))
            for ci in col_info:
                cname = ci["column_name"]
                if cname in cfg["readonly_cols"] and cname != cfg["pk"]:
                    continue
                form_cols.append({
                    "name": cname,
                    "type": ci["data_type"],
                    "notnull": ci["is_nullable"] == "NO" and cname not in cfg["readonly_cols"],
                    # jsonb 在 Python 侧是 dict/list，直接交给 Jinja 会渲染成
                    # {'k': v}（单引号，非法 JSON），必须序列化成合法 JSON 文本
                    "value": _form_value(ci["data_type"], record.get(cname)),
                })
    
    tpl = _env.get_template("db_table.html")
    return HTMLResponse(tpl.render(
        section="db", title=cfg["title"], table=table_key,
        pk=cfg["pk"], list_cols=list_cols, rows=rows, ts_cols=ts_cols,
        total=total, offset=offset, limit=limit, q=q,
        searchable=bool(cfg.get("search_cols")),
        report_status=REPORT_STATUSES if table_key == "station_reports" else {},
        status_filter=status_filter,
        select_cols=({"status": REPORT_STATUSES} if table_key == "station_reports" else {}),
        can_add=True, can_edit=True, can_delete=True,
        show_form=show_form, edit_id=edit_id, form_cols=form_cols, form_action=form_action,
        msg=msg, msg_type=msg_type,
    ))


@app.get("/admin/db/{table_key}/add", response_class=HTMLResponse)
def db_table_add_form(request: Request, table_key: str):
    redir = require_admin(request)
    if redir:
        return redir
    r2 = _redirect_users_to_manager(table_key)
    if r2:
        return r2
    if table_key not in TABLE_CONFIG:
        return HTMLResponse("未知表", status_code=404)
    cfg = TABLE_CONFIG[table_key]
    col_info = get_column_info(get_table_name(table_key))
    form_cols = []
    for ci in col_info:
        cname = ci["column_name"]
        if cname in cfg["readonly_cols"]:
            continue
        form_cols.append({
            "name": cname,
            "type": ci["data_type"],
            "notnull": ci["is_nullable"] == "NO",
            "value": ci["column_default"] or "",
        })
    tpl = _env.get_template("db_table.html")
    return HTMLResponse(tpl.render(
        section="db", title=cfg["title"], table=table_key,
        pk=cfg["pk"], list_cols=[], rows=[], ts_cols=[],
        total=0, offset=0, limit=50, q="",
        searchable=False, can_add=False, can_edit=False, can_delete=False,
        show_form=True, edit_id=None, form_cols=form_cols,
        select_cols=({"status": REPORT_STATUSES} if table_key == "station_reports" else {}),
        form_action=f"/admin/db/{table_key}/add", msg="", msg_type="ok",
    ))


@app.post("/admin/db/{table_key}/add")
async def db_table_add(request: Request, table_key: str):
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    data = {k: v for k, v in form.items() if v != ""}
    new_id, err = insert_record(table_key, data)
    if err:
        return RedirectResponse(url=f"/admin/db/{table_key}/add?msg={err}&msg_type=err", status_code=302)
    return RedirectResponse(url=f"/admin/db/{table_key}?msg=记录已创建 (ID: {new_id})", status_code=302)


@app.get("/admin/db/{table_key}/{record_id}/edit", response_class=HTMLResponse)
def db_table_edit_form(request: Request, table_key: str, record_id: str):
    redir = require_admin(request)
    if redir:
        return redir
    r2 = _redirect_users_to_manager(table_key)
    if r2:
        return r2
    return RedirectResponse(url=f"/admin/db/{table_key}?edit={record_id}", status_code=302)


@app.post("/admin/db/{table_key}/{record_id}/edit")
async def db_table_edit(request: Request, table_key: str, record_id: str):
    redir = require_admin(request)
    if redir:
        return redir
    r2 = _redirect_users_to_manager(table_key)
    if r2:
        return r2
    form = await request.form()
    data = {k: v for k, v in form.items()}
    ok, err = update_record(table_key, record_id, data)
    if err:
        return RedirectResponse(url=f"/admin/db/{table_key}?edit={record_id}&msg={err}&msg_type=err", status_code=302)
    return RedirectResponse(url=f"/admin/db/{table_key}?msg=记录已更新", status_code=302)


@app.post("/admin/db/{table_key}/{record_id}/delete")
async def db_table_delete(request: Request, table_key: str, record_id: str):
    redir = require_admin(request)
    if redir:
        return redir
    r2 = _redirect_users_to_manager(table_key)
    if r2:
        return r2
    ok, err = delete_record(table_key, record_id)
    if err:
        return RedirectResponse(url=f"/admin/db/{table_key}?msg={err}&msg_type=err", status_code=302)
    return RedirectResponse(url=f"/admin/db/{table_key}?msg=记录已删除", status_code=302)


# ============ 举报记录状态更新（2026-10-18，App Store 1.2 内容治理） ============

@app.post("/admin/api/reports/{report_id}/status")
async def update_report_status(request: Request, report_id: int):
    """批量或单条更新举报状态。

    请求体（JSON）：
      { "status": "<六态之一>", "review_note": "备注" }
    - status 必填：pending / verified / handled / feedbacked / closed / dismissed 之一
    - review_note 可选：管理员备注
    """
    redir = require_admin(request)
    if redir:
        return redir

    try:
        body = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={"ok": False, "error": "无效的 JSON"})

    new_status = (body.get("status") or "").strip().lower()
    if new_status not in REPORT_STATUSES:
        return JSONResponse(status_code=400, content={"ok": False, "error": "status 必须为六态之一: " + "/".join(REPORT_STATUSES)})
    review_note = (body.get("review_note") or "").strip()[:500]

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 先确认记录存在
            cur.execute("SELECT id, status FROM station_reports WHERE id = %s", (report_id,))
            row = cur.fetchone()
            if not row:
                conn.close()
                return JSONResponse(status_code=404, content={"ok": False, "error": "举报记录不存在"})

            cur.execute(
                "UPDATE station_reports SET status = %s, review_note = %s, reviewed_at = NOW() WHERE id = %s",
                (new_status, review_note or None, report_id),
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        logger.error(f"[reports] 更新举报 #{report_id} 失败: {e}")
        return JSONResponse(status_code=500, content={"ok": False, "error": str(e)})
    finally:
        conn.close()

    return JSONResponse({"ok": True, "id": report_id, "status": new_status})


@app.post("/admin/api/reports/bulk-status")
async def bulk_update_report_status(request: Request):
    """批量更新举报状态。

    请求体（JSON）：
      { "ids": [1, 2, 3], "status": "<六态之一>", "review_note": "备注" }
    """
    redir = require_admin(request)
    if redir:
        return redir

    try:
        body = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={"ok": False, "error": "无效的 JSON"})

    ids = body.get("ids") or []
    new_status = (body.get("status") or "").strip().lower()
    if new_status not in REPORT_STATUSES:
        return JSONResponse(status_code=400, content={"ok": False, "error": "status 必须为六态之一: " + "/".join(REPORT_STATUSES)})
    if not ids:
        return JSONResponse(status_code=400, content={"ok": False, "error": "ids 不能为空"})
    review_note = (body.get("review_note") or "").strip()[:500]

    # 限制单次批量上限，防止误操作
    ids = ids[:100]

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            placeholders = ",".join(["%s"] * len(ids))
            cur.execute(
                f"UPDATE station_reports SET status = %s, review_note = %s, reviewed_at = NOW() "
                f"WHERE id IN ({placeholders})",
                [new_status, review_note or None] + ids,
            )
            updated = cur.rowcount
        conn.commit()
    except Exception as e:
        conn.rollback()
        logger.error(f"[reports] 批量更新失败: {e}")
        return JSONResponse(status_code=500, content={"ok": False, "error": str(e)})
    finally:
        conn.close()

    return JSONResponse({"ok": True, "updated": updated})


def _send_report_feedback_mail(to_addr: str, subject: str, body: str):
    """复用服务器 /home/ubuntu/send_mail.py 发邮件（与 hourly_health 同一机制）。

    返回 (ok, 输出信息截断)；admin_server 以 ubuntu 工作目录运行，脚本可达。
    """
    try:
        result = subprocess.run(
            ["python3", SEND_MAIL_SCRIPT, subject, body, "--to", to_addr],
            capture_output=True, text=True, timeout=60,
        )
        out = ((result.stdout or "") + (result.stderr or "")).strip()
        return result.returncode == 0, out[:500]
    except Exception as e:  # noqa: BLE001
        return False, str(e)[:300]


def _append_review_note(prev: str, content: str) -> str:
    """把反馈内容追加到管理员备注：保留历史，标注日期与「已反馈」"""
    stamp = datetime.now().strftime("%Y-%m-%d")
    entry = f"已反馈({stamp}): {content[:200]}"
    return f"{prev}\n{entry}" if prev else entry


@app.post("/admin/api/reports/{report_id}/feedback")
async def feedback_report(request: Request, report_id: int):
    """把处理结果邮件反馈给举报人，并把状态置为已反馈。

    请求体（JSON）：
      { "content": "处理结果说明" }
    - content 必填（将作为邮件正文核心内容）
    - 该举报未留邮箱时拒绝（历史数据可能为空）
    - 邮件发送失败时不改状态，返回错误让管理员重试
    """
    redir = require_admin(request)
    if redir:
        return redir

    try:
        body = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={"ok": False, "error": "无效的 JSON"})
    content = (body.get("content") or "").strip()[:2000]
    if not content:
        return JSONResponse(status_code=400, content={"ok": False, "error": "反馈内容不能为空"})

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT station_name, contact_email, status, review_note FROM station_reports WHERE id = %s",
                (report_id,),
            )
            row = cur.fetchone()
            if not row:
                return JSONResponse(status_code=404, content={"ok": False, "error": "举报记录不存在"})
            station_name, contact_email, _status, prev_note = row
            if not contact_email:
                return JSONResponse(status_code=400, content={"ok": False, "error": "该举报未留联系邮箱，无法自动反馈"})

            subject = f"【寰宇听风】您举报的电台已有处理结果"
            mail_body = (
                f"您好：\n\n"
                f"您在「寰宇听风」举报的电台「{station_name or ''}」已有处理结果：\n\n"
                f"{content}\n\n"
                f"感谢您帮助我们改善收听环境。如仍有问题，直接回复本邮件即可。\n\n"
                f"—— 寰宇听风团队"
            )
    finally:
        conn.close()

    ok, out = _send_report_feedback_mail(contact_email, subject, mail_body)
    if not ok:
        logger.error(f"[reports] 反馈邮件发送失败 #{report_id} → {contact_email}: {out}")
        return JSONResponse(status_code=500, content={"ok": False, "error": f"邮件发送失败，请重试或线下联系举报人: {out}"})

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE station_reports SET status = 'feedbacked', review_note = %s, reviewed_at = NOW() WHERE id = %s",
                (_append_review_note(prev_note, content), report_id),
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        logger.error(f"[reports] 反馈后状态更新失败 #{report_id}: {e}")
        return JSONResponse(status_code=500, content={"ok": False, "error": f"邮件已发送，但状态更新失败: {e}"})
    finally:
        conn.close()

    return JSONResponse({"ok": True, "id": report_id, "status": "feedbacked"})


@app.post("/admin/invite-codes/generate")
async def admin_generate_invite_codes(request: Request):
    """批量随机生成邀请码（需管理员登录）。

    支持两种返回：
    - 浏览器表单（默认）：302 跳回列表页并显示提示；
    - JSON：带 `Accept: application/json` 或 `?format=json`，返回
      {"ok": true, "created": N, "codes": [...]}（也兼容 JSON 请求体，便于脚本/CLI 批量导出）。
    """
    redir = require_admin(request)
    if redir:
        return redir
    want_json = (request.query_params.get("format") == "json"
                 or "application/json" in (request.headers.get("accept") or "").lower())
    try:
        ctype = (request.headers.get("content-type") or "").lower()
        if "application/json" in ctype:
            body = await request.json()
            count = int(body.get("count", 1))
            vip_days = int(body.get("vip_days", 30))
            quota = int(body.get("quota", 1))
            prefix = (body.get("prefix") or "").strip().upper()
        else:
            form = await request.form()
            count = int(form.get("count", 1) or 1)
            vip_days = int(form.get("vip_days", 30) or 30)
            quota = int(form.get("quota", 1) or 1)
            prefix = (form.get("prefix", "") or "").strip().upper()
    except Exception:
        if want_json:
            return JSONResponse(status_code=400, content={"ok": False, "message": "参数错误"})
        return RedirectResponse(url="/admin/db/invite_codes?msg=参数错误&msg_type=err", status_code=302)
    count = max(1, min(count, 200))
    vip_days = max(1, vip_days)
    quota = max(1, quota)
    # 去除易混字符（O/0/I/1）的字符集
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    codes = []
    attempts = 0
    max_attempts = count * 5
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            while len(codes) < count and attempts < max_attempts:
                attempts += 1
                code = prefix + "".join(secrets.choice(alphabet) for _ in range(8))
                cur.execute(
                    """INSERT INTO invite_codes (code, vip_days, quota)
                       VALUES (%s, %s, %s)
                       ON CONFLICT (code) DO NOTHING""",
                    (code, vip_days, quota),
                )
                if cur.rowcount:
                    codes.append(code)
        conn.commit()
    except Exception as e:
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        conn.close()
        if want_json:
            return JSONResponse(status_code=500, content={"ok": False, "message": f"生成失败: {e}"})
        return RedirectResponse(url=f"/admin/db/invite_codes?msg=生成失败: {e}&msg_type=err", status_code=302)
    conn.close()
    if want_json:
        return JSONResponse(content={"ok": True, "created": len(codes), "codes": codes})
    return RedirectResponse(url=f"/admin/db/invite_codes?msg=已生成 {len(codes)} 个邀请码&msg_type=ok", status_code=302)


@app.get("/admin/invite-codes/users", response_class=HTMLResponse)
def admin_invite_code_users(request: Request):
    """列出用邀请码兑换过 VIP 的用户，并标示剩余有效天数。"""
    redir = require_admin(request)
    if redir:
        return redir
    conn = get_conn()
    rows = []
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT ue.user_id, u.email, ue.product_id AS code, ue.platform,
                       ue.expires_at, ue.created_at AS redeemed_at, ue.is_active,
                       CASE WHEN ue.expires_at IS NULL THEN NULL
                            WHEN ue.expires_at > NOW() THEN CEIL(EXTRACT(EPOCH FROM (ue.expires_at - NOW()))/86400)
                            ELSE 0 END AS remaining_days
                FROM user_entitlements ue
                LEFT JOIN users u ON u.id = ue.user_id
                WHERE ue.source = 'invite_code'
                ORDER BY ue.created_at DESC
                LIMIT 500
                """
            )
            rows = cur.fetchall()
    finally:
        conn.close()
    tpl = _env.get_template("invite_users.html")
    return HTMLResponse(tpl.render(section="db", title="使用邀请码的用户", rows=rows))


def _fmt_ts(v):
    """datetime → 'YYYY-MM-DD HH:MM'；None/非 datetime 原样。"""
    if v is None:
        return None
    try:
        return v.strftime("%Y-%m-%d %H:%M")
    except Exception:  # noqa: BLE001
        return str(v)


@app.get("/admin/trial", response_class=HTMLResponse)
def admin_trial_page(request: Request, msg: str = "", msg_type: str = "ok"):
    """7 天免费 VIP 体验：发放统计 + 台账 + 吊销 + 域名黑名单管理。"""
    redir = require_admin(request)
    if redir:
        return redir
    conn = get_conn()
    stats = {"total": 0, "active": 0, "converted": 0, "revoked": 0}
    trend = []
    rows = []
    blocked = []
    has_trial_grants = False
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM user_entitlements WHERE source='trial'")
            stats["total"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM user_entitlements "
                        "WHERE source='trial' AND is_active AND (expires_at IS NULL OR expires_at > NOW())")
            stats["active"] = cur.fetchone()[0]
            cur.execute(
                "SELECT COUNT(DISTINCT user_id) FROM user_entitlements WHERE source='trial' "
                "AND user_id IN (SELECT user_id FROM user_entitlements "
                " WHERE source IN ('apple_iap','wechat_pay') AND is_active "
                " AND (expires_at IS NULL OR expires_at > NOW()))")
            stats["converted"] = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM user_entitlements WHERE source='trial' AND is_active = FALSE")
            stats["revoked"] = cur.fetchone()[0]
            # 近 7 天发放趋势
            cur.execute("SELECT to_char(created_at,'YYYY-MM-DD') AS day, COUNT(*) AS n "
                        "FROM user_entitlements WHERE source='trial' AND created_at >= NOW() - INTERVAL '7 days' "
                        "GROUP BY 1 ORDER BY 1 DESC")
            trend = [{"day": r[0], "n": r[1]} for r in cur.fetchall()]
            # trial_grants 表是否已建（未建则台账不显示设备列）
            cur.execute("SELECT COUNT(*) FROM pg_tables WHERE tablename='trial_grants'")
            has_trial_grants = cur.fetchone()[0] > 0

        # 台账（LEFT JOIN users 取邮箱；trial_grants 已建则 JOIN 取设备指纹）
        join_dev = ("LEFT JOIN trial_grants tg ON tg.entitlement_id = ue.id") if has_trial_grants else ""
        dev_col = "tg.device_id" if has_trial_grants else "NULL AS device_id"
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT ue.id AS entitlement_id, ue.user_id, u.email, ue.platform,
                       {dev_col},
                       ue.created_at AS granted_at, ue.expires_at, ue.is_active,
                       CASE WHEN ue.expires_at IS NULL THEN NULL
                            ELSE GREATEST(0, CEIL(EXTRACT(EPOCH FROM (ue.expires_at - NOW()))/86400)) END AS remaining_days
                FROM user_entitlements ue
                LEFT JOIN users u ON u.id = ue.user_id
                {join_dev}
                WHERE ue.source='trial'
                ORDER BY ue.created_at DESC
                LIMIT 500
                """
            )
            rows = cur.fetchall()
        # 域名黑名单
        with conn.cursor() as cur:
            cur.execute("SELECT domain FROM trial_blocked_domains ORDER BY domain")
            blocked = [{"domain": r[0]} for r in cur.fetchall()]
    except Exception as e:  # noqa: BLE001
        print("[admin/trial] 查询失败（迁移未建表？）: %s" % e)
    finally:
        conn.close()
    for r in rows:
        r["granted_at"] = _fmt_ts(r.get("granted_at"))
        r["expires_at"] = _fmt_ts(r.get("expires_at"))
    tpl = _env.get_template("trial.html")
    return HTMLResponse(tpl.render(section="trial", title="7 天免费 VIP 体验",
                                    stats=stats, trend=trend, rows=rows, blocked=blocked,
                                    msg=msg, msg_type=msg_type))


@app.post("/admin/trial/revoke")
async def admin_trial_revoke(request: Request):
    """吊销一条试用权益（user_entitlements.is_active=FALSE）→ 用户立即失去试用 VIP。"""
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    ent_id = form.get("entitlement_id")
    conn = get_conn()
    msg, ok = "", False
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE user_entitlements SET is_active=FALSE, updated_at=NOW() "
                        "WHERE id=%s AND source='trial'", (ent_id,))
            ok = cur.rowcount > 0
            conn.commit()
        msg = "已吊销该试用权益" if ok else "记录不存在或已吊销"
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        msg = "吊销失败: %s" % e
    finally:
        conn.close()
    return RedirectResponse(url=f"/admin/trial?msg={quote(msg)}&msg_type={'ok' if ok else 'err'}", status_code=302)


@app.post("/admin/trial/blocked")
async def admin_trial_blocked(request: Request):
    """维护一次性邮箱域名黑名单（命中则不发放试用）。"""
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    add = (form.get("domain") or "").strip().lower()
    rem = (form.get("remove") or "").strip().lower()
    conn = get_conn()
    msg, ok = "", False
    try:
        with conn.cursor() as cur:
            if add:
                cur.execute("INSERT INTO trial_blocked_domains (domain, note) VALUES (%s,'admin') "
                            "ON CONFLICT (domain) DO NOTHING", (add,))
                ok = True
            elif rem:
                cur.execute("DELETE FROM trial_blocked_domains WHERE domain=%s", (rem,))
                ok = cur.rowcount > 0
            else:
                ok = True
            conn.commit()
        msg = "已更新黑名单"
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        msg = "操作失败（trial_blocked_domains 表未建？）: %s" % e
    finally:
        conn.close()
    return RedirectResponse(url=f"/admin/trial?msg={quote(msg)}&msg_type={'ok' if ok else 'err'}", status_code=302)


@app.get("/admin/analytics", response_class=HTMLResponse)
def analytics_page(request: Request, period: str = "7d"):
    redir = require_admin(request)
    if redir:
        return redir
    data = get_analytics(period)
    hourly_map = {r["hour"]: r["listens"] for r in data.get("hourly_dist", [])}
    hourly_map_anon = {r["hour"]: r["listens"] for r in data.get("anon_hourly_dist", [])}
    # 每日匿名数据按日期建立映射（与 daily_listens 对齐）
    daily_map_anon = {r["day"]: r["listens"] for r in data.get("anon_daily_listens", []) if r.get("day")}
    # 每日匿名时长数据映射（与 daily_duration 对齐）
    daily_duration_map_anon = {r["day"]: r["total_seconds"] for r in data.get("anon_daily_duration", []) if r.get("day")}
    tpl = _env.get_template("analytics.html")
    return HTMLResponse(tpl.render(
        section="analytics", period=period, hourly_map=hourly_map,
        hourly_map_anon=hourly_map_anon, daily_map_anon=daily_map_anon,
        daily_duration_map_anon=daily_duration_map_anon, **data))


@app.get("/admin/api/subtitle/daily-detail")
def subtitle_daily_detail(request: Request, day: str):
    """点击字幕柱状图某根柱子 → 返回该天所有字幕使用记录（用户明细）。
    day 格式 YYYY-MM-DD（北京日，与柱状图口径一致：DATE(created_at AT TIME ZONE 'Asia/Shanghai')）。"""
    redir = require_admin(request)
    if redir:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 历史埋点 bug（user-behavior.js 误读 'br_user'）导致登录用户事件
            # user_id 为空。对这类事件用 IP 在 user_history 里反查最近登录用户，
            # 还原昵称；新事件带上 user_id 后走正常联表，无需兜底。
            cur.execute("""
                SELECT e.user_id,
                       e.device_id,
                       e.ip_address,
                       meta::jsonb->>'durationSec'  as duration_sec,
                       meta::jsonb->>'localMode'   as local_mode,
                       e.target_id                  as station_id,
                       COALESCE(NULLIF(u.name, ''), NULLIF(u.email, '')) as user_name,
                       COALESCE(NULLIF(u2.name, ''), NULLIF(u2.email, '')) as ip_user_name,
                       s.name                       as station_name,
                       e.created_at
                FROM user_feature_events e
                LEFT JOIN users u ON u.id::text = NULLIF(e.user_id, '')
                LEFT JOIN LATERAL (
                    SELECT uh.user_id FROM user_history uh
                    WHERE NULLIF(e.user_id, '') IS NULL
                      AND uh.ip_address = e.ip_address
                      AND uh.user_id IS NOT NULL
                    ORDER BY uh.played_at DESC LIMIT 1
                ) h ON TRUE
                LEFT JOIN users u2 ON u2.id = h.user_id
                LEFT JOIN stations s ON s.id::text = e.target_id
                                     OR s.station_uuid::text = e.target_id
                WHERE e.feature = 'subtitle_use'
                  AND DATE(e.created_at AT TIME ZONE 'Asia/Shanghai') = %s::date
                ORDER BY (e.meta::jsonb->>'durationSec')::int DESC
                LIMIT 200
            """, (day,))
            rows = []
            for r in cur.fetchall():
                # 用户标识优先级：登录用户名 > IP 反查用户名 > 登录 ID > IP > 设备 ID > 匿名
                uid = (r.get("user_name")
                       or r.get("ip_user_name")
                       or r.get("user_id")
                       or r.get("ip_address")
                       or r.get("device_id")
                       or "匿名")
                dur_s = int(r.get("duration_sec") or 0)
                stations_label = r.get("station_name") or r.get("station_id") or "—"
                rows.append({
                    "user": uid,
                    "ip": r.get("ip_address") or "",
                    "duration_min": round(dur_s / 60, 1),
                    "duration_sec": dur_s,
                    "local_mode": r.get("local_mode") == "true",
                    "station": stations_label,
                    "station_id": r.get("station_id") or "",
                    "time": str(r.get("created_at", ""))[:16],
                })
            # 该天汇总
            cur.execute("""
                SELECT COUNT(*) as events,
                       COUNT(DISTINCT COALESCE(NULLIF(user_id, ''), NULLIF(device_id, ''), ip_address)) as users,
                       COALESCE(SUM((meta::jsonb->>'durationSec')::int), 0) as total_sec
                FROM user_feature_events
                WHERE feature = 'subtitle_use' AND DATE(created_at AT TIME ZONE 'Asia/Shanghai') = %s::date
            """, (day,))
            summary = cur.fetchone()
    finally:
        conn.close()
    return JSONResponse({
        "day": day,
        "summary": {
            "events": summary["events"] or 0,
            "users": summary["users"] or 0,
            "total_min": round((summary["total_sec"] or 0) / 60, 1),
        },
        "rows": rows,
    })

# ============ 运营看板（实时） ============
# 与一次性导出报告的区别：数据由 /admin/api/ops 每次请求现算（sar/journalctl 结果短时缓存），
# 页面定时重新拉取并重绘 ECharts，因此看板始终反映服务器当前状态。

@app.get("/admin/static/echarts.min.js")
def ops_echarts():
    """本地托管 ECharts，避免依赖外网 CDN（后台原有页面用 Chart.js CDN，此处不强依赖）。"""
    p = Path(__file__).parent / "admin_static" / "echarts.min.js"
    if p.exists():
        return FileResponse(str(p), media_type="application/javascript")
    return JSONResponse({"error": "echarts.min.js not found"}, status_code=404)


@app.get("/admin/api/ops")
def ops_api(request: Request):
    redir = require_admin(request)
    if redir:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    if not OPS_AVAILABLE:
        return JSONResponse({"error": "ops_metrics 模块不可用"}, status_code=500)
    try:
        return JSONResponse(collect_ops())
    except Exception as e:
        logger.exception("ops api failed")
        return JSONResponse({"error": str(e)}, status_code=500)


@app.get("/admin/ops", response_class=HTMLResponse)
def ops_page(request: Request):
    redir = require_admin(request)
    if redir:
        return redir
    tpl = _env.get_template("ops.html")
    return HTMLResponse(tpl.render(section="ops", title="运营看板", ops_available=OPS_AVAILABLE))
