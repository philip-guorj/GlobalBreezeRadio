#!/usr/bin/env python3
"""
BR Admin 管理后台 — admin.globalbreezeradio.com
FastAPI + Jinja2，端口 8300

启动: uvicorn admin_server:app --host 0.0.0.0 --port 8300
"""
import json
import logging
import os
import platform
import re
import secrets
import socket
import subprocess
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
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
          s.name as station_name, uh.nickname, uh.ip_address, uh.played_at, uh.duration, uh.source
          FROM user_history uh
          LEFT JOIN users u ON u.id=uh.user_id
          LEFT JOIN stations s ON uh.station_id::text = s.station_uuid::text OR uh.station_id::text = s.id::text
          ORDER BY uh.id DESC""",
        "list_display_cols": ["station_name", "played_at", "user_email", "nickname", "id", "ip_address", "ip_region", "duration", "source"],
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
          s.name as station_name, lal.played_at, lal.duration, lal.source
          FROM listening_anon_log lal
          LEFT JOIN stations s ON s.id=lal.station_id
          ORDER BY lal.id DESC""",
        "list_display_cols": ["station_name", "played_at", "ip_address", "id", "ip_region", "duration", "source"],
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
    },
}

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("admin_server")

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
    """把秒数格式化为 时-分-秒，如 471327 -> 130时55分27秒"""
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
        return f"{h}时{m}分{sec}秒"
    if m:
        return f"{m}分{sec}秒"
    return f"{sec}秒"

_env.filters["fmt_bytes"] = fmt_bytes
_env.filters["pct_color"] = pct_color
_env.filters["format_duration"] = format_duration
_env.filters["format_hms"] = format_hms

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
            cur.execute("SELECT pg_database_size('radiobreeze')"); d["db_size"] = cur.fetchone()[0]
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

def get_users(offset=0, limit=50, q=""):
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
            FROM users u {where} ORDER BY u.id DESC LIMIT %s OFFSET %s
        """, params + [limit, offset])
        rows = cur.fetchall()
    conn.close()
    return rows, total

def get_analytics(period="7d"):
    interval = {"1d": "1 day", "7d": "7 days", "30d": "30 days", "90d": "90 days"}.get(period, "7 days")
    data = {}
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"SELECT DATE(played_at) as day, COUNT(*) as listens, COUNT(DISTINCT user_id) as users FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["daily_listens"] = cur.fetchall()
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' GROUP BY s.id,s.name,s.country ORDER BY listens DESC LIMIT 10")
        data["top_stations"] = cur.fetchall()
        cur.execute(f"SELECT s.country, COUNT(*) as listens FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' AND s.country!='' GROUP BY s.country ORDER BY listens DESC LIMIT 15")
        data["country_dist"] = cur.fetchall()
        cur.execute(f"SELECT EXTRACT(HOUR FROM played_at)::int as hour, COUNT(*) as listens FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY hour ORDER BY hour")
        data["hourly_dist"] = cur.fetchall()
        cur.execute(f"SELECT COUNT(*) as total_listens, COUNT(DISTINCT user_id) as unique_users, COUNT(DISTINCT station_id) as unique_stations FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["summary"] = cur.fetchone()
        # 匿名收听数据
        cur.execute(f"SELECT DATE(played_at) as day, COUNT(*) as listens, COUNT(DISTINCT ip_address) as anon_users FROM listening_anon_log WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["anon_daily_listens"] = cur.fetchall()
        cur.execute(f"SELECT EXTRACT(HOUR FROM played_at)::int as hour, COUNT(*) as listens FROM listening_anon_log WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY hour ORDER BY hour")
        data["anon_hourly_dist"] = cur.fetchall()
        cur.execute(f"SELECT COUNT(*) as total_listens, COUNT(DISTINCT ip_address) as unique_ips, COUNT(DISTINCT station_id) as unique_stations FROM listening_anon_log WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["anon_summary"] = cur.fetchone()
        # 匿名热门电台 Top 10
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens FROM listening_anon_log lal JOIN stations s ON s.id=lal.station_id WHERE lal.played_at > NOW() - INTERVAL '{interval}' GROUP BY s.id,s.name,s.country ORDER BY listens DESC LIMIT 10")
        data["anon_top_stations"] = cur.fetchall()

        # ============ 收听时长统计 ============
        # 登录用户时长汇总
        cur.execute(f"SELECT COALESCE(SUM(duration), 0) as total_seconds, COALESCE(AVG(duration), 0)::int as avg_seconds, COUNT(*) as listen_count FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["duration_summary"] = cur.fetchone()

        # 匿名用户时长汇总
        cur.execute(f"SELECT COALESCE(SUM(duration), 0) as total_seconds, COALESCE(AVG(duration), 0)::int as avg_seconds, COUNT(*) as listen_count FROM listening_anon_log WHERE played_at > NOW() - INTERVAL '{interval}'")
        data["anon_duration_summary"] = cur.fetchone()

        # 每日时长趋势（登录）
        cur.execute(f"SELECT DATE(played_at) as day, COALESCE(SUM(duration), 0) as total_seconds FROM user_history WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["daily_duration"] = cur.fetchall()

        # 每日时长趋势（匿名）
        cur.execute(f"SELECT DATE(played_at) as day, COALESCE(SUM(duration), 0) as total_seconds FROM listening_anon_log WHERE played_at > NOW() - INTERVAL '{interval}' GROUP BY day ORDER BY day")
        data["anon_daily_duration"] = cur.fetchall()

        # 按总时长排序的电台 TOP 10（登录）
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens, COALESCE(SUM(uh.duration), 0) as total_seconds, COALESCE(AVG(uh.duration), 0)::int as avg_seconds FROM user_history uh JOIN stations s ON s.id=uh.station_id WHERE uh.played_at > NOW() - INTERVAL '{interval}' AND uh.duration > 0 GROUP BY s.id,s.name,s.country ORDER BY total_seconds DESC LIMIT 10")
        data["top_stations_by_duration"] = cur.fetchall()

        # 按总时长排序的电台 TOP 10（匿名）
        cur.execute(f"SELECT s.name, s.country, COUNT(*) as listens, COALESCE(SUM(lal.duration), 0) as total_seconds, COALESCE(AVG(lal.duration), 0)::int as avg_seconds FROM listening_anon_log lal JOIN stations s ON s.id=lal.station_id WHERE lal.played_at > NOW() - INTERVAL '{interval}' AND lal.duration > 0 GROUP BY s.id,s.name,s.country ORDER BY total_seconds DESC LIMIT 10")
        data["anon_top_stations_by_duration"] = cur.fetchall()
    conn.close()
    return data

def init_ip_geo_cache():
    """创建 IP 地理缓存表，并批量解析未缓存的 IP"""
    import geoip2.database
    import requests
    import json
    import time
    db_path = "/home/ubuntu/GeoLite2-City.mmdb"
    reader = geoip2.database.Reader(db_path) if os.path.exists(db_path) else None

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS ip_geo_cache (
                ip_address VARCHAR(45) PRIMARY KEY,
                country VARCHAR(64),
                state VARCHAR(64),
                country_code VARCHAR(8),
                updated_at TIMESTAMP DEFAULT NOW()
            )
        """)
        conn.commit()

        # 批量取未缓存的 IP，或已有但 state 为空的
        cur.execute("""
            SELECT DISTINCT lal.ip_address FROM listening_anon_log lal
            WHERE lal.ip_address IS NOT NULL
            AND (
                NOT EXISTS (SELECT 1 FROM ip_geo_cache WHERE ip_address=lal.ip_address)
                OR EXISTS (SELECT 1 FROM ip_geo_cache WHERE ip_address=lal.ip_address AND (state IS NULL OR state=''))
            )
            LIMIT 5000
        """)
        rows = cur.fetchall()

        if not rows:
            if reader: reader.close()
            conn.close()
            return

        logger.info(f"[geo] Resolving {len(rows)} IPs...")
        from psycopg2.extras import execute_values
        inserts = []
        ipapi_count = 0

        for (ip,) in rows:
            country = state = cc = ""

            # 尝试 GeoLite2 先
            if reader:
                try:
                    resp = reader.city(ip)
                    country = resp.country.name or ""
                    state = resp.subdivisions.most_specific.name if resp.subdivisions else ""
                    cc = resp.country.iso_code or ""
                except Exception:
                    pass

            # 如果 GeoLite2 没有 state，用 ip-api.com 查询
            if not state and country:
                try:
                    ipapi_count += 1
                    r = requests.get(f"http://ip-api.com/json/{ip}?fields=country,regionName,countryCode", timeout=3)
                    if r.ok:
                        data = r.json()
                        if data.get("country"):
                            country = data.get("country", country)
                            state = data.get("regionName", "")
                            cc = data.get("countryCode", cc)
                    time.sleep(0.1)  # 限速 ~600/min
                except Exception:
                    pass

            if country:
                inserts.append((ip, country[:64], state[:64], cc[:8]))

        if inserts:
            execute_values(cur,
                "INSERT INTO ip_geo_cache (ip_address, country, state, country_code) VALUES %s ON CONFLICT (ip_address) DO NOTHING",
                inserts, page_size=100
            )
            conn.commit()
            logger.info(f"[geo] Cached {len(inserts)} IPs (ip-api: {ipapi_count})")

    if reader: reader.close()
    conn.close()

def get_ip_stats():
    # 先缓存新 IP
    init_ip_geo_cache()
    data = {}
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 累计独立 IP 总数（全量）
        cur.execute("""
            SELECT COUNT(*) as total FROM (
                SELECT ip_address FROM listening_anon_log WHERE ip_address IS NOT NULL
                UNION
                SELECT ip_address FROM user_history WHERE ip_address IS NOT NULL
            ) all_ips
        """)
        data["cumulative_total"] = cur.fetchone()

        # 当月独立 IP
        cur.execute("""
            SELECT COUNT(*) as total FROM (
                SELECT lal.ip_address FROM listening_anon_log lal
                WHERE lal.played_at > DATE_TRUNC('month', NOW()) AND lal.ip_address IS NOT NULL
                UNION
                SELECT uh.ip_address FROM user_history uh
                WHERE uh.played_at > DATE_TRUNC('month', NOW()) AND uh.ip_address IS NOT NULL
            ) month_ips
        """)
        data["monthly_total"] = cur.fetchone()

        # ===== 按国家统计 =====
        cur.execute("""
            SELECT COALESCE(c.country, 'Unknown') as country,
                   COUNT(DISTINCT lal.ip_address) as ips,
                   COUNT(*) as hits
            FROM listening_anon_log lal
            LEFT JOIN ip_geo_cache c ON c.ip_address = lal.ip_address
            WHERE lal.played_at > NOW() - INTERVAL '30 days'
            GROUP BY c.country ORDER BY ips DESC
        """)
        data["country_stats"] = cur.fetchall()
        data["country_labels"] = [r["country"][:15] for r in data["country_stats"]]
        data["country_values"] = [r["ips"] for r in data["country_stats"]]

        # ===== 按国家+州（省）统计 =====
        cur.execute("""
            SELECT COALESCE(c.country, 'Unknown') as country,
                   COALESCE(c.state, '-') as state,
                   COUNT(DISTINCT lal.ip_address) as ips,
                   COUNT(*) as hits
            FROM listening_anon_log lal
            LEFT JOIN ip_geo_cache c ON c.ip_address = lal.ip_address
            WHERE lal.played_at > NOW() - INTERVAL '30 days'
            GROUP BY c.country, c.state ORDER BY ips DESC
        """)
        data["country_state_stats"] = cur.fetchall()

        # ===== 每日独立 IP（近 30 天） =====
        cur.execute("""
            WITH daily_union AS (
                SELECT DATE(played_at) as day, ip_address FROM listening_anon_log
                WHERE played_at > NOW() - INTERVAL '30 days' AND ip_address IS NOT NULL
                UNION ALL
                SELECT DATE(played_at) as day, ip_address FROM user_history
                WHERE played_at > NOW() - INTERVAL '30 days' AND ip_address IS NOT NULL
            )
            SELECT day, COUNT(DISTINCT ip_address) as ips
            FROM daily_union GROUP BY day ORDER BY day
        """)
        rows = cur.fetchall()
        data["daily_labels"] = [r["day"].strftime("%m/%d") for r in rows] if rows else []
        data["daily_values"] = [r["ips"] for r in rows] if rows else []

        # ===== 按月统计（今年） =====
        cur.execute("""
            WITH monthly AS (
                SELECT DATE_TRUNC('month', played_at) as month, ip_address FROM listening_anon_log
                WHERE played_at > DATE_TRUNC('year', NOW()) AND ip_address IS NOT NULL
                UNION ALL
                SELECT DATE_TRUNC('month', played_at) as month, ip_address FROM user_history
                WHERE played_at > DATE_TRUNC('year', NOW()) AND ip_address IS NOT NULL
            )
            SELECT to_char(month, 'YYYY-MM') as month_label, COUNT(DISTINCT ip_address) as ips
            FROM monthly GROUP BY month ORDER BY month
        """)
        data["monthly_breakdown"] = cur.fetchall()

        # ===== 近日活跃 IP 排行 =====
        cur.execute("""
            SELECT lal.ip_address,
                   COALESCE(c.country, '?') as country,
                   COALESCE(c.state, '') as state,
                   COUNT(*) as hits,
                   COUNT(DISTINCT DATE(lal.played_at)) as days_active
            FROM listening_anon_log lal
            LEFT JOIN ip_geo_cache c ON c.ip_address = lal.ip_address
            WHERE lal.played_at > NOW() - INTERVAL '7 days' AND lal.ip_address IS NOT NULL
            GROUP BY lal.ip_address, c.country, c.state ORDER BY hits DESC LIMIT 30
        """)
        data["top_ips_7d"] = cur.fetchall()

    conn.close()
    return data

def test_ai(q: str) -> dict:
    r = {"query": q, "status": "unknown"}
    try:
        # 延迟导入，避免模块级崩溃
        try:
            from ai_service import ai_service as _ai
        except Exception as e:
            r["status"] = "error"
            r["error"] = f"AI 服务加载失败: {e}"
            logger.error(f"AI 服务导入失败: {e}")
            return r

        # 检查 AI 是否可用
        if not _ai.available():
            r["status"] = "error"
            r["error"] = "未配置 AI API Key（设置 BR_AI_API_KEY 或 BR_AI_GROQ_API_KEY 等环境变量）"
            return r

        # 带超时的 AI 调用
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(
                _ai.chat,
                messages=[
                    {"role": "system", "content": "你是一个全球网络电台搜索助手。根据用户需求，返回 3-5 个电台的关键词建议。每行一个关键词或短语，例如:\nChinese pop music\nMandarin songs\nCantopop"},
                    {"role": "user", "content": f"用户想听: {q}，推荐搜索关键词"},
                ],
                temperature=0.3,
                max_tokens=200,
            )
            try:
                content, provider = future.result(timeout=30)
            except concurrent.futures.TimeoutError:
                r["status"] = "error"
                r["error"] = "AI 请求超时（30秒）"
                return r

        r["ai_keywords"] = (content or "").strip()
        r["provider"] = provider

        # 数据库查询
        try:
            conn = get_conn()
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("""
                    SELECT id, name, country, language, tags, stream_type, clickcount, lastcheckok
                    FROM stations WHERE is_active=true AND
                    (name ILIKE %s OR tags ILIKE %s OR country ILIKE %s OR language ILIKE %s OR tags_enriched ILIKE %s)
                    ORDER BY clickcount DESC LIMIT 20
                """, (f"%{q}%",) * 5)
                r["db_results"] = cur.fetchall()
            conn.close()
        except Exception as db_err:
            logger.warning(f"AI 查询数据库失败: {db_err}")
            r["db_results"] = []

        r["status"] = "ok"
    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        r["status"] = "error"
        r["error"] = str(e)
        logger.error(f"AI 查询异常:\n{tb}")
    return r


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

def fetch_rows(table_key: str, offset=0, limit=50, q=""):
    """获取表数据（支持搜索和分页）"""
    cfg = TABLE_CONFIG[table_key]
    real_table = get_table_name(table_key)
    pk = cfg["pk"]
    
    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 计数
        count_sql = cfg.get("count_sql", f"SELECT COUNT(*) FROM {real_table}")
        cur.execute(count_sql)
        total = cur.fetchone()[cur.description[0][0]]
        
        # 查询数据
        if "join_list" in cfg:
            base_sql = cfg["join_list"]
            list_cols = cfg.get("list_display_cols", cfg["list_cols"])
        else:
            list_cols = cfg["list_cols"]
            base_sql = f"SELECT {', '.join(list_cols)} FROM {real_table}"
        
        # 搜索
        search_cols = cfg.get("search_cols", [])
        if q and search_cols:
            like_parts = [f"CAST({c} AS TEXT) ILIKE %s" for c in search_cols]
            search_condition = " OR ".join(like_parts)
            if "WHERE" in base_sql.upper():
                base_sql += f" AND ({search_condition})"
            else:
                base_sql += f" WHERE ({search_condition})"
            like_params = [f"%{q}%"] * len(search_cols)
        else:
            like_params = []
        
        # 排序和分页
        if "ORDER BY" not in base_sql.upper():
            base_sql += f" ORDER BY {pk} DESC"
        base_sql += " LIMIT %s OFFSET %s"
        
        cur.execute(base_sql, like_params + [limit, offset])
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
    cols = []
    vals = []
    for k, v in data.items():
        if k in cfg.get("readonly_cols", []):
            continue
        cols.append(k)
        vals.append(v)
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
    sets = []
    vals = []
    for k, v in data.items():
        if k in cfg.get("readonly_cols", []) or k == pk:
            continue
        sets.append(f"{k} = %s")
        vals.append(v)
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
    tpl = _env.get_template("dashboard.html")
    return HTMLResponse(tpl.render(section="dashboard", svr=svr, db=db))

@app.get("/admin/users", response_class=HTMLResponse)
def users_page(request: Request, offset: int = 0, limit: int = 50, q: str = "",
               msg: str = "", msg_type: str = "ok"):
    redir = require_admin(request)
    if redir:
        return redir
    users, total = get_users(offset, limit, q)
    tpl = _env.get_template("users.html")
    return HTMLResponse(tpl.render(section="users", users=users, total=total,
                                   offset=offset, limit=limit, q=q, msg=msg, msg_type=msg_type))


@app.post("/admin/users/{user_id}/edit")
async def users_edit(request: Request, user_id: int):
    """编辑用户邮箱/名称（统一用户管理入口）"""
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    email = (form.get("email") or "").strip()
    name = (form.get("name") or "").strip()
    if not email:
        return RedirectResponse(url=f"/admin/users?msg={quote('邮箱不能为空')}&msg_type=err", status_code=302)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET email=%s, name=%s WHERE id=%s", (email, name, user_id))
            if cur.rowcount == 0:
                conn.rollback()
                conn.close()
                return RedirectResponse(url=f"/admin/users?msg={quote('用户不存在')}&msg_type=err", status_code=302)
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        return RedirectResponse(url=f"/admin/users?msg={quote(str(e))}&msg_type=err", status_code=302)
    conn.close()
    return RedirectResponse(url=f"/admin/users?msg={quote('用户已更新')}&msg_type=ok", status_code=302)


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
            detail["user"] = {k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in row.items()}

            # 最近登录记录（从 user_history 中的收听行为推断）
            cur.execute("""
                SELECT DATE(played_at) as time, COUNT(*) as listens, COUNT(DISTINCT station_id) as stations
                FROM user_history WHERE user_id = %s
                GROUP BY DATE(played_at)
                ORDER BY DATE(played_at) DESC LIMIT 30
            """, (user_id,))
            detail["login_history"] = [{k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in r.items()} for r in cur.fetchall()]

            # 最近收听记录
            cur.execute("""
                SELECT uh.id, uh.station_id, s.name as station_name, uh.played_at, uh.duration, uh.source, uh.ip_address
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
            profile["user"] = {k: (v.isoformat() if hasattr(v, 'isoformat') else str(v)) for k, v in row.items()}
            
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
                    "first_listen": r["first_listen"].isoformat() if r["first_listen"] else None,
                    "last_listen": r["last_listen"].isoformat() if r["last_listen"] else None,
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
            
            # 收听时间分布（UTC 小时）
            cur.execute("""
                SELECT EXTRACT(HOUR FROM played_at) as hour, COUNT(*) as count
                FROM user_history
                WHERE user_id = %s
                GROUP BY EXTRACT(HOUR FROM played_at)
                ORDER BY hour
            """, (user_id,))
            hour_dist = {}
            for r in cur.fetchall():
                hour_dist[int(r["hour"])] = int(r["count"])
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
                SELECT COUNT(DISTINCT DATE(played_at)) as days
                FROM user_history WHERE user_id = %s
            """, (user_id,))
            profile["active_days"] = int(cur.fetchone()["days"])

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
                "SELECT browser FROM user_usage_sessions WHERE user_id=%s ORDER BY last_active_at DESC LIMIT 1",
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
                "SELECT ua FROM user_page_views WHERE user_id=%s ORDER BY created_at DESC LIMIT 1",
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
    
    # 时区推断（基于收听高峰）
    if hour_dist:
        peak_hour = max(hour_dist, key=hour_dist.get)
        # 假设用户在中国（UTC+8）
        local_peak = (peak_hour + 8) % 24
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
    rows, total, list_cols = fetch_rows(table_key, offset, limit, q)
    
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
                    "value": record.get(cname),
                })
    
    tpl = _env.get_template("db_table.html")
    return HTMLResponse(tpl.render(
        section="db", title=cfg["title"], table=table_key,
        pk=cfg["pk"], list_cols=list_cols, rows=rows,
        total=total, offset=offset, limit=limit, q=q,
        searchable=bool(cfg.get("search_cols")),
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
        pk=cfg["pk"], list_cols=[], rows=[],
        total=0, offset=0, limit=50, q="",
        searchable=False, can_add=False, can_edit=False, can_delete=False,
        show_form=True, edit_id=None, form_cols=form_cols,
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

@app.get("/admin/ipstats", response_class=HTMLResponse)
def ipstats_page(request: Request):
    redir = require_admin(request)
    if redir:
        return redir
    data = get_ip_stats()
    tpl = _env.get_template("ipstats.html")
    return HTMLResponse(tpl.render(section="ipstats", **data))

@app.get("/admin/ai", response_class=HTMLResponse)
def ai_page(request: Request, q: str = ""):
    redir = require_admin(request)
    if redir:
        return redir
    result = None
    if q.strip():
        result = test_ai(q)
    tpl = _env.get_template("ai.html")
    return HTMLResponse(tpl.render(section="ai", query=q, result=result))


# ========== 用户行为统计 ==========

# 功能事件 → 中文标签（展示用，未知的保留原名）
_FEATURE_NAMES = {
    "play": "播放电台",
    "enter_home": "进入首页",
    "enter_search": "进入搜索",
    "enter_recording": "进入录音",
    "enter_mine": "进入我的",
    "enter_cat_recommend": "推荐频道",
    "enter_cat_favorites": "收藏频道",
    "enter_cat_category": "分类频道",
    "enter_cat_explore": "探索频道",
}


def _page_display_name(url, station_names):
    """把埋点页面 URL 变成人类可读的展示名（admin usage 页）"""
    import re
    if not url:
        return url
    if url == "/":
        return "首页"
    m = re.search(r"/(?:station|live)/([0-9a-fA-F\-]{36})", url)
    if m:
        name = station_names.get(m.group(1))
        kind = "独立播放页" if url.startswith("/live/") else "播放页"
        return f"{kind} · {name}" if name else f"{kind} · 未知电台"
    m = re.search(r"/(?:station|live)/(\d+)", url)
    if m:
        name = station_names.get(m.group(1))
        kind = "独立播放页" if url.startswith("/live/") else "播放页"
        return f"{kind} · {name}" if name else f"{kind} · 未知电台"
    if url.startswith("/search"):
        return "搜索页"
    if url.startswith("/recording"):
        return "录音页"
    if url.startswith("/mine"):
        return "我的"
    if url.startswith("/s/"):
        return "分享播放页"
    return url


def get_usage_stats(period="7d"):
    """获取用户行为统计数据"""
    interval_map = {"1d": "1 day", "7d": "7 days", "30d": "30 days", "90d": "90 days"}
    interval = interval_map.get(period, "7 days")
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 摘要：总会话数、活跃用户、平均停留时长
            cur.execute(f"""
                SELECT
                    COUNT(*) as total_sessions,
                    COUNT(DISTINCT user_id) as logged_users,
                    COUNT(DISTINCT device_id) as anon_devices,
                    COALESCE(AVG(duration_seconds), 0)::int as avg_duration
                FROM user_page_views
                WHERE created_at > NOW() - INTERVAL '{interval}'
            """)
            summary = cur.fetchone()

            # 当前在线（近 3 分钟有心跳的会话）
            cur.execute("""
                SELECT COUNT(*) AS online_now,
                       COUNT(DISTINCT user_id) AS online_logged,
                       COUNT(DISTINCT device_id) AS online_anon
                FROM user_usage_sessions
                WHERE last_active_at > NOW() - INTERVAL '3 minutes'
            """)
            online = cur.fetchone()

            # 近7天每日访问趋势
            cur.execute(f"""
                SELECT DATE(created_at) as day, COUNT(*) as sessions,
                       COALESCE(AVG(duration_seconds), 0)::int as avg_dur
                FROM user_page_views
                WHERE created_at > NOW() - INTERVAL '{interval}'
                GROUP BY DATE(created_at) ORDER BY day
            """)
            daily_trend = cur.fetchall()

            # 热门页面 TOP 15
            cur.execute(f"""
                SELECT page_url, COUNT(*) as views,
                       COALESCE(AVG(duration_seconds), 0)::int as avg_dur,
                       COALESCE(MIN(duration_seconds), 0) as min_dur,
                       COALESCE(MAX(duration_seconds), 0) as max_dur
                FROM user_page_views
                WHERE created_at > NOW() - INTERVAL '{interval}'
                GROUP BY page_url ORDER BY views DESC LIMIT 15
            """)
            top_pages = cur.fetchall()

            # 功能事件统计
            cur.execute(f"""
                SELECT feature, COUNT(*) as cnt
                FROM user_feature_events
                WHERE created_at > NOW() - INTERVAL '{interval}'
                GROUP BY feature ORDER BY cnt DESC LIMIT 20
            """)
            feature_stats = cur.fetchall()

            # 最近功能事件列表（LEFT JOIN stations 把目标 UUID 解析为站名）
            cur.execute(f"""
                SELECT e.feature, e.target_id, e.meta, e.browser, e.ua, e.created_at,
                       CASE WHEN e.user_id IS NOT NULL THEN 1 ELSE 0 END as is_logged,
                       s.name AS target_station_name
                FROM user_feature_events e
                LEFT JOIN stations s ON s.station_uuid::text = e.target_id OR s.id::text = e.target_id
                WHERE e.created_at > NOW() - INTERVAL '{interval}'
                ORDER BY e.created_at DESC LIMIT 50
            """)
            recent_events = cur.fetchall()

            # 按浏览器分布
            cur.execute(f"""
                SELECT browser, COUNT(*) as cnt
                FROM user_page_views
                WHERE created_at > NOW() - INTERVAL '{interval}'
                GROUP BY browser ORDER BY cnt DESC
            """)
            browser_dist = cur.fetchall()

            # 活跃用户列表（LEFT JOIN users 显示可读用户名/邮箱）
            cur.execute(f"""
                SELECT v.user_id, u.email AS user_email, u.name AS user_name,
                       COUNT(*) as sessions,
                       COALESCE(SUM(v.duration_seconds), 0) as total_sec
                FROM user_page_views v
                LEFT JOIN users u ON u.id = NULLIF(v.user_id, '')::int
                WHERE v.user_id IS NOT NULL AND v.user_id ~ '^[0-9]+$'
                  AND v.created_at > NOW() - INTERVAL '{interval}'
                GROUP BY v.user_id, u.email, u.name
                ORDER BY total_sec DESC LIMIT 20
            """)
            active_users = cur.fetchall()

            # ---- 展示层翻译：UUID/URL → 电台名等可读文案 ----
            want = set()
            for row in recent_events:
                if row.get("target_id"):
                    want.add(row["target_id"])
            for row in top_pages:
                m = re.search(r"/(?:station|live)/([0-9a-fA-F\-]+)", row["page_url"])
                if m:
                    want.add(m.group(1))
            station_names = {}
            if want:
                uuids = {x for x in want if re.match(r'^[0-9a-fA-F-]{36}$', x)}
                nums  = {x for x in want if re.match(r'^\d+$', x)}
                if uuids:
                    cur.execute("SELECT station_uuid, name FROM stations WHERE station_uuid::text = ANY(%s)", (list(uuids),))
                    station_names.update({r["station_uuid"]: r["name"] for r in cur.fetchall()})
                if nums:
                    cur.execute("SELECT id::text, name FROM stations WHERE id::text = ANY(%s)", (list(nums),))
                    station_names.update({r["id"]: r["name"] for r in cur.fetchall()})
            for row in recent_events:
                row["feature_name"] = _FEATURE_NAMES.get(row["feature"], row["feature"])
                sid = row.get("target_id")
                row["target_name"] = station_names.get(sid) if sid else None
            for row in top_pages:
                row["display_name"] = _page_display_name(row["page_url"], station_names)
            for row in feature_stats:
                row["feature_name"] = _FEATURE_NAMES.get(row["feature"], row["feature"])

        return {
            "summary": summary,
            "daily_trend": daily_trend,
            "top_pages": top_pages,
            "feature_stats": feature_stats,
            "recent_events": recent_events,
            "browser_dist": browser_dist,
            "active_users": active_users,
            "online": online,
        }
    finally:
        conn.close()


@app.get("/admin/usage", response_class=HTMLResponse)
def usage_page(request: Request, period: str = "7d"):
    redir = require_admin(request)
    if redir:
        return redir
    data = get_usage_stats(period)
    # 构造每日趋势 JSON 供前端 Chart.js 使用
    daily_labels = [r["day"].strftime("%m-%d") if hasattr(r["day"], "strftime") else str(r["day"]) for r in data["daily_trend"]]
    daily_sessions = [r["sessions"] for r in data["daily_trend"]]
    daily_avg_dur = [r["avg_dur"] for r in data["daily_trend"]]
    # 浏览器分布
    browser_labels = [r["browser"] or "Unknown" for r in data["browser_dist"]]
    browser_values = [r["cnt"] for r in data["browser_dist"]]
    # 功能事件
    feature_labels = [r["feature_name"] for r in data["feature_stats"]]
    feature_values = [r["cnt"] for r in data["feature_stats"]]
    tpl = _env.get_template("usage.html")
    return HTMLResponse(tpl.render(
        section="usage", period=period,
        daily_labels=json.dumps(daily_labels), daily_sessions=json.dumps(daily_sessions),
        daily_avg_dur=json.dumps(daily_avg_dur),
        browser_labels=json.dumps(browser_labels), browser_values=json.dumps(browser_values),
        feature_labels=json.dumps(feature_labels), feature_values=json.dumps(feature_values),
        **data
    ))


@app.get("/admin/api/usage/online")
def usage_online_api(request: Request):
    """当前在线人数 JSON（usage.html 每 30s 轮询）"""
    redir = require_admin(request)
    if redir:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT COUNT(*) AS online_now,
                          COUNT(DISTINCT user_id) AS online_logged,
                          COUNT(DISTINCT device_id) AS online_anon
                   FROM user_usage_sessions
                   WHERE last_active_at > NOW() - INTERVAL '3 minutes'"""
            )
            row = dict(cur.fetchone())
        return row
    finally:
        conn.close()


# ========== 服务器管理 ==========

SERVICES = ["br-api", "br-auth", "br-admin", "nginx", "postgresql"]
LOG_FILES = {
    "syslog": "/var/log/syslog",
    "auth.log": "/var/log/auth.log",
    "nginx/error.log": "/var/log/nginx/error.log",
    "nginx/access.log": "/var/log/nginx/access.log",
    "br-api.log": "/var/log/br-api.log",
    "br-auth.log": "/var/log/br-auth.log",
    "br-admin.log": "/var/log/br-admin.log",
    "journalctl-br-api": "journalctl -u br-api -n 200 --no-pager",
    "journalctl-br-auth": "journalctl -u br-auth -n 200 --no-pager",
    "journalctl-br-admin": "journalctl -u br-admin -n 200 --no-pager",
}


# ========== 系统负载趋势（sysstat sa 归档） ==========

SYSSTAT_DIR = "/var/log/sysstat"
_SADF_TIMEOUT = 25
_SA_CACHE: dict[str, tuple[float, dict]] = {}
_SA_CACHE_TTL = 45  # 秒
_SA_LOCK = threading.Lock()
_SA_FIELDS = {
    "cpu": ("%user", "%nice", "%system", "%iowait", "%steal", "%idle"),
    "io": ("bread/s", "bwrtn/s"),
    "mem": ("kbmemfree", "kbavail", "kbmemused", "%memused", "kbcached"),
    "load": ("ldavg-1", "ldavg-5", "ldavg-15"),
    "net": ("rxkB/s", "txkB/s"),
}
_SA_METRICS = tuple(_SA_FIELDS.keys())


def _sysstat_files(days: int) -> list[str]:
    """返回最近 days 天内存在的 sa 归档（含今天），按日期升序。
    兼容 saDD(旧版 cron) 与 saYYYYMMDD(当前 systemd) 两种命名，同日双份时取更新时间新的。"""
    if not os.path.isdir(SYSSTAT_DIR):
        return []
    out = []
    today = datetime.now().date()
    for i in range(days - 1, -1, -1):
        d = today - timedelta(days=i)
        cands = [f"{SYSSTAT_DIR}/sa{d:%d}", f"{SYSSTAT_DIR}/sa{d:%Y%m%d}"]
        exist = [c for c in cands if os.path.exists(c)]
        if exist:
            out.append(max(exist, key=os.path.getmtime))
    return out


def _run_sadf(path: str) -> str:
    """一次读出一个 sa 归档的 CPU/磁盘/内存/负载/网络全部指标节"""
    cmd = ["sudo", "-n", "sadf", "-d", "-t", "--iface=eth0",
           path, "--", "-u", "-q", "-r", "-b", "-n", "DEV"]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=_SADF_TIMEOUT)
        if r.returncode != 0:
            logger.warning(f"sadf 读取失败 {path}: {r.stderr[:200]}")
            return ""
        return r.stdout
    except Exception as e:
        logger.warning(f"sadf 执行异常 {path}: {e}")
        return ""


def _to_float(v):
    try:
        if v is None or v == "":
            return None
        f = float(v)
        return f if f == f else None  # NaN -> None
    except (TypeError, ValueError):
        return None


def _parse_sadf_text(text: str) -> dict:
    """解析 sadf -d -t 多节 CSV 输出 → {metric: {ts_str: {field: value}}}"""
    data = {m: {} for m in _SA_METRICS}
    cols: list[str] = []
    section = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            cols = [c.strip() for c in line[1:].strip().split(";")]
            if "timestamp" not in cols:
                section = None
                continue
            if "%user" in cols and "CPU" in cols:
                section = "cpu"
            elif "bread/s" in cols:
                section = "io"
            elif "%memused" in cols:
                section = "mem"
            elif "ldavg-1" in cols:
                section = "load"
            elif "IFACE" in cols:
                section = "net"
            else:
                section = None
            continue
        if not section:
            continue
        parts = line.split(";")
        if len(parts) < len(cols):
            continue
        row = {cols[i]: parts[i].strip() for i in range(len(cols))}
        if section == "cpu" and row.get("CPU") != "-1":
            continue  # 只保留 all CPU 汇总
        if section == "net" and row.get("IFACE") != "eth0":
            continue  # 只保留主网卡
        ts = row.get("timestamp", "")
        if not ts:
            continue
        rec = {}
        for k in _SA_FIELDS[section]:
            rec[k] = _to_float(row.get(k))
        # 非数值行（首行注释已排除，这里是保险）
        if all(v is None for v in rec.values()):
            continue
        data[section][ts] = rec
    return data


def _merge_days(days: int) -> dict:
    merged = {m: {} for m in _SA_METRICS}
    for path in _sysstat_files(days):
        part = _parse_sadf_text(_run_sadf(path))
        for m in _SA_METRICS:
            merged[m].update(part[m])
    return merged


def _bucket_mean(records: list, fields: tuple) -> list:
    """把某时间桶内的多条采样聚合为逐字段均值（空桶返回 None 列表）"""
    if not records:
        return [None] * len(fields)
    out = []
    for k in fields:
        vals = [r[k] for r in records if r and r.get(k) is not None]
        out.append(round(sum(vals) / len(vals), 2) if vals else None)
    return out


def get_load_trend(rng: str = "24h") -> dict:
    """
    读取 sysstat sa 归档并聚合为趋势数据。
    rng: 24h=10分钟原始点 | 7d=按小时均值 | 30d=按天均值
    """
    if rng not in ("24h", "7d", "30d"):
        rng = "24h"
    days = {"24h": 2, "7d": 8, "30d": 31}[rng]
    with _SA_LOCK:
        hit = _SA_CACHE.get(rng)
        if hit and time.time() - hit[0] < _SA_CACHE_TTL:
            return hit[1]

    merged = _merge_days(days)
    # 时间轴：与各指标采样点完全一致的 ts 并集
    ts_all = sorted(set().union(*(set(v.keys()) for v in merged.values())))

    # 24h 视口截断（文件取 2 天是为了覆盖跨午夜）
    if rng == "24h":
        since = datetime.now() - timedelta(hours=24)
        since_s = since.strftime("%Y-%m-%d %H:%M:%S")
        ts_all = [t for t in ts_all if t >= since_s]

    if not ts_all:
        result = {"ok": False, "reason": "no data"}
    else:
        # 决定时间桶边界
        buckets: list[str] = []
        bucket_of = {}
        if rng == "24h":
            buckets = ts_all
            bucket_of = {t: t for t in ts_all}
            label = lambda t: t[5:16]  # 09-02 14:40
        elif rng == "7d":
            keys = sorted({t[:13] for t in ts_all})  # 按 小时 桶
            buckets = keys
            bucket_of = {t: t[:13] for t in ts_all}
            label = lambda k: f"{k[5:7]}-{k[8:10]} {k[11:13]}:00"
        else:
            keys = sorted({t[:10] for t in ts_all})  # 按 天 桶
            buckets = keys
            bucket_of = {t: t[:10] for t in ts_all}
            label = lambda k: f"{k[5:7]}-{k[8:10]}"

        labels = [label(b) for b in buckets]
        cpu_u, cpu_s, cpu_iw = [], [], []
        ld1, ld5, ld15 = [], [], []
        mem_pct, io_r, io_w, net_rx, net_tx = [], [], [], [], []
        all_cpu_vals, cpu_max = [], None

        for b in buckets:
            idxs = [i for i, t in enumerate(ts_all) if bucket_of[t] == b]
            recs_cpu = [merged["cpu"][ts_all[i]] for i in idxs]
            u, s, iw = _bucket_mean(recs_cpu, ("%user", "%system", "%iowait"))
            cpu_u.append(u); cpu_s.append(s); cpu_iw.append(iw)
            if rng == "24h":  # 原始点直接算整机使用率
                idle = merged["cpu"].get(b, {}).get("%idle")
                used = round(100 - idle, 2) if idle is not None else None
                if used is not None:
                    all_cpu_vals.append(used)
                    cpu_max = max(cpu_max or 0, used)
            else:
                idle = _bucket_mean(recs_cpu, ("%idle",))[0]
                used = round(100 - idle, 2) if idle is not None else None
                if used is not None:
                    all_cpu_vals.append(used)
                    cpu_max = max(cpu_max or 0, used)

            recs_load = [merged["load"][ts_all[i]] for i in idxs]
            a, b5, b15 = _bucket_mean(recs_load, ("ldavg-1", "ldavg-5", "ldavg-15"))
            ld1.append(a); ld5.append(b5); ld15.append(b15)

            recs_mem = [merged["mem"][ts_all[i]] for i in idxs]
            mp = _bucket_mean(recs_mem, ("%memused",))[0]
            mem_pct.append(mp)

            recs_io = [merged["io"][ts_all[i]] for i in idxs]
            rv, wv = _bucket_mean(recs_io, ("bread/s", "bwrtn/s"))
            io_r.append(rv); io_w.append(wv)

            recs_net = [merged["net"][ts_all[i]] for i in idxs]
            rxv, txv = _bucket_mean(recs_net, ("rxkB/s", "txkB/s"))
            net_rx.append(rxv); net_tx.append(txv)

        last_ld1 = next((x for x in reversed(ld1) if x is not None), None)
        last_mem = next((x for x in reversed(mem_pct) if x is not None), None)
        result = {
            "ok": True,
            "labels": labels,
            "cpu_user": cpu_u, "cpu_system": cpu_s, "cpu_iowait": cpu_iw,
            "ld1": ld1, "ld5": ld5, "ld15": ld15,
            "mem": mem_pct, "io_r": io_r, "io_w": io_w,
            "net_rx": net_rx, "net_tx": net_tx,
            "summary": {
                "cpu_avg": round(sum(all_cpu_vals) / len(all_cpu_vals), 1) if all_cpu_vals else None,
                "cpu_max": cpu_max,
                "load1_now": last_ld1,
                "mem_now": last_mem,
                "first_ts": ts_all[0],
                "last_ts": ts_all[-1],
                "points": len(ts_all),
            },
        }

    with _SA_LOCK:
        _SA_CACHE[rng] = (time.time(), result)
    return result


def get_server_info() -> dict:
    """获取服务器详细信息"""
    info = {}
    try:
        info["hostname"] = socket.gethostname()
        info["os"] = f"{platform.system()} {platform.release()}"
        info["kernel"] = platform.release()

        # uptime
        try:
            out = subprocess.check_output(["uptime", "-p"], text=True, timeout=5).strip()
            info["uptime"] = out.replace("up ", "")
        except Exception:
            info["uptime"] = "-"

        # load
        try:
            out = subprocess.check_output(["cat", "/proc/loadavg"], text=True, timeout=5).strip()
            info["load"] = " ".join(out.split()[:3])
        except Exception:
            info["load"] = "-"

        # CPU usage
        try:
            out = subprocess.check_output(["top", "-bn1"], text=True, timeout=5)
            for line in out.split("\n"):
                if "%Cpu" in line or "Cpu(s)" in line:
                    parts = line.split(",")
                    idle = [p for p in parts if "id" in p]
                    if idle:
                        info["cpu_usage"] = round(100 - float(idle[0].strip().split()[0]), 1)
                    break
        except Exception:
            info["cpu_usage"] = 0

        # Memory
        try:
            out = subprocess.check_output(["free", "-b"], text=True, timeout=5)
            for line in out.split("\n"):
                if line.startswith("Mem:"):
                    p = line.split()
                    total = int(p[1])
                    used = int(p[2])
                    avail = int(p[6])
                    info["mem_total"] = total
                    info["mem_used"] = used
                    info["mem_total_fmt"] = fmt_bytes(total)
                    info["mem_used_fmt"] = f"{fmt_bytes(used)} / {fmt_bytes(avail)}"
                    info["mem_pct"] = round((total - avail) / total * 100, 1)
                    break
        except Exception:
            info["mem_total_fmt"] = "-"
            info["mem_used_fmt"] = "-"
            info["mem_pct"] = 0

        # Disk
        try:
            out = subprocess.check_output(["df", "-B1", "/"], text=True, timeout=5)
            for line in out.split("\n")[1:]:
                if line.strip():
                    p = line.split()
                    total = int(p[1])
                    used = int(p[2])
                    info["disk_total_fmt"] = fmt_bytes(total)
                    info["disk_used_fmt"] = f"{fmt_bytes(used)} / {fmt_bytes(int(p[3]))}"
                    info["disk_pct"] = float(p[4].replace("%", ""))
                    break
        except Exception:
            info["disk_total_fmt"] = "-"
            info["disk_used_fmt"] = "-"
            info["disk_pct"] = 0

        # Process count
        try:
            out = subprocess.check_output(["ps", "aux"], text=True, timeout=5)
            info["process_count"] = len(out.strip().split("\n")) - 1
        except Exception:
            info["process_count"] = "-"

    except Exception as e:
        logger.warning(f"获取服务器信息失败: {e}")
    return info


def get_services_status() -> list[dict]:
    """获取所有服务的状态"""
    result = []
    for svc in SERVICES:
        s = {"name": svc, "active": False, "pid": None, "mem": None, "uptime": None}
        try:
            out = subprocess.check_output(
                ["systemctl", "is-active", svc], text=True, timeout=5, stderr=subprocess.DEVNULL
            ).strip()
            s["active"] = out == "active"
        except Exception:
            s["active"] = False

        if s["active"]:
            try:
                # 获取 PID
                out = subprocess.check_output(
                    ["systemctl", "show", svc, "--property=MainPID"], text=True, timeout=5
                ).strip()
                pid = out.split("=")[1] if "=" in out else ""
                s["pid"] = pid if pid and pid != "0" else None

                # 获取内存
                out = subprocess.check_output(
                    ["systemctl", "show", svc, "--property=MemoryCurrent"], text=True, timeout=5
                ).strip()
                mem_str = out.split("=")[1] if "=" in out else ""
                if mem_str and mem_str != "[not set]":
                    s["mem"] = fmt_bytes(int(mem_str))

                # 获取运行时间
                out = subprocess.check_output(
                    ["systemctl", "show", svc, "--property=ActiveEnterTimestamp"], text=True, timeout=5
                ).strip()
                ts = out.split("=", 1)[1] if "=" in out else ""
                if ts:
                    from datetime import datetime as _dt
                    try:
                        # 格式: "Mon 2026-05-31 10:30:00 CST"
                        parts = ts.split(" ", 1)
                        if len(parts) > 1:
                            enter = _dt.strptime(parts[1].rsplit(" ", 1)[0], "%Y-%m-%d %H:%M:%S")
                            delta = datetime.now() - enter
                            days = delta.days
                            hours = delta.seconds // 3600
                            mins = (delta.seconds % 3600) // 60
                            if days > 0:
                                s["uptime"] = f"{days}天{hours}小时"
                            elif hours > 0:
                                s["uptime"] = f"{hours}小时{mins}分"
                            else:
                                s["uptime"] = f"{mins}分钟"
                    except Exception:
                        pass
            except Exception:
                pass

        result.append(s)
    return result


def read_log_file(log_key: str, lines: int = 50) -> str:
    """读取日志文件内容"""
    target = LOG_FILES.get(log_key)
    if not target:
        return "未知日志文件"

    try:
        if target.startswith("journalctl"):
            # journalctl 命令
            cmd = target.split()
            out = subprocess.check_output(cmd, text=True, timeout=10, stderr=subprocess.STDOUT)
            return out.strip()
        else:
            # 普通文件，用 tail 读取最后 N 行
            if not os.path.exists(target):
                return f"文件不存在: {target}"
            out = subprocess.check_output(
                ["tail", f"-n{lines}", target], text=True, timeout=10, stderr=subprocess.STDOUT
            )
            return out.strip()
    except subprocess.CalledProcessError as e:
        return f"读取失败: {e.output if e.output else str(e)}"
    except Exception as e:
        return f"读取失败: {e}"


def run_server_action(action: str, service: str = "") -> tuple[bool, str]:
    """执行服务器操作，返回 (success, message)"""
    try:
        if action == "restart_service" and service:
            subprocess.run(["systemctl", "restart", service], check=True, timeout=30)
            return True, f"服务 {service} 已重启"

        elif action == "restart_nginx":
            subprocess.run(["systemctl", "restart", "nginx"], check=True, timeout=30)
            return True, "Nginx 已重启"

        elif action == "restart_postgres":
            subprocess.run(["systemctl", "restart", "postgresql"], check=True, timeout=30)
            return True, "PostgreSQL 已重启"

        elif action == "restart_all_br":
            results = []
            for svc in ["br-api", "br-auth", "br-admin"]:
                try:
                    subprocess.run(["systemctl", "restart", svc], check=True, timeout=30)
                    results.append(f"{svc}: OK")
                except Exception as e:
                    results.append(f"{svc}: {e}")
            return True, "BR 服务重启结果: " + ", ".join(results)

        elif action == "reboot":
            subprocess.Popen(["shutdown", "-r", "+1", "Admin panel scheduled reboot"])
            return True, "服务器将在 1 分钟后重启"

        elif action == "shutdown":
            subprocess.Popen(["shutdown", "-h", "+1", "Admin panel scheduled shutdown"])
            return True, "服务器将在 1 分钟后关机"

        elif action == "cleanup_logs":
            out = subprocess.check_output(
                ["journalctl", "--vacuum-time=7d"], text=True, timeout=30, stderr=subprocess.STDOUT
            )
            # 清理旧 nginx 日志
            for f in Path("/var/log/nginx").glob("*.gz"):
                f.unlink(missing_ok=True)
            return True, "已清理 7 天前的日志: " + out.strip()[-100:]

        elif action == "cleanup_tmp":
            out = subprocess.check_output(
                ["find", "/tmp", "-type", "f", "-atime", "+3", "-delete", "-print"],
                text=True, timeout=30, stderr=subprocess.STDOUT
            )
            count = len([l for l in out.strip().split("\n") if l.strip()])
            return True, f"已清理 /tmp 目录中 3 天前的文件，共 {count} 个"

        elif action == "cleanup_apt":
            out = subprocess.check_output(
                ["apt-get", "clean"], text=True, timeout=30, stderr=subprocess.STDOUT
            )
            subprocess.run(["apt-get", "autoremove", "-y"], capture_output=True, timeout=60)
            return True, "APT 缓存已清理"

        else:
            return False, f"未知操作: {action}"

    except subprocess.CalledProcessError as e:
        return False, f"操作失败: {e.output if hasattr(e, 'output') and e.output else str(e)}"
    except Exception as e:
        return False, f"操作失败: {e}"


@app.get("/admin/server", response_class=HTMLResponse)
def server_page(request: Request, log: str = "syslog", lines: int = 50, msg: str = "", msg_type: str = "ok",
                rng: str = Query("24h", alias="range")):
    redir = require_admin(request)
    if redir:
        return redir
    if rng not in ("24h", "7d", "30d"):
        rng = "24h"
    trend = get_load_trend(rng)
    info = get_server_info()
    services = get_services_status()
    log_content = read_log_file(log, lines)
    tpl = _env.get_template("server.html")
    return HTMLResponse(tpl.render(
        section="server", info=info, services=services,
        log_files=list(LOG_FILES.keys()), current_log=log,
        lines=lines, log_content=log_content,
        msg=msg, msg_type=msg_type,
        trend=trend, trend_range=rng,
        trend_json=json.dumps(trend, ensure_ascii=False),
    ))


@app.post("/admin/server", response_class=HTMLResponse)
async def server_action(request: Request):
    redir = require_admin(request)
    if redir:
        return redir
    form = await request.form()
    action = form.get("action", "")
    service = form.get("service", "")
    ok, msg = run_server_action(action, service)
    msg_type = "ok" if ok else "err"
    return RedirectResponse(url=f"/admin/server?msg={msg}&msg_type={msg_type}", status_code=302)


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
