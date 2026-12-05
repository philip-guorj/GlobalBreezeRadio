#!/usr/bin/env python3
"""
BR API 服务 -- 寰宇听风电台数据接口
FastAPI + PostgreSQL + AI 语义搜索/推荐，部署在腾讯云服务器

启动: uvicorn api_server:app --host 0.0.0.0 --port 8100
"""

import asyncio
import json
import logging
import os
import re
import uuid
import hashlib
import string
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from collections import OrderedDict
from urllib.parse import urlparse, urljoin, quote
import threading
import time
import hmac
import functools
import inspect
import os

# ============================================================
# 短链接持久化存储（SQLite 数据库，7 天过期清理）
# ============================================================
import sqlite3

SHORT_URL_DB_PATH = os.path.join(os.path.dirname(__file__), 'short_urls.db')

def _get_short_url_db():
    """获取短链接数据库连接，自动建表"""
    conn = sqlite3.connect(SHORT_URL_DB_PATH, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS short_urls (
            short_code TEXT PRIMARY KEY,
            url TEXT NOT NULL,
            created_at TEXT NOT NULL,
            clicks INTEGER DEFAULT 0
        )
    """)
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_created_at 
        ON short_urls(created_at)
    """)
    conn.commit()
    return conn

def _cleanup_expired_urls(conn):
    """清理过期的短链接记录（默认关闭，SHORT_URL_TTL_DAYS=0 时永不过期）"""
    if SHORT_URL_TTL_DAYS <= 0:
        return
    try:
        cursor = conn.execute(
            f"DELETE FROM short_urls WHERE created_at < datetime('now', '-{SHORT_URL_TTL_DAYS} days')"
        )
        if cursor.rowcount > 0:
            conn.commit()
            logger.info(f"清理了 {cursor.rowcount} 条过期的短链接记录")
    except Exception as e:
        logger.error(f"清理过期短链接失败: {e}")

# 全局数据库连接（模块级别）
_short_url_db = None

def _get_short_db():
    """获取全局数据库连接（单例模式）"""
    global _short_url_db
    if _short_url_db is None:
        _short_url_db = _get_short_url_db()
        _cleanup_expired_urls(_short_url_db)
    return _short_url_db

import httpx
import psycopg2
import psycopg2.extras
from bs4 import BeautifulSoup
from fastapi import FastAPI, HTTPException, Query, Request, Depends, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse, FileResponse
from pydantic import BaseModel

# AI 服务（无 API Key 时优雅降级）
from ai_service import ai_service, _robust_json_loads, _with_hard_timeout, _strip_describe_noise, _clean_subtitle, _is_truncated_ending, _THINK_KEYWORDS

# 语义检索内核（向量召回 + LLM 精排 + 意图兜底）
try:
    import semantic_search
except Exception as _e:  # 依赖缺失时不影响其它接口，接口层再降级
    semantic_search = None
    _semantic_import_error = _e

try:
    import transcribe_service
except Exception as _e:  # 语音依赖缺失同样不影响其它接口
    transcribe_service = None
    _transcribe_import_error = _e

# Geo 语言推荐
from country_lang_map import recommend_language, lookup_country
# 地区名归并 / 坐标反查
import geo_regions

# 推荐引擎（时长加权画像 + 标签/语言召回 + 相似用户协同）
import recommendation as reco
# P1-⑤ 重名归一（读路径）：复用 normalize_name，与既有去重判定口径一致
import dedup_utils

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn
import entitlement

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("api_server")

app = FastAPI(
    title="寰宇听风 BR API",
    description="全球电台数据查询接口",
    version="0.2.0",
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ============================================================
# P1-⑤ 重名归一（只动读路径，不改数据）：跨国重名加国家后缀、同国同名列表只留最优一台
# - 全局「≥2 个不同国家码的归一名」集合做模块级 TTL 缓存：过期才全表扫一次
#   （4.6 万行 name+countrycode ≈ 36ms），查询失败返回空集 = 旧行为，零风险
# - 后缀用 ISO 国家码（紧凑、语言无关、无 i18n 负担）；display_name 仅在后缀生效时新增，
#   不动 name 列/收藏/历史（station_id 引用不受影响），老客户端不解析该字段也完全无感
# ============================================================
_CC_DUP_TTL = 600  # 缓存有效期（秒）：电台数据变更频率天/周级，10 分钟足够
_CC_DUP_CACHE = {"ts": 0.0, "names": None}
_CC_DUP_LOCK = threading.Lock()


def _cross_country_dup_names():
    """全局「跨国重名」归一名集合（≥2 个不同 countrycode）。带 TTL 缓存，失败返回空集。"""
    if _CC_DUP_CACHE["names"] is not None and time.monotonic() - _CC_DUP_CACHE["ts"] < _CC_DUP_TTL:
        return _CC_DUP_CACHE["names"]
    with _CC_DUP_LOCK:
        if _CC_DUP_CACHE["names"] is not None and time.monotonic() - _CC_DUP_CACHE["ts"] < _CC_DUP_TTL:
            return _CC_DUP_CACHE["names"]
        try:
            conn = get_conn()
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT name, countrycode FROM stations "
                        "WHERE is_active = true AND countrycode IS NOT NULL AND countrycode <> ''"
                    )
                    pairs = cur.fetchall()
            finally:
                conn.close()
            by_norm = {}
            for name, cc in pairs:
                n = dedup_utils.normalize_name(name)
                if n:
                    by_norm.setdefault(n, set()).add(str(cc).upper())
            dups = {n for n, ccs in by_norm.items() if len(ccs) >= 2}
        except Exception as e:
            logger.warning(f"[dedup-display] 跨国重名集合获取失败（本次不加后缀）: {e}")
            dups = set()
        _CC_DUP_CACHE["ts"] = time.monotonic()
        _CC_DUP_CACHE["names"] = dups
        return dups


def _annotate_duplicate_display(stations):
    """读路径重名归一（输入须已按列表口径排序，第一台 = 最优）：
    - 同名+同 countrycode：只保留第一台（列表去重）；同名但无 countrycode：原样保留
      （无码加不了后缀，可能是不同源的同名台）
    - 跨国重名（归一名在全局重名集内）：新增 display_name =「原名 (ISO码)」，其余字段不动
    返回新列表，不改输入行。"""
    dup_names = _cross_country_dup_names()
    out = []
    seen = set()
    for row in stations:
        name = row.get("name") or ""
        cc = str(row.get("countrycode") or "").upper()
        n = dedup_utils.normalize_name(name)
        if cc:
            key = (n, cc)
            if key in seen:
                continue  # 同国同名重台：只留最优一台
            seen.add(key)
        if cc and n in dup_names:
            row = dict(row)
            row["display_name"] = f"{name} ({cc})"
        out.append(row)
    return out


# ============================================================
# 兼容「旧版 APK 发出的非法 JSON body」（窄口径兜底）
# ============================================================
# 背景：RadioService 拼收听历史上报 body 时把引号误写成「反斜杠×3 + 引号」，
# 实际发出的 body 形如  {\"station_id\":\"14351\",...}  —— 不是合法 JSON，
# FastAPI 在解析阶段就抛 JSONDecodeError，于是 POST /api/v2/me/history 全部 422
# （2026-07-20 v4.4.32 引入，持续到 2026-09-24 code802，约 2 个月，APP 端历史成片丢失）。
# 客户端已在 code803 修好，但已安装的旧 APK 无法通过热更替换原生代码，
# 因此这里加一层兜底：仅当严格 json 解析失败、且「去掉多余反斜杠后能解析成功」时才采用修复后的 body。
# 判定口径极窄（不合法才动手、修不好就原样放行），不会掩盖正常的 422 校验错误。
def _body_receive(body: bytes):
    """把已缓冲的 body 重新喂给下游 ASGI 应用（more_body=False 即完整 body）"""

    async def _receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return _receive


class LenientJSONMiddleware:
    """修复「引号被多余反斜杠转义」的 JSON body（只为旧客户端兜底）"""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") not in ("POST", "PUT", "PATCH"):
            return await self.app(scope, receive, send)

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
        if "application/json" not in headers.get("content-type", "").lower():
            return await self.app(scope, receive, send)

        body = b""
        while True:
            message = await receive()
            body += message.get("body", b"")
            if not message.get("more_body"):
                break

        fixed = body
        if body:
            try:
                json.loads(body)
            except Exception:
                candidate = body.replace(b'\\"', b'"')
                if candidate != body:
                    try:
                        json.loads(candidate)
                    except Exception:
                        candidate = None
                    if candidate is not None:
                        fixed = candidate
                        logger.warning(
                            "[lenient-json] 已修复旧客户端非法 body: path=%s ua=%s",
                            scope.get("path"), headers.get("user-agent", ""),
                        )
        return await self.app(scope, _body_receive(fixed), send)


app.add_middleware(LenientJSONMiddleware)

# ============================================================
# 边缘缓存：只读参考 API 带 Cache-Control，让 Cloudflare 边缘命中
# （用户→CF 边缘→新加坡源站的往返从每次请求降为 60s 一次，TTFB 大幅下降）
# 个性化列表 /api/v1/stations 登录时有 AI 重排（skip_auth），仅匿名请求可边缘缓存；
# Cloudflare 本身也不缓存带 Authorization 头的请求，双保险。
# ============================================================
_EDGE_CACHABLE_GETS = {
    "/api/v1/states",
    "/api/v1/countries",
    "/api/v1/stations/top",
    "/api/v1/stations/builtin",
    "/api/v1/stations/new",
}


@app.middleware("http")
async def add_edge_cache_headers(request: Request, call_next):
    response = await call_next(request)
    if request.method == "GET" and response.status_code == 200:
        path = request.url.path
        if path in _EDGE_CACHABLE_GETS or (
            path == "/api/v1/stations" and "authorization" not in request.headers
        ):
            response.headers["Cache-Control"] = "public, max-age=60"
    return response


# ============================================================
# 启动时自动执行数据库迁移
# ============================================================
@app.on_event("startup")
def _run_startup_migrations():
    """服务启动时自动执行增量迁移（幂等，可重复执行）"""
    try:
        conn = get_conn()
        with conn.cursor() as cur:
            # 为 user_history 添加 session_id 列（同一播放会话只保留一条记录）
            cur.execute("ALTER TABLE user_history ADD COLUMN IF NOT EXISTS session_id VARCHAR(32)")
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_user_history_session_id
                ON user_history(user_id, station_id, session_id)
                WHERE session_id IS NOT NULL AND session_id != ''
            """)
            # 为 user_history 添加 device_id 列
            cur.execute("ALTER TABLE user_history ADD COLUMN IF NOT EXISTS device_id VARCHAR(64)")
            # 为 user_history 添加 nickname 列
            cur.execute("ALTER TABLE user_history ADD COLUMN IF NOT EXISTS nickname VARCHAR(64)")
            # 收听记录客户端版本号（如「6.7.18/1052」，老客户端不传则存空串）
            cur.execute("ALTER TABLE user_history ADD COLUMN IF NOT EXISTS client_version VARCHAR(24) DEFAULT ''")
            cur.execute("ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS client_version VARCHAR(24) DEFAULT ''")
            # 为 listening_anon_log 添加 session_id 列
            cur.execute("ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS session_id VARCHAR(32)")
            # VIP 微信凭证：登录账号快照（提交时按 uid 查 users，匿名提交为 NULL；
            # 供后台对账/开通时识别"这笔付款对应哪个账号"，用户事后改邮箱也不失效）
            cur.execute("ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS owner_name VARCHAR(64)")
            cur.execute("ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS owner_email VARCHAR(254)")
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_anon_log_session_id
                ON listening_anon_log(ip_address, station_id, session_id)
                WHERE session_id IS NOT NULL AND session_id != ''
            """)
            # 用户行为追踪表
            cur.execute(open(Path(__file__).parent / "migrate_user_usage.sql").read())
            # 电台库购买（C 端一次性买断，个人收款码 + 凭证放权）：
            # 独立于 VIP 权益的两张表 —— 买电台库 ≠ 开会员。凭证表存提交记录，
            # 放权表命中 (user_id/device_id) 即视为已购全库。
            cur.execute("""
                CREATE TABLE IF NOT EXISTS library_purchase_proofs (
                    id BIGSERIAL PRIMARY KEY,
                    user_id BIGINT,
                    device_id VARCHAR(128),
                    platform VARCHAR(16),
                    transfer_no VARCHAR(128) UNIQUE,
                    amount NUMERIC(10,2),
                    payee VARCHAR(128),
                    raw_json TEXT,
                    screenshot_path TEXT,
                    status VARCHAR(16) DEFAULT 'pending',
                    review_note TEXT,
                    contact_email VARCHAR(254),
                    owner_name VARCHAR(64),
                    owner_email VARCHAR(254),
                    purchase_type VARCHAR(16) DEFAULT 'library',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS library_purchases (
                    id BIGSERIAL PRIMARY KEY,
                    user_id BIGINT,
                    device_id VARCHAR(128),
                    transfer_no VARCHAR(128),
                    purchase_type VARCHAR(16) DEFAULT 'library',
                    granted_by VARCHAR(32) DEFAULT 'auto',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    UNIQUE (user_id, device_id, purchase_type)
                )
            """)
        conn.commit()
        conn.close()
        logger.info("[startup] 用户行为追踪表迁移完成")
    except Exception as e:
        logger.warning(f"[startup] 迁移跳过（可能尚未建表）: {e}")

    # 启动内存监控
    _start_memory_monitor()

    # 延迟预热热点接口缓存
    _start_cache_warmup()


@app.on_event("startup")
def _run_startup_migrations_station_register():
    """新台登记审核 schema 兜底（幂等）：station_submissions 播出时间列 + admin_settings 登记开关表。

    管理后台只有一个实例、共用同一个库；开关行缺失时 /api/v1/stations/register 默认放行。
    """
    try:
        conn = get_conn()
        with conn.cursor() as cur:
            # 组1/组2：登记表与播出时间列（缺表属主权限时仅告警，不阻塞开关表）
            try:
                cur.execute(open(Path(__file__).parent / "migrate_station_submissions.sql").read())
                conn.commit()
            except Exception as e:
                conn.rollback()
                logger.warning(f"[startup] 登记表迁移跳过: {e}")
            try:
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT ''")
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_start TIME")
                cur.execute("ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_end TIME")
                conn.commit()
            except Exception as e:
                conn.rollback()
                logger.warning(f"[startup] 登记表播出时间列兜底跳过: {e}")
            # 组3：admin_settings 登记开关表（必须建成；API 侧登记拦截依赖它）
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
                logger.info("[startup] 新台登记审核 schema 迁移完成")
            except Exception as e:
                conn.rollback()
                logger.warning(f"[startup] admin_settings 创建失败（登记开关不可用）: {e}")
        conn.close()
    except Exception as e:
        logger.warning(f"[startup] 新台登记审核 schema 迁移跳过（DB 未就绪）: {e}")


@app.on_event("startup")
async def _start_proxy_warmup():
    """启动后延迟预热音频代理连接池（必须在主事件循环内执行，连接才能被请求复用）"""
    asyncio.create_task(_warm_proxy_connections())


# -----------------------------------------------------------
# 关闭时自动清理资源
# -----------------------------------------------------------
@app.on_event("shutdown")
def _cleanup_resources():
    """关闭所有全局资源，防止内存泄漏"""
    global _short_url_db, _AZURACAST_CACHE
    # 清理短链接数据库连接
    if _short_url_db is not None:
        try:
            _short_url_db.close()
        except Exception:
            pass
        _short_url_db = None
    # 清理 AzuraCast 缓存
    _AZURACAST_CACHE.clear()
    logger.info("[shutdown] 全局资源清理完成")


@app.on_event("shutdown")
async def _shutdown_proxy():
    """关闭时释放音频代理连接池"""
    await _close_proxy_client()
    await _close_icon_client()


# -----------------------------------------------------------
# 内存监控：超过阈值时主动退出（让 systemd 自动重启）
# -----------------------------------------------------------
MEMORY_MB_LIMIT = 900  # RSS 超过此值(MB)时主动退出（服务器 1.9G，留 1G 给其他服务）

def _start_memory_monitor():
    """启动后台线程定期检查 RSS 内存，超限时 exit(0)"""
    def _check():
        MEM_FMT = "/proc/self/status"
        while True:
            try:
                with open(MEM_FMT) as f:
                    for line in f:
                        if line.startswith("VmRSS:"):
                            rss_kb = int(line.split()[1])
                            rss_mb = rss_kb // 1024
                            if rss_mb > MEMORY_MB_LIMIT:
                                logger.warning(
                                    f"[memmon] RSS {rss_mb}MB > {MEMORY_MB_LIMIT}MB，主动退出让 systemd 重启"
                                )
                                # 优雅退出，让 systemd Restart=always 拉起新进程
                                os._exit(0)
                            break
            except Exception:
                pass
            time.sleep(60)  # 每分钟检查一次

    t = threading.Thread(target=_check, daemon=True)
    t.start()
    logger.info(f"[memmon] 已启动，阈值 {MEMORY_MB_LIMIT}MB")


# ============================================================
# 短链接服务
# ============================================================

BASE62 = string.ascii_lowercase + string.ascii_uppercase + string.digits
SHORT_URL_PREFIX = 'https://s.breezeradio.com.cn/'
# 短链保留天数：0 = 永不过期。
# 曾经是 7 天自动 DELETE，等于「分享到微信的链接一周后必然失效」，与分享功能的承诺矛盾；
# 单条记录只有几百字节，留着不心疼。需要清理时手动调 _cleanup_expired_urls() 或设环境变量。
SHORT_URL_TTL_DAYS = int(os.getenv('BR_SHORT_URL_TTL_DAYS', '0') or 0)


def _short_prefix_from_request(request):
    """按请求 Host 决定短链前缀（沙箱用自己的域名，生产用 s. 子域名）"""
    host = ''
    try:
        host = (request.headers.get('host') or '').split(':')[0].strip().lower()
    except Exception:
        host = ''
    if host.startswith('dev.'):
        return f'https://{host}/s/'
    return SHORT_URL_PREFIX

def _to_base62(num):
    """将数字编码为 Base62 字符串"""
    if num == 0:
        return BASE62[0]
    result = []
    while num > 0:
        result.append(BASE62[num % 62])
        num //= 62
    return ''.join(reversed(result))

def _get_or_create_short_code(url):
    """获取或创建短链接码（使用 SQLite 存储）"""
    db = _get_short_db()
    
    # 检查是否已存在
    cursor = db.execute("SELECT short_code FROM short_urls WHERE url = ?", (url,))
    row = cursor.fetchone()
    if row:
        return row[0]
    
    # 生成新短码
    hash_obj = hashlib.sha256(url.encode('utf-8'))
    hash_int = int(hash_obj.hexdigest()[:8], 16)
    short_code = _to_base62(hash_int)
    
    # 处理碰撞
    attempts = 0
    while True:
        cursor = db.execute("SELECT 1 FROM short_urls WHERE short_code = ?", (short_code,))
        if not cursor.fetchone():
            break
        short_code = _to_base62(int(datetime.now().timestamp() * 1000) % (len(BASE62) ** 8))
        attempts += 1
        if attempts > 100:
            raise RuntimeError("Too many collisions in short URL generation")
    
    # 插入新记录
    now = datetime.now().isoformat()
    db.execute(
        "INSERT INTO short_urls (short_code, url, created_at, clicks) VALUES (?, ?, ?, 0)",
        (short_code, url, now)
    )
    db.commit()
    
    return short_code

class ShortUrlRequest(BaseModel):
    url: str

@app.post("/api/shorten")
def shorten_url(req: ShortUrlRequest, request: Request):
    """创建短链接

    短链前缀按请求 Host 决定（2026-10-18 事故：这里写死生产域名，
    沙箱分享出来的链接指向生产库，而记录只存在于沙箱库 → 必然是死链）：
      - dev.*（沙箱）→ https://dev.breezeradio.com.cn/s/   （沙箱 nginx 已把 /s/ 代理到 8101）
      - 其它（生产 / App WebView）→ https://s.breezeradio.com.cn/
    """
    if not req.url:
        raise HTTPException(status_code=400, detail='Missing url parameter')

    short_code = _get_or_create_short_code(req.url)
    short_url = _short_prefix_from_request(request) + short_code

    return JSONResponse({
        'short_url': short_url,
        'short_code': short_code,
        'original_url': req.url
    })

@app.get("/api/resolve/{short_code}")
def resolve_short_code(short_code: str):
    """解析短代码，返回电台信息 JSON（供 SPA 前端使用）"""
    from urllib.parse import urlparse, parse_qs
    db = _get_short_db()
    cursor = db.execute("SELECT url FROM short_urls WHERE short_code = ?", (short_code,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail='Short URL not found')
    
    stored_url = row[0]
    parsed = urlparse(stored_url)
    path_parts = parsed.path.rstrip('/').split('/')
    station_uuid = path_parts[-1] if len(path_parts) >= 2 and path_parts[-2] == 'live' else ''
    params = parse_qs(parsed.query)
    
    result = {
        "station_uuid": station_uuid,
        "name": (params.get('name') or [""])[0],
        "url": (params.get('url') or [""])[0],
        "favicon": (params.get('favicon') or [""])[0],
        "lang": (params.get('lang') or ['zh'])[0],
    }
    
    # 尝试从数据库获取更完整信息
    if station_uuid:
        try:
            from db_config import get_conn
            import psycopg2.extras
            conn = get_conn()
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_uuid,))
                station = cur.fetchone()
            conn.close()
            if station:
                result["name"] = station.get("name") or result["name"]
                result["url"] = station.get("url_resolved") or station.get("url") or result["url"]
                result["favicon"] = station.get("favicon") or result["favicon"]
                result["country"] = station.get("country", "")
                result["bitrate"] = station.get("bitrate", 0)
                result["codec"] = station.get("codec", "")
        except Exception:
            pass
    
    return JSONResponse(result)

@app.get("/s/{short_code}")
def redirect_short_url(short_code: str, request: Request):
    """短链接直接渲染迷你播放器（不重定向，兼容 X/Twitter 内嵌浏览器）"""
    from urllib.parse import urlparse, parse_qs
    from fastapi.responses import HTMLResponse
    
    db = _get_short_db()
    cursor = db.execute(
        "SELECT url, clicks FROM short_urls WHERE short_code = ?",
        (short_code,)
    )
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail='Short URL not found')
    
    stored_url, clicks = row
    # 更新点击数
    db.execute(
        "UPDATE short_urls SET clicks = clicks + 1 WHERE short_code = ?",
        (short_code,)
    )
    db.commit()
    
    # 从存储的 /live/{uuid}?name=...&url=... URL 中解析参数
    parsed = urlparse(stored_url)
    path_parts = parsed.path.rstrip('/').split('/')
    station_uuid = path_parts[-1] if len(path_parts) >= 2 and path_parts[-2] == 'live' else ''
    params = parse_qs(parsed.query)
    
    name = (params.get('name') or [None])[0]
    station_url = (params.get('url') or [None])[0]
    favicon = (params.get('favicon') or [None])[0]
    lang = (params.get('lang') or ['zh'])[0]
    if lang not in ('zh', 'en'):
        lang = 'zh'
    texts = LIVE_PLAYER_TEXTS[lang]
    
    # 查找电台（同 live_player 逻辑）
    station = None
    if station_uuid:
        try:
            conn = get_conn()
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                # ::text 比较：历史链接里可能塞的是数字 id（老客户端 / 沙箱分享），
                # 直接拿字符串比 uuid 列会抛 invalid input syntax for type uuid
                cur.execute("SELECT * FROM stations WHERE station_uuid::text = %s", (station_uuid,))
                station = cur.fetchone()
                if not station and str(station_uuid).isdigit():
                    cur.execute("SELECT * FROM stations WHERE id = %s", (int(station_uuid),))
                    station = cur.fetchone()
            conn.close()
        except Exception:
            pass
    
    if not station and name and station_url:
        station = {
            "name": name,
            "url": station_url,
            "url_resolved": station_url,
            "favicon": favicon or "",
            "country": "",
            "bitrate": 0,
            "codec": "",
        }
    
    if not station:
        # 降级：meta refresh 重定向（极少数无法解析的情况）
        redirect_html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{texts['title']}</title>
<meta http-equiv="refresh" content="0;url={stored_url}">
<script>window.location.href = '{stored_url}';</script>
</head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f0f2f5;">
<div style="text-align:center;padding:20px;">
<h2>Opening Breeze Radio...</h2>
<p>If nothing happens, <a href="{stored_url}" style="color:#007aff;">click here</a>.</p>
</div>
</body>
</html>"""
        return HTMLResponse(content=redirect_html)
    
    # 直接渲染迷你播放器
    safe = {
        "name": (station.get("name") or "Unknown").replace("\\", "\\\\").replace("'", "\\'"),
        "url_resolved": (station.get("url_resolved") or station.get("url") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "url": (station.get("url") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "favicon": (station.get("favicon") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "country": (station.get("country") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "bitrate": station.get("bitrate") or 0,
        "codec": (station.get("codec") or "").replace("\\", "\\\\").replace("'", "\\'"),
    }
    
    # og:url 指向短链接自身（子域名），避免 X 缓存 /live/ 地址作为目标
    canonical_url = f"https://s.breezeradio.com.cn/{short_code}"
    favicon_url = safe["favicon"] or "https://breezeradio.com.cn/app-icon.png"
    
    html = LIVE_PLAYER_HTML.format(
        name=safe["name"],
        favicon=favicon_url,
        canonical_url=canonical_url,
        bitrate=safe["bitrate"],
        codec=safe["codec"],
        station_json=json.dumps(safe, ensure_ascii=False),
        lang=lang,
        ai_description="",
        text_title=texts['title'],
        text_no_url=texts['no_url'],
        text_playback_failed_prefix=texts['playback_failed_prefix'],
        text_hls_load_failed=texts['hls_load_failed'],
        text_hls_not_supported=texts['hls_not_supported'],
        text_hls_error=texts['hls_error'],
        text_more_stations=texts['more_stations'],
        text_powered_by=texts['powered_by'],
    )
    return HTMLResponse(
        content=html,
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
            "X-Robots-Tag": "noindex, noarchive",
        }
    )


# ============================================================
# 根路由 & 健康检查
# ============================================================

@app.get("/")
def root():
    return {
        "service": "寰宇听风 BR API",
        "version": "0.2.0",
        "status": "running",
        "ai_available": ai_service.available(),
        "ai_providers": ai_service.provider_names() if ai_service.available() else [],
    }


@app.get("/health")
def health():
    try:
        conn = get_conn()
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM stations")
            total = cur.fetchone()[0]
        conn.close()
        return {
            "status": "ok",
            "db_connected": True,
            "station_count": total,
            "ai_available": ai_service.available(),
            "ai_providers": ai_service.provider_names() if ai_service.available() else [],
        }
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"status": "error", "db_connected": False, "detail": str(e)},
        )


# ============================================================
# API v1 -- 播放上报
# ============================================================

class CheckIn(BaseModel):
    station_id: str
    delay_ms: int = 0
    success: bool = True


@app.post("/api/v1/checkin")
def checkin(data: CheckIn, request: Request):
    """用户播放延迟上报 → 写入 user_delay_reports 表，聚合中位数后更新 stations"""
    conn = get_conn()
    try:
        ip = _extract_client_ip(request)
        with conn.cursor() as cur:
            # 1. 写入用户延迟上报表（原始数据永不覆盖）
            cur.execute(
                "INSERT INTO user_delay_reports (station_uuid, delay_ms, success, source, client_ip, reported_at) "
                "VALUES (%s, %s, %s, 'playback', %s, NOW())",
                (data.station_id, data.delay_ms, data.success, ip),
            )

            # 2. 聚合最近 7 天所有用户上报：中位数延迟 + 多数表决在线状态
            cur.execute("""
                WITH stats AS (
                    SELECT
                        percentile_disc(0.5) WITHIN GROUP (ORDER BY delay_ms) AS median_delay,
                        COUNT(*) FILTER (WHERE success = true) AS ok_count,
                        COUNT(*) FILTER (WHERE success = false) AS fail_count
                    FROM user_delay_reports
                    WHERE station_uuid = %s
                      AND reported_at > NOW() - INTERVAL '7 days'
                      AND delay_ms > 0
                )
                SELECT median_delay, ok_count, fail_count FROM stats
            """, (data.station_id,))
            row = cur.fetchone()

            # 有聚合数据才覆盖，否则保留本次上报值
            agg_delay = data.delay_ms
            agg_ok = data.success
            if row and row[0] is not None:
                agg_delay = row[0]  # 中位数
                agg_ok = (row[1] or 0) > (row[2] or 0)  # 多数表决通过才标记在线

            # 3. 更新 stations 表（用聚合后的值）
            cur.execute(
                "UPDATE stations SET lastcheckok = %s, delay_ms = %s, lastchecktime = NOW(), updated_at = NOW() WHERE station_uuid = %s",
                (agg_ok, agg_delay, data.station_id),
            )
            if cur.rowcount == 0:
                return {"status": "not_found", "id": data.station_id}
        conn.commit()
        return {"status": "ok", "id": data.station_id, "delay_ms": agg_delay, "source": "aggregated"}
    finally:
        conn.close()


class AudioRumExit(BaseModel):
    host: str
    exit: int          # 0=直连 1=主代理 2=CF Worker 3=明文（对齐 proxy-config.js 出口链）
    ttfb_ms: int
    samples: int = 1


class AudioRumBatch(BaseModel):
    station_id: int | None = None   # 上报时正在播放的电台（best-effort，可空）
    exits: list[AudioRumExit] = []


@app.post("/api/v1/rum/audio")
def rum_audio(req: AudioRumBatch, request: Request):
    """补环·上报端：Web/App 客户端把「各源站 host × 出口 的 TTFB」写入 audio_rum。

    供 check_builtin_stations.recompute_fastest_exit 聚合成 stations.fastest_exit。
    fire-and-forget 遥测：限长、防御式、异常静默，不影响播放。
    """
    clean = []
    ip = _extract_client_ip(request)
    for e in (req.exits or [])[:60]:
        try:
            if not e.host or not (0 <= int(e.exit) <= 3) or int(e.ttfb_ms) < 0:
                continue
            clean.append((
                e.host[:255], int(e.exit), int(e.ttfb_ms),
                max(1, min(int(e.samples or 1), 10000)),
                req.station_id, ip,
            ))
        except Exception:
            continue
    if not clean:
        return {"status": "empty"}
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.executemany(
                "INSERT INTO audio_rum (host, exit, ttfb_ms, samples, station_id, client_ip, reported_at) "
                "VALUES (%s,%s,%s,%s,%s,%s,NOW())",
                clean,
            )
        conn.commit()
        return {"status": "ok", "inserted": len(clean)}
    except Exception as ex:
        try:
            conn.rollback()
        except Exception:
            pass
        logger.warning("[rum/audio] 写入失败: %s", ex)
        return {"status": "error", "reason": str(ex)[:120]}
    finally:
        conn.close()


# -----------------------------------------------------------
# AzuraCast 检测缓存
# key: "host:port" → {"web_url": "https://..."}
# 使用 OrderedDict + 固定容量，防止内存泄漏
# -----------------------------------------------------------
_AZURACAST_CACHE: OrderedDict = OrderedDict()
_STREAM_NOW_CACHE: OrderedDict = OrderedDict()
_STREAM_NOW_TTL = 20.0  # 有可信结果时的缓存时长（降低慢流反复探测）
_STREAM_NOW_SEM = asyncio.Semaphore(8)  # 并发探测外部流上限：慢流/死流不再无限堆积
_STREAM_NOW_PROBE_TIMEOUT = 7.0  # 单次完整探测（ICY+AzuraCast+Adapter）总超时
_MAX_CACHE_SIZE = 200


# -----------------------------------------------------------
# 通用 TTL 缓存（进程内，线程安全，LRU 淘汰）
# 用于热门只读接口：把重复的 DB 聚合/列表查询换成缓存命中，
# 显著降低响应延迟与 DB 压力（对 2 核小服务器最友好）
# -----------------------------------------------------------
class _TTLCache:
    def __init__(self, max_size=300):
        self._data = OrderedDict()
        self._expires = {}
        self._max_size = max_size
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            exp = self._expires.get(key)
            if exp is None:
                return None
            if time.time() > exp:
                self._data.pop(key, None)
                self._expires.pop(key, None)
                return None
            self._data.move_to_end(key)
            return self._data[key]

    def set(self, key, value, ttl):
        with self._lock:
            if key in self._data:
                del self._data[key]
            while len(self._data) >= self._max_size:
                oldest = next(iter(self._data))
                del self._data[oldest]
                self._expires.pop(oldest, None)
            self._data[key] = value
            self._expires[key] = time.time() + ttl


API_CACHE = _TTLCache(max_size=300)


def _api_ttl_cache(ttl: int, skip_auth: bool = False):
    """TTL 结果缓存装饰器：key = 函数名 + 全部标量参数。

    skip_auth=True 时：若请求携带 Authorization 头则跳过缓存，
    直接走原始逻辑（用户个性化响应，如偏好排序）。
    Request 对象不参与 key 构造。
    """
    def decorator(func):
        sig = inspect.signature(func)  # 用于 key 规范化（跳过默认值参数）

        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            req = None
            parts = []
            for a in args:
                if isinstance(a, Request):
                    req = a
                elif isinstance(a, (str, int, float, bool)) or a is None:
                    parts.append(repr(a))
            for k in sorted(kwargs):
                v = kwargs[k]
                if isinstance(v, Request):
                    req = v
                elif isinstance(v, (str, int, float, bool)) or v is None:
                    # 跳过等于默认值的参数：保证"HTTP 请求（全参数）"与
                    # "内部直接调用（只传显式参数）"生成相同的缓存 key
                    p = sig.parameters.get(k)
                    if p is not None and p.default is not inspect.Parameter.empty and v == p.default:
                        continue
                    parts.append(f"{k}={v!r}")

            if skip_auth and req and req.headers.get("authorization"):
                return func(*args, **kwargs)

            # 未登录直购会员（设备级权益）会带 device_id 查询参数：
            # 这类请求必须绕过共享缓存，否则会拿到游客结果（且 device_id 会污染缓存 key）
            if kwargs.get("device_id"):
                return func(*args, **kwargs)

            key = f"{func.__name__}:{'|'.join(parts)}"
            cached = API_CACHE.get(key)
            if cached is not None:
                return cached
            result = func(*args, **kwargs)
            if result is not None:
                API_CACHE.set(key, result, ttl)
            return result
        return wrapper
    return decorator


def _start_cache_warmup():
    """启动后延迟预热热点接口，让首批用户访问即命中缓存（利用空闲 CPU）"""
    def _run():
        time.sleep(30)
        warmed = 0
        # 注意：必须显式传入全部参数——FastAPI 端点函数参数默认值是 Query 对象，
        # 直接调用若不传参，Query 对象会被当成真实值（如 country.lower() 会报错）
        try:
            top_stations(country=None, limit=50)
            warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] top_stations: {e}")
        try:
            stats()
            warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] stats: {e}")
        try:
            new_stations(limit=12, offset=0)
            warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] new_stations: {e}")
        try:
            explore_stations(country=None, state=None, category=None, language=None,
                             continent=None, keyword=None, sort="hot", limit=30, offset=0)
            warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] explore: {e}")
        try:
            list_countries()
            warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] countries: {e}")
        # 2026-11-12：相似电台首请求预热（冷查询 0.4–1.8s；预热后首屏即命中 600s TTL 缓存）
        try:
            _suconn = get_conn()
            try:
                with _suconn.cursor() as _cur:
                    _cur.execute(
                        "SELECT station_uuid::text FROM stations "
                        "WHERE is_active = true ORDER BY heat DESC NULLS LAST LIMIT 12"
                    )
                    _hot_uuids = [r[0] for r in _cur.fetchall()]
            finally:
                _suconn.close()
            for _u in _hot_uuids:
                try:
                    similar_stations(station_uuid=_u)
                except Exception:
                    pass
            if _hot_uuids:
                warmed += 1
        except Exception as e:
            logger.warning(f"[warmup] similar: {e}")
        if warmed:
            logger.info(f"[warmup] 热点接口预热完成（{warmed} 项）")
    threading.Thread(target=_run, daemon=True).start()


def _get_azuracast_cache(key: str) -> dict | None:
    """获取缓存项（不调整顺序）"""
    return _AZURACAST_CACHE.get(key)


def _set_azuracast_cache(key: str, value: dict) -> None:
    """写入缓存项，超出上限时丢弃最早项"""
    # 如果 key 已存在，先删除再添加（保持最新）
    if key in _AZURACAST_CACHE:
        del _AZURACAST_CACHE[key]
    # 超出容量则淘汰最旧项
    while len(_AZURACAST_CACHE) >= _MAX_CACHE_SIZE:
        _AZURACAST_CACHE.popitem(last=False)
    _AZURACAST_CACHE[key] = value


async def _try_azura_cast(url: str) -> dict | None:
    """尝试通过 AzuraCast 原生 API 获取"正在播放"数据

    策略：
    1. 从流 URL 解析 host:port
    2. 尝试 GET /status-json.xsl，检测 icestats.location == "AzuraCast"
    3. 从 icestats.host 推断 Web API 地址，缓存
    4. 用 /api/nowplaying 获取所有电台实时数据，按 listen_url 匹配
    """
    from urllib.parse import urlparse as _urlparse

    parsed = _urlparse(url)
    hostname = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    cache_key = f"{hostname}:{port}"

    # 1) 查缓存
    cached = _get_azuracast_cache(cache_key)
    web_url: str | None = cached.get("web_url") if cached else None

    if not web_url:
        # 2) 检测 AzuraCast
        status_url = f"{parsed.scheme}://{hostname}:{port}/status-json.xsl"
        try:
            timeout = httpx.Timeout(4.0, connect=2.5)
            async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
                resp = await client.get(
                    status_url,
                    headers={"User-Agent": "BreezeRadio/4.4.32"},
                )
                if resp.status_code != 200:
                    return None
                data = resp.json()
                icestats = data.get("icestats") or {}

                # 检测 AzuraCast: icestats.location 含 "azuracast"（兼容 "AzuraCast (x)" 等变体）
                location = (icestats.get("location") or "").strip().lower()
                if "azuracast" in location:
                    pass
                else:
                    # 兜底：server_software 字段也可能标注 AzuraCast
                    server = (icestats.get("server_software") or "").lower()
                    if "azuracast" not in server:
                        return None

                # 推断 Web API URL
                # icestats.host 是域名（无端口），用于构建 Web API 地址
                api_host = icestats.get("host", "").strip() or hostname
                web_url = f"{parsed.scheme}://{api_host}"
                _set_azuracast_cache(cache_key, {"web_url": web_url})
        except Exception:
            return None

    if not web_url:
        return None

    # 3) 取 all-stations nowplaying 数据
    try:
        timeout = httpx.Timeout(4.0, connect=2.5)
        async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
            resp = await client.get(
                f"{web_url}/api/nowplaying",
                headers={"User-Agent": "BreezeRadio/4.4.32"},
            )
            if resp.status_code != 200:
                return None
            stations_list = resp.json()

            # 4) 按 listen_url 匹配（更可靠，mount 可能缺失）
            for st in stations_list:
                listen_url = (st.get("station") or {}).get("listen_url", "") or ""
                if listen_url.rstrip("/") == url.rstrip("/"):
                    np_data = st.get("now_playing") or {}
                    song = np_data.get("song") or {}
                    title = song.get("title", "") or ""
                    artist = song.get("artist", "") or ""
                    if title:
                        if artist:
                            return {
                                "title": f"{artist} - {title}",
                                "artist": artist,
                                "song": title,
                                "source": "azuracast",
                            }
                        return {"title": title, "source": "azuracast"}
    except Exception:
        return None

    return None


def _cache_stream_now(key: str, value: dict) -> dict:
    """写入 stream-now 结果缓存（带时间戳），超出上限淘汰最旧项"""
    now = time.time()
    while len(_STREAM_NOW_CACHE) >= _MAX_CACHE_SIZE:
        _STREAM_NOW_CACHE.popitem(last=False)
    _STREAM_NOW_CACHE[key] = (now, value)
    return value


def _stream_now_ttl(result: dict) -> float:
    """缓存分层：
    - 有可信标题 → 长缓存（20s），避免慢流反复探测
    - busy/timeout → 短缓存（3s），尽快恢复探测
    - 无数据/脏数据 → 中缓存（5s），兼顾快速重试与限流
    """
    if result.get("title"):
        return _STREAM_NOW_TTL
    src = result.get("source", "")
    if src in ("busy", "timeout"):
        return 3.0
    return 5.0


@app.get("/api/v1/stream-now")
async def get_stream_now(
    url: str = Query(..., description="Stream URL to fetch ICY metadata from"),
    station: str = Query("", description="Station name for adapter fallback (e.g. BBC World Service)")
):
    """从电台流地址获取 "正在播放" 信息

    策略：
    0. 结果缓存 10 秒（同一电台命中缓存直接返回，不再探测外部流服务器）
    1. ICY 元数据（Shoutcast/Icecast）
    2. AzuraCast 原生 API
    3. Station Adapter（已知大台如 BBC）
    """
    # Layer 0: 结果缓存（成功/失败结果都缓存，避免慢探测反复挤占并发）
    cache_key = f"{url}|{station}"
    cached = _STREAM_NOW_CACHE.get(cache_key)
    if cached and time.time() - cached[0] < _stream_now_ttl(cached[1]):
        return cached[1]

    # 有界并发：探测槽位已满时直接返回空结果并缓存（绝不排队堆积，避免慢流拖住整个 worker）
    try:
        await asyncio.wait_for(_STREAM_NOW_SEM.acquire(), timeout=0.8)
    except asyncio.TimeoutError:
        return _cache_stream_now(cache_key, {"title": None, "source": "busy"})

    try:
        # 单次探测总超时：各层（ICY/AzuraCast/Adapter）即便全部失败也不会无限拖住事件循环
        result = await asyncio.wait_for(
            _probe_stream_now(url, station), timeout=_STREAM_NOW_PROBE_TIMEOUT
        )
    except asyncio.TimeoutError:
        result = {"title": None, "source": "timeout"}
    finally:
        _STREAM_NOW_SEM.release()

    return _cache_stream_now(cache_key, result)


async def _probe_stream_now(url: str, station: str) -> dict:
    """stream-now 的完整探测流程（仅被 _STREAM_NOW_SEM + 总超时保护）"""
    # Layer 1: ICY 元数据
    icy_result = await _try_icy_metadata(url)
    if icy_result and icy_result.get("title"):
        return icy_result

    # Layer 1.5: AzuraCast 原生 API
    azura_result = await _try_azura_cast(url)
    if azura_result and azura_result.get("title"):
        return azura_result

    # Layer 2: Station Adapter
    if station:
        try:
            from server.epg_adapters import get_now_playing
            adapter_result = await get_now_playing(url, station)
            if adapter_result and adapter_result.get("title"):
                return adapter_result
        except Exception as e:
            logger.warning(f"[stream-now] adapter error: {e}")

    # 都没有 → 返回 ICY 结果（至少包含 source 提示），同样缓存
    return icy_result or {"title": None, "source": "none"}


async def _try_icy_metadata(url: str) -> dict:
    """尝试从 ICY 流获取元数据"""
    import re as re_meta

    try:
        headers = {"Icy-MetaData": "1", "User-Agent": "BreezeRadio/4.5.6"}
        timeout = httpx.Timeout(4.0, connect=2.5, read=3.5)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            # 先 HEAD 检测（快速，不消耗数据）
            head_resp = await client.head(url, headers=headers)
            icy_interval_str = head_resp.headers.get("icy-metaint") or head_resp.headers.get("Icy-MetaInt") or ""
            ct = head_resp.headers.get("content-type", "")

            # 部分 ICY 服务器不响应 HEAD → 改用 GET+Range 重试
            # 注意：必须用 stream 只取响应头即退出，避免服务器忽略 Range 持续推送音频流导致卡死
            if not icy_interval_str or not icy_interval_str.isdigit() or int(icy_interval_str) <= 0:
                try:
                    range_headers = {"Range": "bytes=0-65536"}
                    range_headers.update(headers)
                    async with client.stream("GET", url, headers=range_headers) as get_resp:
                        icy_interval_str = get_resp.headers.get("icy-metaint") or get_resp.headers.get("Icy-MetaInt") or ""
                        ct = get_resp.headers.get("content-type", "")
                except Exception:
                    pass

            # 非 ICY 流
            if not icy_interval_str or not icy_interval_str.isdigit() or int(icy_interval_str) <= 0:
                return {"title": None, "source": "not_icy", "content_type": ct}

            # ICY 流 → 短连接抓取第一个元数据块
            # 注意：read 超时是"空闲超时"，慢速持续到达的数据流不会触发，
            # 必须加总时长上限（deadline），防止慢流服务器无限占用请求
            interval = int(icy_interval_str)
            raw = b""
            need = interval + 4096
            deadline = time.monotonic() + 3.0
            try:
                async with client.stream("GET", url, headers=headers) as stream_resp:
                    async for chunk in stream_resp.aiter_bytes():
                        raw += chunk
                        if len(raw) >= need or time.monotonic() > deadline:
                            break
            except Exception:
                return {"title": None, "source": "read_error", "content_type": ct}
            if time.monotonic() > deadline:
                return {"title": None, "source": "slow_stream", "content_type": ct}

            if len(raw) <= interval:
                return {"title": None, "source": "no_metadata"}

            meta_len_byte = raw[interval:interval + 1]
            if not meta_len_byte or meta_len_byte[0] == 0:
                return {"title": None, "source": "empty_metadata"}

            meta_len = meta_len_byte[0] * 16
            meta_start = interval + 1
            meta_end = meta_start + meta_len
            if len(raw) < meta_end:
                return {"title": None, "source": "truncated"}

            meta_raw = raw[meta_start:meta_end]
            # 按 ICY 规范 'StreamTitle=值;StreamUrl=值;' 提取，兼容值内单引号（如法语 L'été）
            match = re_meta.search(rb"StreamTitle=([^;\x00]*)", meta_raw)
            if match:
                from server.stream_title_cleaner import parse_stream_title, smart_decode
                title_bytes = match.group(1).strip().strip(b"'\"")
                raw_title = smart_decode(title_bytes).strip()
                if raw_title:
                    parsed = parse_stream_title(raw_title)
                    if parsed:
                        return {
                            "title": parsed["title"],
                            "artist": parsed["artist"],
                            "song": parsed["song"],
                            "source": "icy",
                            "confidence": parsed["confidence"],
                            "source_note": parsed["source_note"],
                        }
                    # 判定为脏数据 → 不展示、不写入
                    return {"title": None, "source": "icy_dirty"}
            return {"title": None, "source": "no_streamtitle"}
    except httpx.TimeoutException:
        return {"title": None, "error": "timeout", "source": None}
    except Exception as e:
        return {"title": None, "error": str(e), "source": None}


# ============================================================
# API v2 -- 用户系统
# ============================================================

def get_user_id(request):
    token = request.headers.get("Authorization", "").replace("Bearer ", "")
    if not token:
        raise HTTPException(401, "请先登录")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # br_active_tokens = users.token（单设备兼容）∪ user_tokens（多设备）
            # 见 server/migrate_user_tokens.sql：多设备登录不再互相踢下线。
            try:
                cur.execute("SAVEPOINT sp_u")
                cur.execute("SELECT user_id FROM br_active_tokens WHERE token=%s", (token,))
                row = cur.fetchone()
            except Exception:
                # 迁移未执行时回退到单 token 查询，避免整站鉴权 500
                cur.execute("ROLLBACK TO SAVEPOINT sp_u")
                cur.execute(
                    "SELECT id FROM users WHERE token=%s AND token_exp > NOW()", (token,)
                )
                row = cur.fetchone()
            if not row:
                raise HTTPException(401, "登录已过期，请重新登录")
            return row[0]
    finally:
        conn.close()


class FavoriteAction(BaseModel):
    station_id: str
    action: str = "add"


class FavoriteSyncItem(BaseModel):
    station_id: str
    name: str = ""
    country: str = ""
    language: str = ""
    url: str = ""


class FavoriteSyncRequest(BaseModel):
    favorites: list[FavoriteSyncItem]
    # force=true 时允许空列表全量清空（真正清空收藏的逃生口，正常客户端永不传）
    force: bool = False


# ========== 收藏分组跨设备同步（新增，见 server/migrate_fav_groups.sql）==========
class FavGroupOp(BaseModel):
    """分组的 upsert / 解散（delta 操作，由客户端逐条上报）"""
    group_id: str
    name: str = "分组"
    sort_order: float = 0
    deleted: bool = False


class FavGroupItemOp(BaseModel):
    """分组内电台的加入 / 移出（delta 操作）"""
    group_id: str
    station_id: str          # 客户端给 url / uuid / 数字 id / 名称任一，服务端三路匹配
    name: str = ""
    deleted: bool = False


class FavGroupsSyncRequest(BaseModel):
    groups: list[FavGroupOp] = []
    items: list[FavGroupItemOp] = []
    # 整组顺序变更（拖拽排序）：给一次完整有序 id 列表，服务端按顺序重写 sort_order。
    # 用「最后一个 reorder 生效」的语义，避免逐组 LWW 把顺序拼错。
    reorder: list[str] = []


# ========== 收听时长上限（防脏数据兜底）==========
# 单条收听记录时长上限：2 小时。客户端已改为按「真实播放时长」上报，正常单次
# 会话不会超过该值；超出的视为异常（历史遗留的挂钟口径虚高、或被篡改的请求），
# 服务端在此截断而不是拒收，避免污染 user_history / listening_anon_log 与用户累计时长。
MAX_LISTEN_DURATION_SEC = 2 * 3600

# 累计上报「同一次连续播放」的判定容差（秒）：本次时长应≈上一行时长 + 距上一行
# 的秒数，网络延迟/上报排队允许 ±120s 抖动。见 record_history 的 session 未命中回退。
CONTINUATION_TOL_SEC = 120


def _clamp_duration(value) -> int:
    """把上报时长夹到 [0, MAX_LISTEN_DURATION_SEC]，非法值按 0 处理"""
    try:
        v = int(value)
    except (TypeError, ValueError):
        return 0
    if v < 0:
        return 0
    return min(v, MAX_LISTEN_DURATION_SEC)


IDLE_FARM_STRIKES = 4
IDLE_FARM_WINDOW_HOURS = 24
IDLE_FARM_MARK = "idle-farm"


def _idle_farm_strike_count(cur, ip: str, station_id: str) -> int:
    """同 IP + 同电台，最近 24h 内顶到 7200 上限的收听次数。

    排除已并入账号（merged_user_id IS NULL）与已标记 idle-farm 的行，
    只数"真·顶满"的播放行。
    """
    cur.execute(
        """SELECT COUNT(*) FROM listening_anon_log
           WHERE ip_address = %s AND station_id = %s
             AND duration >= %s
             AND merged_user_id IS NULL
             AND (client IS DISTINCT FROM %s OR client = '')
             AND played_at > NOW() - (%s || ' hours')::interval""",
        (ip, station_id, MAX_LISTEN_DURATION_SEC, IDLE_FARM_MARK, str(IDLE_FARM_WINDOW_HOURS)),
    )
    row = cur.fetchone()
    return int(row[0]) if row else 0


def _is_idle_farm(cur, ip: str, station_id: str) -> bool:
    """挂机识别：同 station 连续 4 次顶到 7200 上限（单台连播 8h）才判为挂机。

    2026-11-23：阈值由 2 提到 4——正常的「一天里听上两段 2h」不再被误判回退时长。
    """
    return _idle_farm_strike_count(cur, ip, station_id) >= IDLE_FARM_STRIKES


def _idle_farm_user_strike(cur, user_id: int, station_id: str) -> bool:
    """登录用户版：同 user + station 24h 内 ≥4 条顶满 7200（未打标）即判挂机。"""
    cur.execute(
        """SELECT COUNT(*) FROM user_history
           WHERE user_id = %s AND station_id = %s
             AND duration >= %s
             AND (client IS DISTINCT FROM %s OR client = '')
             AND played_at > NOW() - (%s || ' hours')::interval""",
        (user_id, station_id, MAX_LISTEN_DURATION_SEC,
         IDLE_FARM_MARK, str(IDLE_FARM_WINDOW_HOURS)),
    )
    row = cur.fetchone()
    return bool(row and int(row[0]) >= IDLE_FARM_STRIKES)


def _revert_user_duration(cur, user_id: int, station_id: str) -> None:
    """回退该 user + station 在窗口内顶满行已计入的 total_listening_duration。

    只扣"顶满且未打标"的行，已打标的行不再重复扣（避免二次回退）。
    """
    cur.execute(
        """UPDATE users SET total_listening_duration = GREATEST(
                COALESCE(total_listening_duration, 0) -
                (SELECT COALESCE(SUM(h.duration), 0)
                 FROM user_history h
                 WHERE h.user_id = %s AND h.station_id = %s
                   AND h.duration >= %s
                   AND (h.client IS DISTINCT FROM %s OR h.client = '')
                   AND h.played_at > NOW() - (%s || ' hours')::interval),
             0)
           WHERE id = %s""",
        (user_id, station_id, MAX_LISTEN_DURATION_SEC,
         IDLE_FARM_MARK, str(IDLE_FARM_WINDOW_HOURS), user_id),
    )


def _mark_idle_farm_user(cur, user_id: int, station_id: str) -> int:
    """把该 user + station 窗口内顶满行打标 idle-farm，返回标记行数。"""
    cur.execute(
        """UPDATE user_history SET client = %s
           WHERE user_id = %s AND station_id = %s
             AND duration >= %s
             AND (client IS DISTINCT FROM %s OR client = '')
             AND played_at > NOW() - (%s || ' hours')::interval""",
        (IDLE_FARM_MARK, user_id, station_id, MAX_LISTEN_DURATION_SEC,
         IDLE_FARM_MARK, str(IDLE_FARM_WINDOW_HOURS)),
    )
    return cur.rowcount


def _mark_idle_farm(cur, ip: str, station_id: str) -> int:
    """把该 IP + 电台最近 24h 内顶满的行标记为 idle-farm（client 列打标），
    返回被标记行数。打标的行不再被 strike 计数，也不再进时长聚合。"""
    cur.execute(
        """UPDATE listening_anon_log SET client = %s
           WHERE ip_address = %s AND station_id = %s
             AND duration >= %s
             AND merged_user_id IS NULL
             AND (client IS DISTINCT FROM %s OR client = '')
             AND played_at > NOW() - (%s || ' hours')::interval""",
        (IDLE_FARM_MARK, ip, station_id, MAX_LISTEN_DURATION_SEC,
         IDLE_FARM_MARK, str(IDLE_FARM_WINDOW_HOURS)),
    )
    return cur.rowcount


class HistoryRecord(BaseModel):
    station_id: str
    duration: int = 0
    source: str = "click"
    session_id: str = ""
    device_id: str = ""
    name: str = ""
    nickname: str = ""
    client: str = ""  # 客户端来源：web / radio-pwa / breezeradio
    client_version: str = ""  # 客户端版本号：如「6.7.18/1052」（老客户端不传为空）


class ListenRecord(BaseModel):
    station_id: int
    duration: int = 0
    source: str = "play"
    device_id: str = ""
    session_id: str = ""
    client: str = ""  # 客户端来源：web / radio-pwa / breezeradio
    client_version: str = ""  # 客户端版本号：如「6.7.18/1052」（老客户端不传为空）


# ========== 用户行为追踪 ==========
class PageViewRecord(BaseModel):
    # 注意: 前端未登录时 user_id/device_id 可能显式传 null, 必须 Optional 兼容,
    # 否则 Pydantic str 字段遇 null 报 422, 真实用户上报会被全部丢弃
    user_id: Optional[str] = None
    device_id: Optional[str] = None
    page_url: str
    page_title: str = ""
    duration_seconds: int = 0
    browser: str = ""
    ua: str = ""


class FeatureEventRecord(BaseModel):
    user_id: Optional[str] = None
    device_id: Optional[str] = None
    feature: str
    # target_id/meta 无值时前端发 null, 同样必须 Optional
    target_id: Optional[str] = None
    meta: Optional[str] = None
    browser: str = ""
    ua: str = ""


class HeartbeatRecord(BaseModel):
    # 会话心跳（进入页面后每 30s 上报一次），匿名用户 user_id/device_id 可能为 null
    session_id: str
    user_id: Optional[str] = None
    device_id: Optional[str] = None
    page_url: str = ""
    browser: str = ""
    ua: str = ""


class LoudnessTelemetry(BaseModel):
    # 收听过程响度遥测（端侧采集众包样本）
    station_id: int
    duration_sec: int
    mean_db: float
    peak_db: Optional[float] = None
    sample_count: Optional[int] = 0
    device_id: Optional[str] = None
    client: Optional[str] = None


@app.post("/api/v2/usage/page-view")
def log_page_view(req: PageViewRecord, request: Request):
    """记录用户页面访问（登录/匿名均可）"""
    ip = _extract_client_ip(request)
    uid = req.user_id or ""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO user_page_views (user_id, device_id, ip_address, page_url, page_title,"
                " duration_seconds, browser, ua) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (uid or None, req.device_id or None, ip,
                 req.page_url[:500], req.page_title[:200],
                 req.duration_seconds, req.browser[:32], req.ua[:300]),
            )
        conn.commit()
        return {"status": "ok"}
    except Exception as e:
        conn.rollback()
        try:
            with conn.cursor() as cur:
                cur.execute(open(Path(__file__).parent / "migrate_user_usage.sql").read())
            conn.commit()
        except Exception:
            pass
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.post("/api/v2/usage/event")
def log_feature_event(req: FeatureEventRecord, request: Request):
    """记录用户功能事件（登录/匿名均可）"""
    ip = _extract_client_ip(request)
    uid = req.user_id or ""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO user_feature_events (user_id, device_id, ip_address, feature,"
                " target_id, meta, browser, ua) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (uid or None, req.device_id or None, ip,
                 req.feature[:50], req.target_id[:100], req.meta[:1000],
                 req.browser[:32], req.ua[:300]),
            )
        conn.commit()
        return {"status": "ok"}
    except Exception as e:
        conn.rollback()
        try:
            with conn.cursor() as cur:
                cur.execute(open(Path(__file__).parent / "migrate_user_usage.sql").read())
            conn.commit()
        except Exception:
            pass
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.post("/api/v2/usage/heartbeat")
def log_heartbeat(req: HeartbeatRecord, request: Request):
    """记录用户会话心跳（每 30s 一次），驱动 admin『当前在线』统计"""
    uid = req.user_id or ""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO user_usage_sessions
                       (session_id, user_id, device_id, page_url, browser)
                   VALUES (%s, %s, %s, %s, %s)
                   ON CONFLICT (session_id) DO UPDATE SET
                       user_id = EXCLUDED.user_id,
                       device_id = EXCLUDED.device_id,
                       page_url = EXCLUDED.page_url,
                       browser = EXCLUDED.browser,
                       last_active_at = NOW()""",
                (req.session_id[:64], uid or None, req.device_id or None,
                 req.page_url[:500], req.browser[:32]),
            )
        conn.commit()
        return {"status": "ok"}
    except Exception as e:
        conn.rollback()
        try:
            with conn.cursor() as cur:
                cur.execute(open(Path(__file__).parent / "migrate_user_usage.sql").read())
            conn.commit()
        except Exception:
            pass
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.post("/api/v2/telemetry/loudness")
def report_loudness_telemetry(req: LoudnessTelemetry, request: Request):
    """
    接收端侧收听过程中的响度采样（众包飞轮）。
    有效收听满 30s 以上、有效 mean_db 在合理范围 [-60.0, -1.0] 的样本，
    写入样本流水，并通过指数滑动平均（EMA）平滑校准 stations.loudness_db 与 gain_db。
    """
    if req.station_id <= 0 or req.duration_sec < 30 or req.mean_db < -60.0 or req.mean_db > -1.0:
        return {"status": "ignored", "reason": "invalid_parameters"}

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1. 记样本流水
            cur.execute(
                """INSERT INTO station_loudness_samples
                       (station_id, duration_sec, mean_db, peak_db, sample_count, device_id, client)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                (req.station_id, req.duration_sec, round(req.mean_db, 2),
                 round(req.peak_db, 2) if req.peak_db is not None else None,
                 req.sample_count or 0, (req.device_id or "")[:64], (req.client or "")[:32])
            )

            # 2. 读取电台当前响度
            cur.execute("SELECT loudness_db, loudness_sample_count FROM stations WHERE id = %s", (req.station_id,))
            row = cur.fetchone()
            if not row:
                conn.commit()
                return {"status": "ok", "detail": "station_not_found"}

            old_loudness, old_count = row[0], row[1] or 0

            # 3. 平滑迭代
            if old_loudness is None or old_loudness < -40.0:
                new_loudness = round(req.mean_db, 1)
            else:
                # 学习率 alpha：30s 约 0.02，3分钟以上约 0.08，单次最大 0.10，防极端样本颠簸
                alpha = min(0.10, max(0.02, req.duration_sec / 1800.0))
                new_loudness = round(float(old_loudness) * (1.0 - alpha) + req.mean_db * alpha, 1)

            # 对齐客户端增益上限 [-12.0, +18.0]
            new_gain = round(-13.0 - new_loudness, 1)
            new_gain = max(-12.0, min(18.0, new_gain))

            cur.execute(
                """UPDATE stations
                   SET loudness_db = %s, gain_db = %s,
                       loudness_sample_count = coalesce(loudness_sample_count, 0) + 1,
                       loudness_measured_at = NOW()
                   WHERE id = %s""",
                (new_loudness, new_gain, req.station_id)
            )
        conn.commit()
        return {"status": "ok", "new_loudness": new_loudness, "new_gain": new_gain}
    except Exception as e:
        conn.rollback()
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.get("/api/v2/me/favorites")
def get_my_favorites(request: Request):
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT s.* FROM stations s
                   JOIN user_favorites uf ON s.id = uf.station_id
                   WHERE uf.user_id = %s ORDER BY uf.added_at DESC""",
                (uid,),
            )
            rows = cur.fetchall()
        return {"count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.post("/api/v2/me/favorites")
def sync_favorite(req: FavoriteAction, request: Request):
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            if req.action == "add":
                cur.execute(
                    "INSERT INTO user_favorites (user_id, station_id) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                    (uid, req.station_id),
                )
            else:
                cur.execute(
                    "DELETE FROM user_favorites WHERE user_id=%s AND station_id=%s",
                    (uid, req.station_id),
                )
        conn.commit()
        return {"status": "ok", "action": req.action}
    finally:
        conn.close()


@app.post("/api/v2/me/favorites/sync")
def sync_favorites_batch(req: FavoriteSyncRequest, request: Request):
    """全量替换收藏：先清空该用户所有收藏，再批量插入客户端上传的列表"""
    import logging
    logger = logging.getLogger(__name__)
    uid = get_user_id(request)

    # ===== 方案A 全平台门控：收藏云同步为会员功能（含 Android） =====
    _platform = entitlement.get_client_platform(request)
    if entitlement.is_enforced(_platform) and not entitlement.has_vip(uid):
        raise HTTPException(402, detail={
            "code": "VIP_REQUIRED",
            "feature": "收藏云同步",
            "message": "收藏云同步为 VIP 会员功能，请开通后使用",
        })
    conn = get_conn()
    synced = 0
    not_found = []
    try:
        with conn.cursor() as cur:
            # 兜底防线：空列表全量替换会清空该用户全部云端收藏。
            # 仅当云端本身为空或客户端显式 force=true 时才允许，
            # 防止某设备本地收藏为空时误将云端清空（历史事故根因）。
            if not req.favorites and not req.force:
                cur.execute("SELECT COUNT(*) FROM user_favorites WHERE user_id = %s", (uid,))
                cloud_count = cur.fetchone()[0]
                if cloud_count > 0:
                    logger.warning(
                        f"EMPTY_SYNC_GUARD: uid={uid} 试图用空列表覆盖云端 {cloud_count} 条收藏，已拒绝"
                    )
                    raise HTTPException(
                        status_code=400,
                        detail=(
                            f"拒绝用空收藏列表覆盖云端 {cloud_count} 条收藏"
                            "(EMPTY_SYNC_GUARD)；请先在其它设备确认清空意图，"
                            "或在请求中携带 force=true"
                        ),
                    )
            # 先清空该用户所有收藏（客户端是权威来源）
            cur.execute("DELETE FROM user_favorites WHERE user_id = %s", (uid,))
            for fav in req.favorites:
                sid = fav.station_id.strip().replace('\u200b', '').replace('\u200c', '')
                if not sid:
                    continue
                logger.info(f"sync_favorites: station_id='{sid}', name='{fav.name}'")
                # 尝试匹配：1) 数字 id  2) station_uuid  3) 名称
                matched_id = None
                # 1) 尝试作为数字 id 匹配
                try:
                    sid_int = int(sid)
                    cur.execute("SELECT id FROM stations WHERE id = %s", (sid_int,))
                    row = cur.fetchone()
                    if row:
                        matched_id = row[0]
                except (ValueError, TypeError):
                    pass
                # 2) 尝试作为 station_uuid 匹配（先检查是否像 UUID）
                if matched_id is None:
                    import re
                    if re.match(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', sid.lower()):
                        try:
                            cur.execute("SELECT id FROM stations WHERE station_uuid = %s", (sid,))
                            row = cur.fetchone()
                            if row:
                                matched_id = row[0]
                        except Exception:
                            pass
                # 3) 尝试作为名称匹配
                if matched_id is None and fav.name:
                    cur.execute(
                        "SELECT id FROM stations WHERE name = %s LIMIT 1", (fav.name,)
                    )
                    row = cur.fetchone()
                    if row:
                        matched_id = row[0]
                if matched_id is not None:
                    # 已清空过，直接 INSERT 即可（ON CONFLICT DO NOTHING 防御重复）
                    cur.execute(
                        "INSERT INTO user_favorites (user_id, station_id) VALUES (%s,%s) ON CONFLICT (user_id, station_id) DO NOTHING",
                        (uid, matched_id),
                    )
                    synced += 1
                else:
                    not_found.append(sid)
            conn.commit()
        return {"status": "ok", "synced_count": synced, "not_found": not_found}
    finally:
        conn.close()


# ========== 收藏分组跨设备同步 ==========
FAV_GROUP_TOMBSTONE_DAYS = 90   # 墓碑保留天数（超过后不再下发，可被慢速 GC）


def _resolve_station_id(cur, raw, name: str = ""):
    """把客户端给的电台标识解析成 stations.id。

    客户端可能给：数字 id / station_uuid(UUID) / 播放地址 url / 电台名称。
    与 /me/favorites/sync 的三路匹配同规则，但这里抽成函数，
    不改动那条已在线上跑通、带守卫的老路径。
    """
    sid = str(raw or "").strip().replace("\u200b", "").replace("\u200c", "")
    if not sid:
        return None
    # 1) 数字主键
    try:
        cur.execute("SELECT id FROM stations WHERE id = %s", (int(sid),))
        row = cur.fetchone()
        if row:
            return row[0]
    except (ValueError, TypeError):
        pass
    # 2) station_uuid
    if re.match(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", sid.lower()):
        cur.execute("SELECT id FROM stations WHERE station_uuid = %s", (sid,))
        row = cur.fetchone()
        if row:
            return row[0]
    # 3) 播放地址精确匹配（分组里最常用、命中率最高）
    if sid.lower().startswith(("http://", "https://")):
        cur.execute("SELECT id FROM stations WHERE url = %s OR url_resolved = %s LIMIT 1", (sid, sid))
        row = cur.fetchone()
        if row:
            return row[0]
    # 4) 名称兜底
    if name:
        cur.execute("SELECT id FROM stations WHERE name = %s LIMIT 1", (name,))
        row = cur.fetchone()
        if row:
            return row[0]
    return None


def _fav_groups_snapshot(cur, uid):
    """返回该用户的权威全量（含墓碑），供 GET 与 sync 的响应共用。"""
    cur.execute(
        "SELECT group_id, name, sort_order, updated_at, deleted_at "
        "FROM user_fav_groups "
        "WHERE user_id=%s AND (deleted_at IS NULL OR deleted_at > NOW() - (%s || ' days')::interval) "
        "ORDER BY sort_order ASC, group_id ASC",
        (uid, FAV_GROUP_TOMBSTONE_DAYS),
    )
    groups = [
        {
            "group_id": r[0], "name": r[1], "sort_order": r[2],
            "updated_at": r[3].isoformat() if r[3] else None,
            "deleted_at": r[4].isoformat() if r[4] else None,
        }
        for r in cur.fetchall()
    ]

    cur.execute(
        "SELECT group_id, station_id, added_at, deleted_at FROM user_fav_group_items "
        "WHERE user_id=%s AND (deleted_at IS NULL OR deleted_at > NOW() - (%s || ' days')::interval)",
        (uid, FAV_GROUP_TOMBSTONE_DAYS),
    )
    items = [
        {
            "group_id": r[0], "station_id": r[1],
            "added_at": r[2].isoformat() if r[2] else None,
            "deleted_at": r[3].isoformat() if r[3] else None,
        }
        for r in cur.fetchall()
    ]

    # 成员电台的完整行：客户端要靠 url/uuid/name 把 station_id 还原成本地成员 key
    stations = {}
    ids = sorted({i["station_id"] for i in items if i["station_id"] is not None})
    if ids:
        cur.execute(
            "SELECT id, name, url, url_resolved, station_uuid, favicon, country, countrycode, language "
            "FROM stations WHERE id = ANY(%s)",
            (ids,),
        )
        for row in cur.fetchall():
            stations[str(row[0])] = {
                "id": row[0], "name": row[1], "url": row[2], "url_resolved": row[3],
                "station_uuid": row[4], "favicon": row[5], "country": row[6],
                "countrycode": row[7], "language": row[8],
            }

    return {
        "status": "ok",
        "groups": groups,
        "items": items,
        "stations": stations,
        "server_time": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/v2/me/fav-groups")
def get_my_fav_groups(request: Request):
    """拉取分组全量（与收藏不同：GET 不做 VIP 门控，读自己的数据不设卡）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            return _fav_groups_snapshot(cur, uid)
    finally:
        conn.close()


@app.post("/api/v2/me/fav-groups/sync")
def sync_fav_groups(req: FavGroupsSyncRequest, request: Request):
    """提交本地「变更集」并按行合并。

    与 /me/favorites/sync 的关键差别：不做全量替换（不 DELETE 任何东西），
    因此不存在「某设备本地为空 → 清空云端分组」的事故类型。
    """
    logger = logging.getLogger(__name__)
    uid = get_user_id(request)

    # 与收藏云同步同款门控（线上 BR_VIP_GATE_ENABLED=1 → 非会员 402）
    _platform = entitlement.get_client_platform(request)
    if entitlement.is_enforced(_platform) and not entitlement.has_vip(uid):
        raise HTTPException(402, detail={
            "code": "VIP_REQUIRED",
            "feature": "分组云同步",
            "message": "分组云同步为 VIP 会员功能，请开通后使用",
        })

    if len(req.groups) > 200 or len(req.items) > 2000:
        raise HTTPException(400, "单次变更集过大")

    not_found = []
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            for g in req.groups:
                gid = (g.group_id or "").strip()[:64]
                if not gid:
                    continue
                name = (g.name or "分组").strip()[:40] or "分组"
                cur.execute(
                    "INSERT INTO user_fav_groups "
                    "(user_id, group_id, name, sort_order, updated_at, deleted_at) "
                    "VALUES (%s,%s,%s,%s,NOW(), CASE WHEN %s THEN NOW() ELSE NULL END) "
                    "ON CONFLICT (user_id, group_id) DO UPDATE SET "
                    "  name=EXCLUDED.name, sort_order=EXCLUDED.sort_order, "
                    "  updated_at=NOW(), deleted_at=EXCLUDED.deleted_at",
                    (uid, gid, name, float(g.sort_order or 0), bool(g.deleted)),
                )

            for it in req.items:
                gid = (it.group_id or "").strip()[:64]
                if not gid:
                    continue
                sid = _resolve_station_id(cur, it.station_id, it.name)
                if sid is None:
                    # 解析不了就原样回报，客户端保留本地、不入库、不删
                    not_found.append({"group_id": gid, "station_id": it.station_id})
                    continue
                cur.execute(
                    "INSERT INTO user_fav_group_items "
                    "(user_id, group_id, station_id, added_at, deleted_at) "
                    "VALUES (%s,%s,%s,NOW(), CASE WHEN %s THEN NOW() ELSE NULL END) "
                    "ON CONFLICT (user_id, group_id, station_id) DO UPDATE SET "
                    "  added_at=CASE WHEN EXCLUDED.deleted_at IS NULL THEN NOW() "
                    "                ELSE user_fav_group_items.added_at END, "
                    "  deleted_at=EXCLUDED.deleted_at",
                    (uid, gid, sid, bool(it.deleted)),
                )

            # 整组顺序：最后一个 reorder 生效（逐组 LWW 会把顺序拼错）
            if req.reorder:
                seen = set()
                for idx, gid in enumerate(req.reorder[:200]):
                    gid = (gid or "").strip()[:64]
                    if not gid or gid in seen:
                        continue
                    seen.add(gid)
                    cur.execute(
                        "UPDATE user_fav_groups SET sort_order=%s, updated_at=NOW() "
                        "WHERE user_id=%s AND group_id=%s",
                        ((idx + 1) * 10.0, uid, gid),   # 与客户端一致：10、20、30…
                    )

        conn.commit()
        if not_found:
            logger.info("fav-groups sync: uid=%s 未解析电台 %d 个", uid, len(not_found))

        with conn.cursor() as cur:
            snapshot = _fav_groups_snapshot(cur, uid)
        snapshot["not_found"] = not_found
        return snapshot
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _lenient_history_payload(raw: bytes) -> dict:
    """容错解析收听历史上报体。

    部分旧版 Android APK 在拼 JSON 时把引号写成 `\\"`（引号前多出反斜杠），
    标准 json 解析会抛 JSONDecodeError，FastAPI 在校验前直接返回 422，
    导致这些客户端的收听历史成片丢失（线上约 37% 的 /me/history 上报命中）。
    这里先按标准 JSON 解析，失败后再逐步「去掉引号前的多余反斜杠」重试。
    """
    text = (raw or b"").decode("utf-8", "replace").strip()
    if not text:
        raise HTTPException(400, "empty body")
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    # 逐个尝试修复畸形 JSON，返回第一个能解析成功的
    for cand in (
        re.sub(r'\\+(?=")', '', text),   # 去掉双引号前的多余反斜杠（旧 APK 的主要问题）
        text.replace('\\"', '"'),        # 兜底：\" → "
        text.replace('\\', ''),          # 最后兜底：去掉所有反斜杠
    ):
        try:
            data = json.loads(cand)
            if isinstance(data, dict):
                print("[history] 容错解析成功（已修复旧客户端畸形 JSON）")
                return data
        except Exception:
            continue
    raise HTTPException(400, "invalid json body")


async def _history_request_body(request: Request) -> HistoryRecord:
    """依赖：容错读取并校验收听历史上报体（替代直接使用 HistoryRecord 入参）。

    这样即使旧客户端发来畸形 JSON，也不会在 FastAPI 入参校验阶段被 422 拒掉，
    而是尽最大努力解析出字段后再走原有入库逻辑。
    """
    data = _lenient_history_payload(await request.body())
    sid = data.get("station_id")
    sid = "" if sid is None else str(sid)
    try:
        dur = int(float(data.get("duration") or 0))
    except (TypeError, ValueError):
        dur = 0
    return HistoryRecord(
        station_id=sid,
        duration=dur,
        source=str(data.get("source") or "click"),
        session_id=str(data.get("session_id") or ""),
        device_id=str(data.get("device_id") or ""),
        name=str(data.get("name") or ""),
        nickname=str(data.get("nickname") or ""),
        client=str(data.get("client") or ""),
        client_version=str(data.get("client_version") or ""),
    )


@app.post("/api/v2/me/history")
def record_history(request: Request, req: HistoryRecord = Depends(_history_request_body)):
    """记录收听历史：按 session_id/device_id/ip 三层降级合并，取最大时长"""
    uid = get_user_id(request)
    ip = _extract_client_ip(request)
    # 容错解析后 station_id 可能缺失，直接跳过，避免写入脏数据
    if not req.station_id:
        return {"status": "skipped", "reason": "missing_station_id"}
    # 兜底截断异常时长（见 MAX_LISTEN_DURATION_SEC 说明）
    req.duration = _clamp_duration(req.duration)
    # 客户端版本号：只保留合法字符并限长，防注入/防撑爆列
    req.client_version = re.sub(r'[^0-9A-Za-z._/ -]', '', (req.client_version or '').strip())[:24]
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 解析 station_id：如果是 UUID 格式，尝试解析为服务器整数 ID
            raw_sid = str(req.station_id)
            resolved_sid = raw_sid
            # 跳过 fake ID（前端未传 stationId 时的兜底值）
            if raw_sid.startswith('direct-'):
                print(f"[history] 跳过 fake station_id: {raw_sid}")
                conn.commit()
                return {"status": "skipped", "reason": "fake_id"}
            # 检查是否 UUID 格式
            _uuid_re = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
            if _uuid_re.match(raw_sid):
                cur.execute("SELECT id FROM stations WHERE station_uuid = %s", (raw_sid,))
                r = cur.fetchone()
                if r and r[0]:
                    resolved_sid = str(r[0])
                    print(f"[history] 解析 UUID→ID: {raw_sid} → {resolved_sid}")
                else:
                    # UUID 不存在于 stations 表：自动创建最小记录
                    # 从 req.name 或 raw_sid 中获取电台名
                    st_name = req.name or getattr(req, 'stationName', None) or f"电台-{raw_sid[:8]}"
                    cur.execute(
                        """INSERT INTO stations (station_uuid, name, url, url_resolved, created_at, is_active)
                           VALUES (%s, %s, %s, %s, NOW(), true)
                           ON CONFLICT (station_uuid) DO UPDATE SET name = EXCLUDED.name
                           RETURNING id""",
                        (raw_sid, st_name, '', '',),
                    )
                    new_id = cur.fetchone()
                    if new_id and new_id[0]:
                        resolved_sid = str(new_id[0])
                        conn.commit()
                        print(f"[history] 自动创建电台记录: UUID={raw_sid}, name={st_name}, id={resolved_sid}")
                    else:
                        print(f"[history] 创建电台记录失败，跳过: {raw_sid}")
                        conn.commit()
                        return {"status": "skipped", "reason": "create_station_failed"}

            # 从 users 表获取用户昵称
            nickname = ""
            cur.execute("SELECT name FROM users WHERE id = %s", (uid,))
            r = cur.fetchone()
            if r and r[0]:
                nickname = str(r[0])

            # 合并策略（2026-11-22 改）：
            # 同 session_id + 同 user_id + 同 station → 唯一一行。
            # 同一 session_id 代表同一段连续播放，前端每 5 分钟自动上报都带累计时长，
            # 服务端按 (user_id, station_id, session_id) 取 max，避免跨 IP 切换、
            # 跨小时、跨自动上报间隔都被拆成新行导致时长重复累计。
            # 老客户端没传 session_id 时退化为「同 user + 同 station + 6 分钟窗口」的旧行为，
            # 不会把一段连续播放拆成 N 条（与旧逻辑一致）。
            # 【2026-11-23】删除「同台 24h 已有 7200s 就拒收」的预拒收规则：
            # 每条记录已按会话封顶 2h（客户端 MAX_LISTEN_SESSION_MS + 服务端 clamp），
            # 一段连续播放只会有一条 ≤7200s 的记录；再拒收只会把「同一天第二段正经
            # 收听」整段丢弃（用户 835 的 31266 就被拦掉了 24h）。挂机由下方
            # idle-farm 规则（连续 4 段顶满 2h = 单台连播 8h）兜底。
            session_key = (req.session_id or '').strip()
            if session_key:
                cur.execute(
                    """SELECT id, station_id, duration FROM user_history
                       WHERE user_id = %s AND station_id = %s AND session_id = %s
                       ORDER BY played_at DESC LIMIT 1""",
                    (uid, resolved_sid, session_key),
                )
            else:
                cur.execute(
                    """SELECT id, station_id, duration FROM user_history
                       WHERE user_id = %s AND station_id = %s
                         AND (session_id IS NULL OR session_id = '')
                         AND played_at > NOW() - INTERVAL '6 minutes'
                       ORDER BY played_at DESC LIMIT 1""",
                    (uid, resolved_sid),
                )
            row = cur.fetchone()

            # 【2026-11-23 修复】session 未命中时，按「累计上报」口径回退合并。
            # 安卓原生 RadioService.reportListeningHistory 每 5 分钟自动上报一次，
            # 但每次都现场生成新的随机 session_id，按 session 永远匹配不到上一行：
            # 于是每次上报都新插一行，每行都是「本会话累计时长」，SUM 后成倍虚高
            # （实测单用户一天 32.5h、真实 3.3h；全库 77 人、475 行受影响）。
            # 回退判定（同 user + 同 station，最近 2 小时内的最新一行）：
            #   累计上报的时长增长应与墙上时间同步，即
            #   本次时长 ≈ 上一行时长 + 距上一行的秒数（±CONTINUATION_TOL_SEC 抖动）。
            # 满足才合并；「切走再切回同一台」的新会话时长从头算、远小于该期望值，
            # 仍会另起一行——保证「一次收听事件（用户+电台）= 一条记录」。
            if row is None and session_key:
                cur.execute(
                    """SELECT id, station_id, duration,
                              EXTRACT(EPOCH FROM (NOW() - played_at))::int
                       FROM user_history
                       WHERE user_id = %s AND station_id = %s
                         AND played_at > NOW() - INTERVAL '2 hours'
                       ORDER BY played_at DESC LIMIT 1""",
                    (uid, resolved_sid),
                )
                candidate = cur.fetchone()
                if candidate is not None:
                    cand_dur = int(candidate[2] or 0)
                    age = int(candidate[3] or 0)
                    grew_ok = (0 < req.duration - cand_dur <= age + CONTINUATION_TOL_SEC)
                    same_ok = (req.duration == cand_dur and age <= 360)  # 重复心跳，去重
                    if grew_ok or same_ok:
                        row = candidate
                        print(f"[history] session 未命中，按累计口径合并: user={uid}, station={resolved_sid}, "
                              f"reported={req.duration}s, was={cand_dur}s, age={age}s")

            if row:
                # 合并：取新老时长的最大值
                old_duration = row[2] or 0
                new_duration = old_duration if old_duration > req.duration else req.duration
                duration_delta = new_duration - old_duration
                cur.execute(
                    "UPDATE user_history SET duration = %s, played_at = NOW(), ip_address = %s, session_id = %s, device_id = %s, nickname = %s, client = %s, client_version = %s WHERE id = %s",
                    (new_duration, ip, req.session_id or None, req.device_id or None, nickname or None, req.client or '', req.client_version or '', row[0]),
                )
                # 实时累加收听总时长（只加增量）
                if duration_delta > 0:
                    cur.execute(
                        "UPDATE users SET total_listening_duration = COALESCE(total_listening_duration, 0) + %s WHERE id = %s",
                        (duration_delta, uid),
                    )
                print(f"[history] MERGE: user={uid}, station={resolved_sid}, duration={new_duration}s (was {old_duration}s, reported {req.duration}s, delta={duration_delta}s)")
            else:
                # 无合并记录，插入新行
                cur.execute(
                    """INSERT INTO user_history (user_id, station_id, duration, source, played_at, ip_address, session_id, device_id, nickname, client, client_version)
                       VALUES (%s,%s,%s,%s,NOW(),%s,%s,%s,%s,%s,%s)""",
                    (uid, resolved_sid, req.duration, req.source, ip, req.session_id or None, req.device_id or None, nickname or None, req.client or '', req.client_version or ''),
                )
                # 【热度】2026-12-05：只累加本站会话数 local_clicks，不动 clickcount。
                # clickcount 现在专指 radio-browser 带来的外部累计点击量（新电台入库时带入）；
                # 展示/排序统一用生成列 heat = clickcount + local_clicks。
                cur.execute("UPDATE stations SET local_clicks = local_clicks + 1 WHERE id = %s", (resolved_sid,))
                # 实时累加收听总时长
                cur.execute(
                    "UPDATE users SET total_listening_duration = COALESCE(total_listening_duration, 0) + %s WHERE id = %s",
                    (req.duration, uid),
                )
                print(f"[history] INSERT: user={uid}, station={resolved_sid}, duration={req.duration}s, source={req.source} | local_clicks+1")

            # 挂机识别（登录用户）：同 station 24h 内 ≥2 次顶满 7200 → 停累计 + 打标
            if req.duration >= MAX_LISTEN_DURATION_SEC and _idle_farm_user_strike(cur, uid, resolved_sid):
                _revert_user_duration(cur, uid, resolved_sid)
                _mark_idle_farm_user(cur, uid, resolved_sid)
                print(f"[idle-farm] 命中(登录): user={uid} station={resolved_sid}，已回退时长并打标")

        conn.commit()
        return {"status": "ok"}
    finally:
        conn.close()


def _extract_client_ip(request: Request) -> str:
    """从请求中提取客户端真实 IP"""
    forwarded = request.headers.get("X-Forwarded-For", "")
    real_ip = request.headers.get("X-Real-IP", "")
    return (forwarded.split(",")[0].strip() or real_ip or request.client.host or "0.0.0.0")


@app.post("/api/v2/listen/log")
def log_anonymous_listen(req: ListenRecord, request: Request):
    """记录匿名用户的收听记录：按6分钟窗口合并，取最大时长"""
    ip = _extract_client_ip(request)
    # 兜底截断异常时长（见 MAX_LISTEN_DURATION_SEC 说明）
    req.duration = _clamp_duration(req.duration)
    # 客户端版本号：只保留合法字符并限长，防注入/防撑爆列
    req.client_version = re.sub(r'[^0-9A-Za-z._/ -]', '', (req.client_version or '').strip())[:24]
    conn = get_conn()
    try:
        # 保证「已并入账号」标记列存在（见 merge_device_history），首次运行时补列
        _ensure_anon_merge_columns(conn)
        with conn.cursor() as cur:
            row = None
            # 合并策略（2026-11-22 改）：
            # 主键 = device_id + station_id + session_id（session_id 为空时退化到
            # device_id + station_id + 6 分钟窗口），不再依赖 IP。
            # 背景：出口 IP 会变（移动网络/多网卡/CF 边缘 IP 轮转），按 IP 匹配会把
            # 同一 session 的自动上报拆成新行，时长被重复累计。
            # merged_user_id IS NULL：已并入账号的行是「冻结快照」，不再被本窗口更新，
            # 这样迁移后的新播放会写入新行、可再次增量并入，既不重复也不丢时长。

            # 【2026-11-23】同样删除匿名侧的 24h 预拒收（理由见 /me/history）。
            device_key = (req.device_id or '').strip()
            session_key = (req.session_id or '').strip()
            if device_key and session_key:
                cur.execute(
                    "SELECT id, station_id, duration FROM listening_anon_log "
                    "WHERE device_id = %s AND station_id = %s AND session_id = %s "
                    "AND merged_user_id IS NULL "
                    "ORDER BY played_at DESC LIMIT 1",
                    (device_key, str(req.station_id), session_key),
                )
            elif device_key:
                cur.execute(
                    "SELECT id, station_id, duration FROM listening_anon_log "
                    "WHERE device_id = %s AND station_id = %s "
                    "AND (session_id IS NULL OR session_id = '') "
                    "AND played_at > NOW() - INTERVAL '6 minutes' "
                    "AND merged_user_id IS NULL "
                    "ORDER BY played_at DESC LIMIT 1",
                    (device_key, str(req.station_id)),
                )
            elif session_key:
                # 没有 device_id 但有 session_id：按 IP + session 匹配（同 session 内 IP 变化也合并）
                cur.execute(
                    "SELECT id, station_id, duration FROM listening_anon_log "
                    "WHERE ip_address = %s AND station_id = %s AND session_id = %s "
                    "AND merged_user_id IS NULL "
                    "ORDER BY played_at DESC LIMIT 1",
                    (ip, str(req.station_id), session_key),
                )
            else:
                # 兜底：都没有（极老的客户端），退回旧 6 分钟窗口
                cur.execute(
                    "SELECT id, station_id, duration FROM listening_anon_log "
                    "WHERE ip_address = %s AND station_id = %s "
                    "AND (session_id IS NULL OR session_id = '') "
                    "AND played_at > NOW() - INTERVAL '6 minutes' "
                    "AND merged_user_id IS NULL "
                    "ORDER BY played_at DESC LIMIT 1",
                    (ip, str(req.station_id)),
                )
            row = cur.fetchone()

            if row:
                # 合并：取新老时长的最大值
                new_duration = row[2] if row[2] > req.duration else req.duration
                cur.execute(
                    "UPDATE listening_anon_log SET duration = %s, played_at = NOW(), session_id = %s, device_id = %s, client = %s, client_version = %s WHERE id = %s",
                    (new_duration, req.session_id or None, req.device_id or None, req.client or '', req.client_version or '', row[0]),
                )
            else:
                # 无合并记录，插入新行
                cur.execute(
                    "INSERT INTO listening_anon_log (ip_address, device_id, station_id, duration, source, played_at, session_id, client, client_version) "
                    "VALUES (%s, %s, %s, %s, %s, NOW(), %s, %s, %s)",
                    (ip, req.device_id, str(req.station_id), req.duration, req.source, req.session_id or None, req.client or '', req.client_version or ''),
                )
                cur.execute("UPDATE stations SET local_clicks = local_clicks + 1 WHERE id = %s", (str(req.station_id),))
            # 挂机识别：同 station 连续 2 次顶满 7200 → 把最近 24h 的顶满行打标 idle-farm
            # （打标的行不再进时长聚合，也不再被 strike 计数）
            if _is_idle_farm(cur, ip, str(req.station_id)):
                marked = _mark_idle_farm(cur, ip, str(req.station_id))
                print(f"[idle-farm] 命中: ip={ip} station={req.station_id} 标记 {marked} 行")
        conn.commit()
        return {"status": "ok", "ip": ip, "merged": bool(row)}
    except Exception as e:
        conn.rollback()
        # 自动建表（首次运行时）
        try:
            with conn.cursor() as cur:
                cur.execute(open(Path(__file__).parent / "migrate_listening_anon_log.sql").read())
            conn.commit()
        except:
            conn.rollback()
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.get("/api/v2/device/history")
def get_device_history(device_id: str = "", limit: int = 50, offset: int = 0):
    """按设备 UUID 查询匿名收听历史"""
    if not device_id:
        return {"data": [], "count": 0}
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, station_id, duration, source, "
                "(played_at AT TIME ZONE current_setting('TimeZone')) AS played_at "
                "FROM listening_anon_log "
                "WHERE device_id = %s ORDER BY played_at DESC LIMIT %s OFFSET %s",
                (device_id, limit, offset),
            )
            rows = cur.fetchall()
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM listening_anon_log WHERE device_id = %s", (device_id,))
            total = cur.fetchone()[0]
        return {"data": [dict(r) for r in rows], "count": total}
    finally:
        conn.close()


@app.post("/api/v2/share/log")
def log_share_event(req: HistoryRecord, request: Request):
    """记录电台分享事件（登录用户和匿名用户均适用）"""
    ip = _extract_client_ip(request)
    conn = get_conn()
    try:
        # 尝试解析 user_id（可选登录）
        uid = None
        try:
            uid = get_user_id(request)
        except Exception:
            pass
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO station_share_log (ip_address, user_id, station_uuid, short_code, shared_at) "
                "VALUES (%s, %s, %s, %s, NOW())",
                (ip, uid, req.station_id, req.source),  # source 字段复用为 short_code
            )
        conn.commit()
        return {"status": "ok", "ip": ip, "user_id": uid}
    except Exception as e:
        conn.rollback()
        # 自动建表（首次运行时）
        try:
            with conn.cursor() as cur:
                cur.execute(open(Path(__file__).parent / "migrate_station_share_log.sql").read())
            conn.commit()
        except:
            conn.rollback()
        return {"status": "error", "detail": str(e)}, 500
    finally:
        conn.close()


@app.get("/api/v2/me/history")
def get_history(request: Request, limit: int = 50, offset: int = 0):
    """获取用户收听历史，包含电台名称等信息"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 先获取总数
            cur.execute(
                "SELECT count(*) as total FROM user_history WHERE user_id=%s",
                (uid,),
            )
            total = cur.fetchone()["total"]

            # 获取历史记录并关联电台信息
            # played_at 列是 timestamp without time zone（由 NOW() 写入，即数据库时区的墙上时间，
            # 生产为 Asia/Shanghai）。直接返回会得到「无时区」字符串，客户端只能靠猜；
            # 这里显式按会话时区还原成带偏移的时间点，跨时区用户也不会把记录算到错误的日期上。
            cur.execute(
                """SELECT uh.id, uh.station_id, uh.duration, uh.source,
                          (uh.played_at AT TIME ZONE current_setting('TimeZone')) AS played_at,
                          s.name as station_name, s.favicon, s.country, s.url_resolved,
                          uh.nickname
                   FROM user_history uh
                   LEFT JOIN stations s ON uh.station_id = s.id
                   WHERE uh.user_id = %s
                   ORDER BY uh.played_at DESC
                   LIMIT %s OFFSET %s""",
                (uid, limit, offset),
            )
            rows = cur.fetchall()
        return {
            "total": total,
            "count": len(rows),
            "limit": limit,
            "offset": offset,
            "data": [dict(r) for r in rows],
        }
    finally:
        conn.close()


# ========== 常听电台（top-stations）口径 ==========
# 与 recommendation.py 的「常听 TOP」使用同一套权重，避免同一产品里两处对「常听」给出
# 互相矛盾的答案：权重 = (1 + ln(1 + min(单次最长时长, 7200)/120)) × 0.5^(距最近播放天数/30)
# 且只取近一年记录。旧实现按「全时段 SUM(duration)」排序，会被「很久以前挂机过两小时」的
# 旧记录永久绑架（实测 159 个用户里 31% 的 #1 常听，最近一次播放已是 31~90 天前）。
# 常量优先从 recommendation.py 取（缺失时用同值兜底），避免两边各自漂移。
try:
    from recommendation import (
        DECAY_HALF_DAYS as TOPS_DECAY_HALF_DAYS,
        DURATION_SOFT_CAP as TOPS_DURATION_SOFT_CAP,
        HISTORY_LOOKBACK_DAYS as TOPS_LOOKBACK_DAYS,
        MIN_LISTEN_SEC as TOPS_MIN_SEC,
    )
except Exception:  # pragma: no cover - 兜底：模块缺失时仍可用
    TOPS_LOOKBACK_DAYS, TOPS_DECAY_HALF_DAYS = 365, 30
    TOPS_DURATION_SOFT_CAP, TOPS_MIN_SEC = 7200, 30


def _top_stations_rows(cur, scope, key, limit, mode="decay", exclude_ids=None):
    """查询「常听电台」原始行。

    scope: 'user'   → 账号侧 user_history（key = user_id）
           'device' → 匿名侧 listening_anon_log（key = device_id）
    mode:  'decay'  → 近一年 + 时长对数 × 30 天半衰期（对齐 recommendation.py）
           'total'  → 全时段累计时长（旧口径，仅用于兜底补齐名额）
    exclude_ids: 已选中的 station_id，兜底补齐时避免重复
    """
    table = "listening_anon_log" if scope == "device" else "user_history"
    key_col = "device_id" if scope == "device" else "user_id"
    nick = "NULL::text" if scope == "device" else "MAX(uh.nickname)"
    if mode == "decay":
        window = "AND uh.played_at > NOW() - INTERVAL '{0} days'".format(TOPS_LOOKBACK_DAYS)
        weight = ("((1.0 + ln(1.0 + LEAST(MAX(uh.duration), {0}) / 120.0)) "
                  "* power(0.5, EXTRACT(EPOCH FROM (NOW() - MAX(uh.played_at))) "
                  "/ 86400.0 / {1}))".format(TOPS_DURATION_SOFT_CAP, TOPS_DECAY_HALF_DAYS))
        order = "ORDER BY listen_weight DESC, total_duration DESC"
    else:
        window = ""
        weight = "NULL::double precision"
        order = "ORDER BY total_duration DESC"
    params = [key]
    extra = ""
    if exclude_ids:
        extra = " AND uh.station_id <> ALL(%s)"
        params.append([int(x) for x in exclude_ids if x is not None])
    # listening_anon_log 没有外键约束，电台下线后其历史行会变成「孤儿」；
    # 孤儿行 LEFT JOIN 后电台名为 NULL，出现在常听列表里只是一条无意义空条目，直接排除。
    # （user_history 有 FK 保证，无需过滤。）
    exist = "" if scope != "device" else " AND uh.station_id IN (SELECT id FROM stations)"
    params.append(limit)
    # 【热度】必须带热度值：首页「猜你喜欢 = 常听 Top6 + AI 推荐6」，
    # 其中 AI 推荐来自 recommendation.py（其 SELECT 含 heat），而常听这条
    # 查询原先漏了该列 —— 导致同一栏目里「AI 推荐 6 张有热度、常听 6 张没有」。
    # 前端 _buildRecommendCard 依赖 station.clickcount 渲染热度，故用 heat 别名成
    # clickcount 输出（2026-12-05 起 clickcount 列只存 radio-browser 外部基线）。
    sql = ("SELECT uh.station_id, "
           "COALESCE(s.name, {nick}) AS station_name, "
           "s.url_resolved, s.favicon, s.country, s.countrycode, s.language, "
           "s.delay_ms, s.audio_speech_rate, s.audio_type, s.heat AS clickcount, "
           "SUM(uh.duration) AS total_duration, COUNT(*) AS play_count, "
           "MAX(uh.played_at) AS last_played_at, "
           "{weight} AS listen_weight "
           "FROM {table} uh LEFT JOIN stations s ON uh.station_id = s.id "
           "WHERE uh.{key_col} = %s AND uh.duration >= {min_sec}{exist} {window}{extra} "
           "GROUP BY uh.station_id, s.name, s.url_resolved, s.favicon, s.country, "
           "s.countrycode, s.language, s.delay_ms, s.audio_speech_rate, s.audio_type, "
           "s.heat "
           "{order} LIMIT %s").format(
        nick=nick, weight=weight, table=table, key_col=key_col,
        min_sec=TOPS_MIN_SEC, exist=exist, window=window, extra=extra, order=order)
    cur.execute(sql, tuple(params))
    return cur.fetchall()


@app.get("/api/v2/me/history/top-stations")
def get_top_stations(request: Request, limit: int = 5, device_id: str = "", mode: str = "decay"):
    """获取用户常听电台。

    排序口径见 _top_stations_rows，由 mode 决定：
      'decay'（默认）→ 近一年 + 时长对数 × 30 天半衰期衰减，与
        /ai/recommendations 的「常听 TOP」一致（旧实现是全时段累计，老用户会被旧记录霸榜）。
      'total' → 全时段累计时长降序。供界面上明确展示「累计收听时长」的列表使用
        （我的页「收听历史 Top10」/「我的收听 Top5」）：这些列表显示的是累计时长，
        此前却按 decay 权重取前 N，排序与显示口径不一致，出现 11h37m 排在 89h48m 之前；
        且 decay 段先取满名额时 total 段根本不查，近一年之外的大时长台不会返回，
        前端再怎么重排也排不出来，所以必须由服务端按 'total' 口径出数。
    device_id 为可选兜底：账号侧记录不足时，用本设备的匿名收听记录补齐，覆盖
    「长期未登录使用、历史上报尚未并入账号」的老用户。
    """
    uid = get_user_id(request)
    device_id = (device_id or "").strip()[:64]
    mode = (mode or "decay").strip().lower()
    if mode not in ("decay", "total"):
        mode = "decay"  # 非法值回落默认，避免拼进 plans 后查出无意义组合
    if limit < 1 or limit > 50:
        limit = 5
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            rows, picked = [], []
            plans = [("user", uid, mode)]
            if device_id:
                plans.append(("device", device_id, mode))
            if mode == "decay":
                # 名额不足时用全时段累计口径补齐（原行为）
                plans.append(("user", uid, "total"))
                if device_id:
                    plans.append(("device", device_id, "total"))
            for scope, key, mode in plans:
                if not key or len(rows) >= limit:
                    continue
                rows.extend(_top_stations_rows(cur, scope, key, limit - len(rows), mode, picked))
                picked = [r["station_id"] for r in rows]
        result = []
        for r in rows:
            d = dict(r)
            d["station_id"] = str(d["station_id"])
            d["total_duration"] = d["total_duration"] or 0
            d["play_count"] = d["play_count"] or 0
            if d.get("last_played_at") is not None:
                try:
                    d["last_played_at"] = d["last_played_at"].isoformat()
                except Exception:
                    d["last_played_at"] = str(d["last_played_at"])
            if d.get("listen_weight") is not None:
                d["listen_weight"] = round(float(d["listen_weight"]), 4)
            result.append(d)
        return {"count": len(result), "data": result}
    except Exception as e:
        logger.error(f"[top-stations] error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


# ========== 匿名收听记录并入账号（merge-device） ==========
_ANON_MERGE_COLS_READY = False


def _ensure_anon_merge_columns(conn):
    """幂等补齐 listening_anon_log 的「已并入账号」标记列（进程内仅首次执行 DDL）"""
    global _ANON_MERGE_COLS_READY
    if _ANON_MERGE_COLS_READY:
        return
    with conn.cursor() as cur:
        cur.execute("ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS merged_user_id INTEGER")
        cur.execute("ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS merged_at TIMESTAMP")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_anon_log_merged "
                    "ON listening_anon_log(device_id, merged_user_id)")
    conn.commit()
    _ANON_MERGE_COLS_READY = True


class MergeDeviceHistoryRecord(BaseModel):
    device_id: str = ""


@app.post("/api/v2/me/history/merge-device")
def merge_device_history(request: Request, req: MergeDeviceHistoryRecord):
    """把本设备的匿名收听记录一次性并入当前登录账号（幂等，可反复调用）。

    背景：未登录期间的收听只写入 listening_anon_log（按 device_id 记账），而
    /me/history、/me/history/top-stations 只读 user_history（按 user_id 记账），
    两张表此前没有任何打通路径 —— 长期匿名使用后才登录的老用户，账号侧几乎是空的，
    于是「收听历史有数据（走设备/本地），但常听为空、被 AI 推荐顶掉」。

    幂等设计：只迁移 merged_user_id IS NULL 的行，迁移后打标；同时 /listen/log 的
    6 分钟合并窗口会跳过已打标行，迁移后的新播放写入新行、下次调用再增量并入，
    既不重复计入也不丢时长；原始 played_at 保留，保证时间衰减口径正确。

    孤儿行防护：listening_anon_log 无外键，电台下线后其历史行仍在。user_history.station_id
    有 FK 指向 stations(id)，批量插入一条孤儿行会让整笔并入失败（500），受影响的用户永远
    并入不了。故此处用 EXISTS 过滤，跳过孤儿行且【不打标】——将来电台重新上线仍可并入。
    """
    uid = get_user_id(request)
    device_id = (req.device_id or "").strip()[:64]
    if not device_id:
        return {"status": "skipped", "reason": "missing_device_id"}
    conn = get_conn()
    try:
        _ensure_anon_merge_columns(conn)
        fallback_ip = _extract_client_ip(request)
        with conn.cursor() as cur:
            cur.execute("SELECT name FROM users WHERE id = %s", (uid,))
            row = cur.fetchone()
            nickname = str(row[0]) if row and row[0] else None
            cur.execute(
                "SELECT id, station_id, duration, source, played_at, session_id, client, ip_address, client_version "
                "FROM listening_anon_log "
                "WHERE device_id = %s AND merged_user_id IS NULL "
                "  AND EXISTS (SELECT 1 FROM stations s WHERE s.id = listening_anon_log.station_id) "
                "ORDER BY played_at ASC",
                (device_id,),
            )
            anon_rows = cur.fetchall()
            if not anon_rows:
                conn.commit()
                return {"status": "ok", "merged_rows": 0, "merged_seconds": 0, "merged_stations": 0}
            values = [
                (uid, str(r[1]), int(r[2] or 0), r[3] or "play", r[4],
                 r[7] or fallback_ip, r[5], device_id, nickname, r[6] or "", r[8] or "")
                for r in anon_rows
            ]
            psycopg2.extras.execute_values(
                cur,
                "INSERT INTO user_history "
                "(user_id, station_id, duration, source, played_at, ip_address, "
                " session_id, device_id, nickname, client, client_version) VALUES %s",
                values,
            )
            cur.execute(
                "UPDATE listening_anon_log SET merged_user_id = %s, merged_at = NOW() "
                "WHERE id = ANY(%s)",
                (uid, [r[0] for r in anon_rows]),
            )
            merged_sec = sum(int(r[2] or 0) for r in anon_rows)
            if merged_sec > 0:
                cur.execute(
                    "UPDATE users SET total_listening_duration = COALESCE(total_listening_duration, 0) + %s "
                    "WHERE id = %s",
                    (merged_sec, uid),
                )
        conn.commit()
        logger.info("[merge-device] uid=%s device=%s rows=%d sec=%d",
                    uid, device_id, len(anon_rows), merged_sec)
        return {"status": "ok", "merged_rows": len(anon_rows),
                "merged_seconds": merged_sec,
                "merged_stations": len({r[1] for r in anon_rows})}
    except Exception as e:
        conn.rollback()
        logger.error(f"[merge-device] error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@app.get("/api/v2/me/stats")
def get_my_stats(request: Request):
    """获取用户统计信息（优先读取 users.total_listening_duration，fallback 到 user_history SUM）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 优先读取 users 表中的累计时长（实时累加），同时从 user_history 获取播放次数等
            # 注：users.total_listening_duration 可能因迁移/旧数据为 0，但 user_history 有真实记录，
            #     故取两者最大值作为最终时长（fallback 到 user_history SUM）
            cur.execute("""
                SELECT
                    GREATEST(
                        COALESCE(u.total_listening_duration, 0),
                        COALESCE((SELECT SUM(duration) FROM user_history WHERE user_id = u.id), 0)
                    ) AS total_duration,
                    (SELECT COUNT(*) FROM user_history WHERE user_id = u.id) AS total_plays,
                    (SELECT COUNT(DISTINCT station_id) FROM user_history WHERE user_id = u.id) AS unique_stations,
                    (SELECT COUNT(*) FROM user_favorites WHERE user_id = u.id) AS current_favorites_count
                FROM users u
                WHERE u.id = %s
            """, (uid,))
            row = cur.fetchone()

            if not row:
                return {"found": False}
            if row['total_plays'] == 0 and (row['total_duration'] or 0) == 0:
                return {"found": False}

            total_duration = row['total_duration'] or 0
            return {
                "found": True,
                "data": {
                    "user_id": uid,
                    "total_plays": row['total_plays'],
                    "total_listen_duration": total_duration,
                    "total_listen_hours": total_duration // 3600,
                    "total_listen_minutes": (total_duration % 3600) // 60,
                    "unique_stations": row['unique_stations'],
                    "current_favorites_count": row['current_favorites_count'] or 0,
                    "updated_at": datetime.now().isoformat()
                }
            }
    except Exception as e:
        logger.error(f"[stats] error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@app.get("/api/v2/ranking")
def get_ranking():
    """全平台收听排行：读取每6小时预计算的缓存 JSON"""
    fp = Path(__file__).parent / "static" / "ranking.json"
    if fp.exists():
        try:
            return json.loads(fp.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            pass
    return {"count": 0, "data": []}


# ============================================================
# 推荐引擎共享逻辑（时长加权画像 + 相似用户协同 + AI 重排）
# ============================================================

def _profile_context(profile) -> str:
    """把画像摘要拼成给 AI 的上下文（语言/最近收听/常听）"""
    parts = []
    if profile.get("langs"):
        parts.append("语言偏好: " + ", ".join(l for l, _ in profile["langs"][:3]))
    if profile.get("recent_names"):
        parts.append("最近收听: " + profile["recent_names"])
    if profile.get("top_names"):
        parts.append("常听: " + profile["top_names"])
    return " | ".join(parts)


def _build_reco_candidates(cur, uid, device_id, limit, user_cc=None):
    """
    构建画像 + 候选集合。
    返回 (profile, candidates, is_hot)：
      - profile 为 None → 数据不足冷启动，candidates=热门，is_hot=True
      - 有画像 → candidates=主召回(权重序) + 相似用户协同补全，is_hot=False
    user_cc（用户所在国 ISO-2，可为 None）：P1-② 同国+低延迟加权；None 时行为与旧版一致。
    """
    try:
        profile = None
        if uid or device_id:
            profile = reco.build_profile(cur, uid=uid, device_id=device_id)
        if not profile:
            if user_cc:
                return None, reco.hot_candidates_weighted(cur, limit * 6, user_cc), True
            return None, reco.hot_candidates(cur, limit * 6), True
        main_rows = reco.recall_main(cur, profile, user_cc=user_cc)
        collab_rows = reco.recall_collab(cur, profile)
        merged = reco.merge_candidates(main_rows, collab_rows, total_cap=40)
        # 画像相关候选太少时用热门垫底，避免板块空白
        if len(merged) < 3:
            if user_cc:
                hot = reco.hot_candidates_weighted(cur, max(limit * 2, 24), user_cc)
            else:
                hot = reco.hot_candidates(cur, max(limit * 2, 24))
            merged = reco.merge_candidates(merged, hot, total_cap=40)
        return profile, merged, False
    except Exception as e:
        logger.exception(f"[reco] 构建候选失败: {e}")
        return None, reco.hot_candidates(cur, limit * 6), True


def _match_sid(c, raw_sid):
    """候选行是否匹配 AI 返回的 station_id（兼容数字 id 与 uuid）"""
    if not raw_sid:
        return False
    raw_sid = str(raw_sid)
    return (c.get("station_uuid") and str(c.get("station_uuid")) == raw_sid) or str(c.get("id")) == raw_sid


def _ai_rerank(profile, candidates, limit, timeout):
    """
    用 AI 按画像对候选重排并附推荐理由。
    返回已排序（带 ai_reason）的行列表；失败/不可用返回 None（由调用方降级）。
    """
    if not candidates or len(candidates) < 3 or not ai_service.available():
        return None
    stations_json = json.dumps(candidates, ensure_ascii=False)
    tags = [t for t, _ in profile.get("tags", [])][:10]
    ctx = _profile_context(profile)
    try:
        result = _with_hard_timeout(
            lambda: ai_service.recommend(tags, stations_json, ctx),
            timeout=timeout,
            default=None,
        )
        if not result:
            return None
        # 部分模型会输出 ```json 围栏，用 robust 解析兼容
        matched = _robust_json_loads(result) if isinstance(result, str) else result
        if not isinstance(matched, list) or not matched:
            logger.warning(f"[recommendations] AI 输出解析为空: {str(result)[:120]}")
            return None
        reasons = {}
        order = []
        seen = set()
        for m in matched:
            sid = str(m.get("station_id") or "")
            if not sid or sid in seen:
                continue
            seen.add(sid)
            order.append(sid)
            reasons[sid] = str(m.get("reason", "") or "")
        cand_by = {}
        for c in candidates:
            key = str(c.get("station_uuid") or c.get("id") or "")
            cand_by.setdefault(key, c)
            cand_by.setdefault(str(c.get("id")), c)
            cand_by.setdefault(str(c.get("station_uuid")), c)
        out = []
        used = set()
        for sid in order:
            if sid in cand_by and sid not in used:
                c = cand_by[sid]
                c["ai_reason"] = reasons.get(sid, "")
                out.append(c)
                used.add(sid)
        # 不足用剩余候选按画像权重序补位
        for c in candidates:
            key = str(c.get("station_uuid") or c.get("id") or "")
            if key not in used and str(c.get("id")) not in used and len(out) < limit:
                out.append(c)
                used.add(key)
        return out if out else None
    except Exception as e:
        logger.warning(f"[recommendations] AI re-rank failed: {e}")
        return None


# ============================================================
# 电台列表 & 推荐（原有）
# ============================================================

@app.get("/api/v2/recommendations")
def get_recommendations(request: Request, limit: int = Query(10, ge=1, le=20),
                        device_id: str = Query(None, max_length=64)):
    """混合推荐：时长加权画像 + SQL候选 + 相似用户协同 + AI重排
    登录用 user_id，未登录可用 device_id 做匿名个性化；两者皆无 → 热门"""
    uid = None
    try:
        uid = get_user_id(request)
    except HTTPException:
        pass  # 未登录：若带 device_id 则用匿名画像，否则热门

    # P1-② 推荐池按用户所在国+低延迟加权：IP→国家（country_lang_map 1h 内存缓存，
    # 内网/解析失败返回 None → 候选构建退回旧行为，零回归）
    try:
        user_cc = lookup_country(_extract_client_ip(request))
    except Exception:
        user_cc = None

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            profile, candidates, is_hot = _build_reco_candidates(cur, uid, device_id, limit, user_cc=user_cc)
            # P1-⑤ 重名归一：跨国重名加国家后缀、同国同名只留最优（读路径）
            candidates = _annotate_duplicate_display(candidates)
            if not candidates:
                return {"count": 0, "data": [], "source": "empty", "tags": [], "recent": [], "lang_pref": []}
            tags_out = [t for t, _ in profile["tags"]][:10] if profile else []
            lang_out = [l for l, _ in profile["langs"]][:3] if profile else []
            recent_out = profile["recent"][:3] if profile else []

            if not profile:
                # 冷启动：纯热门（跳过 AI，无画像时 AI 无增益且慢）
                return {"count": len(candidates[:limit]), "data": candidates[:limit],
                        "source": "sql", "tags": [], "recent": [], "lang_pref": []}

            ordered = _ai_rerank(profile, candidates, limit, timeout=12)
            if ordered:
                return {"count": len(ordered), "data": ordered[:limit], "source": "hybrid",
                        "tags": tags_out, "recent": recent_out, "lang_pref": lang_out}
            return {"count": len(candidates[:limit]), "data": candidates[:limit], "source": "sql",
                    "tags": tags_out, "recent": recent_out, "lang_pref": lang_out}
    finally:
        conn.close()



# ===== 分版本源开关（iOS 包 safe=1）=====
# iOS 包不返回商业聚合平台（蜻蜓 / 喜马拉雅 / 荔枝）的直链，理由：App Store 审核
# Guideline 5.2.2 关注内容分发授权，官方源/公开流可以过审，商业平台直链不行。
#
# 匹配规则用 POSIX regex（见 _SAFE_HOSTS），避免在 SQL 字符串里出现 % 占位符。
# 注意：psycopg2 的 cur.execute 把 query 当作参数模板，% 会被当成占位符而非字面量，
# 所以不能用 LIKE ANY (ARRAY['%qtfm.cn%'])，否则出现 "IndexError: list index out of range"。
_COMMERCIAL_RE = ["qtfm.cn", "qingting.fm", "ximalaya", "xmcdn", "lizhi", "ajmide"]


def _safe_source_clause(alias: str = "") -> str:
    """返回「排除商业聚合源」的 SQL 条件；alias 传 's.' 这类表别名。"""
    parts = []
    for pat in _COMMERCIAL_RE:
        rx = pat.replace(".", r"\.")  # 点号转义，避免被当成通配符
        parts.append(f"{alias}url_resolved ~ '{rx}' OR {alias}url ~ '{rx}'")
    return "NOT (" + " OR ".join(parts) + ")"


def _safe_mode(request: Request, safe: Optional[str] = None) -> bool:
    """safe=1 时启用安全源过滤。

    只用查询参数：HTTP 头（X-BR-Safe）会和共享缓存串号 ——
    CF/nginx 的缓存 key 只含 URL 不含请求头，带头请求会把过滤后的响应
    缓存到一个普通 URL 上，普通用户随后拿到少 1,263 台的列表（2026-11-07 实测）。
    前端 api-manager.js 已经统一给请求加 ?safe=1，头方式不再需要。
    """
    return safe is not None and str(safe).strip().lower() in ("1", "true", "yes")


@app.get("/api/v1/stations")
@_api_ttl_cache(ttl=60, skip_auth=True)
def list_stations(
    request: Request,
    country: Optional[str] = Query(None, description="国家代码，如 CN, JP"),
    state: Optional[str] = Query(None, description="州/省，如 California, 广东"),
    language: Optional[str] = Query(None, description="语言，如 chinese, english"),
    tag: Optional[str] = Query(None, description="标签关键词"),
    keyword: Optional[str] = Query(None, description="名称关键词搜索"),
    codec: Optional[str] = Query(None, description="编码格式，如 MP3, AAC"),
    status: Optional[str] = Query(None, description="状态过滤: online(在线), offline(离线), all(全部)"),
    limit: int = Query(50, ge=1, le=500, description="每页条数"),
    offset: int = Query(0, ge=0, description="偏移量"),
    sort: str = Query("clickcount", description="排序字段: clickcount, bitrate, votes, name, created_at, preference_match"),
    order: str = Query("desc", description="排序方向: asc, desc"),
    platform: Optional[str] = Query(None, description="客户端平台: ios/android/web（参与缓存 key）"),
    device_id: Optional[str] = Query(None, max_length=64,
                                    description="设备标识：未登录直购会员（设备级权益）用，传了即跳过共享缓存"),
    safe: Optional[str] = Query(None, description="安全源模式：1=过滤商业聚合源（iOS 包用）"),
):
    allowed_sort = {"clickcount", "bitrate", "votes", "name", "created_at", "preference_match"}
    if sort not in allowed_sort:
        raise HTTPException(400, f"不支持的排序字段: {sort}")
    if order not in ("asc", "desc"):
        raise HTTPException(400, "order 只能是 asc 或 desc")

    # ===== 方案A 全平台门控：非会员限制搜索深度（含 Android） =====
    # device_id：未登录直接购买（App Store 5.1.1(v)）的设备级会员也能解除限制
    access = entitlement.resolve_access(request, platform, device_id=device_id)
    vip_limited = access["enforced"] and not access["vip"]
    if vip_limited:
        free_cap = entitlement.FREE_LIMITS["search"]
        # 超出免费额度不再返回数据；total 仍返回，供前端展示"还有 N 个"
        limit = 0 if offset >= free_cap else min(limit, free_cap - offset)

    conditions = ["is_active = true"]
    params = []

    if country:
        conditions.append("countrycode = %s")
        params.append(country.upper())
    if state:
        # 省份别名展开：安徽 → Anhui OR Anhwei（历史拼写），避免漏电台
        state_condition = geo_regions.build_state_condition("state", country, state, params)
        if state_condition:
            conditions.append(state_condition)
    if language:
        conditions.append("language ILIKE %s")
        params.append(f"%{language}%")
    if tag:
        conditions.append("COALESCE(NULLIF(tags_enriched,''), tags) ILIKE %s")
        params.append(f"%{tag}%")
    if keyword:
        conditions.append(
            "(name ILIKE %s OR country ILIKE %s OR language ILIKE %s "
            "OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE %s OR codec ILIKE %s OR homepage ILIKE %s)"
        )
        k = f"%{keyword}%"
        params.extend([k, k, k, k, k, k])
    if codec:
        conditions.append("codec = %s")
        params.append(codec.upper())
    if _safe_mode(request, safe):
        conditions.append(_safe_source_clause())

    if status:
        if status == "online":
            conditions.append("lastcheckok = true AND delay_ms > 0")
        elif status == "offline":
            conditions.append("(lastcheckok = false OR delay_ms = 0)")

    where_clause = "WHERE " + " AND ".join(conditions) if conditions else ""

    conn = get_conn()
    try:
        # ============ 按用户喜好排序 ============
        if sort == "preference_match":
            token = request.headers.get("Authorization", "").replace("Bearer ", "")
            user_email = None
            if token:
                with conn.cursor() as cur:
                    # br_active_tokens 同时认 users.token 与 user_tokens（多设备）
                    cur.execute(
                        "SELECT u.email FROM br_active_tokens t "
                        "JOIN users u ON u.id = t.user_id WHERE t.token=%s",
                        (token,),
                    )
                    row = cur.fetchone()
                    if row:
                        user_email = row[0]
            if user_email:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        "SELECT * FROM user_preferences WHERE user_email = %s",
                        (user_email,),
                    )
                    prefs = cur.fetchone()
                if prefs:
                    # 偏好存在 → 用匹配分数排序
                    pt, pe, pp, ps = (prefs["preferred_audio_type"],
                                      prefs["preferred_energy"],
                                      prefs["preferred_pitch"],
                                      prefs["preferred_speech_ratio"])
                    audio_cond = "s.audio_type IS NOT NULL AND s.audio_energy IS NOT NULL"
                    if where_clause:
                        audio_where = where_clause + " AND " + audio_cond
                    else:
                        audio_where = "WHERE " + audio_cond

                    # 匹配分数：类型30 + 能量30 + 音调20 + 人声比例20 = 100
                    score_expr = """
                        (CASE WHEN s.audio_type = %s THEN 30 ELSE 0 END
                         + GREATEST(0, 30 - ABS(COALESCE(s.audio_energy, 0.5) - %s) * 100)
                         + GREATEST(0, 20 - ABS(COALESCE(s.audio_pitch, 2000) - %s) / 100)
                         + GREATEST(0, 20 - ABS(COALESCE(s.audio_speech_ratio, 0.3) - %s) * 100)
                        ) AS preference_score
                    """
                    score_params = [pt, pe, pp, ps]

                    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                        cur.execute(
                            f"SELECT count(*) as total FROM stations s {audio_where}",
                            params,
                        )
                        total = cur.fetchone()["total"]

                        query_sql = f"""
                            SELECT s.id, s.station_uuid, s.name, s.url, s.url_resolved,
                                   s.homepage, s.favicon, s.country, s.countrycode, s.state,
                                   s.language, s.languagecodes, s.tags, s.codec, s.bitrate,
                                   s.hls, s.votes, s.delay_ms, s.heat AS clickcount, s.clicktrend,
                                   s.stream_type, s.lastcheckok, s.lastchecktime,
                                   s.audio_speech_rate, s.audio_type,
                                   s.loudness_db, s.loudness_measured_at, s.gain_db,
                                   s.geo_lat, s.geo_long, s.created_at, s.updated_at,
                                   {score_expr}
                            FROM stations s
                            {audio_where}
                            ORDER BY preference_score DESC, s.heat DESC
                            LIMIT %s OFFSET %s
                        """
                        cur.execute(query_sql, params + score_params + [limit, offset])
                        rows = cur.fetchall()

                    data = _annotate_duplicate_display([dict(r) for r in rows])
                    return {
                        "total": total,
                        "limit": limit,
                        "offset": offset,
                        "count": len(data),
                        "data": data,
                        "sorted_by": "preference_match",
                        "vip_limited": vip_limited,
                        "free_limit": entitlement.FREE_LIMITS["search"] if vip_limited else None,
                    }

            # 无偏好 / 未登录 → 降级到默认点击量排序
            sort = "clickcount"

        order_clause = "heat DESC"
        if sort != "clickcount":
            order_clause = f"{sort} {'DESC' if order == 'desc' else 'ASC'}"

        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            count_sql = f"SELECT count(*) as total FROM stations {where_clause}"
            cur.execute(count_sql, params)
            total = cur.fetchone()["total"]

            query_sql = f"""
                SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
                       country, countrycode, state, language, languagecodes,
                       tags, codec, bitrate, hls, votes, delay_ms,
                       heat AS clickcount, clicktrend, stream_type,
                       lastcheckok, lastchecktime,
                       audio_speech_rate, audio_type,
                       loudness_db, loudness_measured_at, gain_db,
                       geo_lat, geo_long,
                       created_at, updated_at
                FROM stations
                {where_clause}
                ORDER BY {order_clause}
                LIMIT %s OFFSET %s
            """
            cur.execute(query_sql, params + [limit, offset])
            rows = cur.fetchall()

        return {
            "total": total,
            "limit": limit,
            "offset": offset,
            "count": len(rows),
            "data": _annotate_duplicate_display([dict(r) for r in rows]),
            "vip_limited": vip_limited,
            "free_limit": entitlement.FREE_LIMITS["search"] if vip_limited else None,
        }
    finally:
        conn.close()


_SIM_NAME_FILLER = {
    "fm", "am", "hd", "hd1", "hd2", "hd3", "live", "radio", "online", "stream",
    "the", "and", "for", "of", "in", "on", "24", "24h", "tv", "channel", "network",
    "station", "music", "audio", "sound", "web", "http", "https", "www",
}

# 1450：直连台（库内无记录）的 AI 简介不进 station_schedules（uuid 类型约束），
# 用一个进程内小缓存兜住重复播放，避免同一台每次打开都重算 AI。
_PSEUDO_DESC_CACHE = {}
# 2026-11-12：相似电台特征级缓存——同一批特征（uuid/url/name 三种入参形态归一后）
# 只查一次库，收敛重复冷查询；与 _api_ttl_cache 的入参级缓存互补。
_SIMILAR_FEAT_CACHE = {}
_SIMILAR_FEAT_TTL = 600
_SIMILAR_FEAT_MAX = 500
_PSEUDO_DESC_TTL = 7 * 86400
_PSEUDO_DESC_MAX = 500


def _similar_name_tokens(raw: str, max_tokens: int = 4) -> list:
    """台名词元（供直连台推荐用）：小写、去标点、滤掉台称通用词与纯数字。

    "Radio Swiss Jazz 88.5 FM" -> ['swiss', 'jazz']
    """
    try:
        s = re.sub(r"[^0-9a-zA-Z\u4e00-\u9fff]+", " ", str(raw or "")).strip().lower()
    except Exception:
        return []
    out = []
    for tok in s.split():
        if len(tok) < 3 or tok.isdigit() or tok in _SIM_NAME_FILLER:
            continue
        if tok not in out:
            out.append(tok)
        if len(out) >= max_tokens:
            break
    return out


@app.get("/api/v1/stations/similar")
@_api_ttl_cache(ttl=600)
def similar_stations(
    station_uuid: Optional[str] = Query(None, description="当前播放电台 UUID"),
    limit: int = Query(12, ge=1, le=30, description="返回条数"),
    station_url: Optional[str] = Query(None, description="直连电台的播放地址（uuid 查不到时按 URL 反查）"),
    name: Optional[str] = Query(None, description="电台名（库内无记录时用作匹配特征）"),
    tags: Optional[str] = Query(None, description="标签（库内无记录时的匹配特征）"),
    language: Optional[str] = Query(None, description="语言（库内无记录时的匹配特征）"),
    country: Optional[str] = Query(None, description="国家/地区（库内无记录时的匹配特征）"),
):
    """根据当前电台的标签/语言/国家，从数据库搜索相似电台（供播放页推荐）

    1450：直连台（direct-*，不在 stations 表里）也要有推荐——先用 URL 反查库内电台，
    查不到则用前端带来的 name/tags/language/country 现场构造特征参与匹配。
    """
    if not station_uuid and not station_url and not name:
        raise HTTPException(400, "station_uuid / station_url / name 至少提供一个")

    conn = get_conn()
    try:
        me = None
        if station_uuid:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT station_uuid, tags, tags_enriched, language, languagecodes, country, countrycode "
                    "FROM stations WHERE (station_uuid::text=%s OR id::text=%s) AND is_active=true",
                    (station_uuid, station_uuid),
                )
                me = cur.fetchone()

        # 1450：直连台 URL 反查（收藏/历史里的台多数仍在库内，只是播放时没带 uuid）
        if not me and station_url:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT station_uuid, tags, tags_enriched, language, languagecodes, country, countrycode "
                    "FROM stations WHERE (url=%s OR url_resolved=%s) AND is_active=true LIMIT 1",
                    (station_url, station_url),
                )
                me = cur.fetchone()

        # 解析当前电台特征（库内无记录 → 用前端元数据兜底）
        if me:
            tags_raw = me["tags_enriched"] or me["tags"] or ""
            lang_raw = me["language"] or ""
            langcodes_raw = me["languagecodes"] or ""
            cc_raw = me["countrycode"] or ""
            country_raw = me["country"] or ""
        else:
            tags_raw = tags or ""
            lang_raw = language or ""
            langcodes_raw = ""
            cc_raw = ""
            country_raw = country or ""

        my_tags = [t.strip().lower() for t in tags_raw.split(",") if t.strip()]
        my_langs = [l.strip().lower() for l in lang_raw.split(",") if l.strip()]
        my_langcodes = [c.strip().lower() for c in langcodes_raw.split(",") if c.strip()]
        country = (country_raw or "").strip().lower()
        countrycode = (cc_raw or "").strip().lower()

        # 1450：库内无记录时，台名词元也参与匹配（"Radio Swiss Jazz" → jazz/swiss 命中的台）
        name_patterns = []
        if not me:
            for tok in _similar_name_tokens(name or ""):
                if tok not in my_tags:
                    my_tags.append(tok)
                name_patterns.append(f"%{tok}%")

        if not (my_tags or my_langs or my_langcodes or countrycode or country):
            return {"total": 0, "limit": limit, "count": 0, "data": []}

        # 2026-11-12：特征级缓存——同一电台经 uuid / url / name 三种入参形态请求时，
        # 归一成同一份结果，收敛重复冷查询（配合启动预热，首屏直接命中）。
        _feat_key = (
            tuple(sorted(set(my_tags))),
            tuple(sorted(set(my_langs) | set(my_langcodes))),
            countrycode,
            country,
            limit,
        )
        _feat_hit = _SIMILAR_FEAT_CACHE.get(_feat_key)
        if _feat_hit and (time.time() - _feat_hit[0]) < _SIMILAR_FEAT_TTL:
            return _feat_hit[1]

        # 标签交集数量（tags_enriched 优先，兼容无该字段的旧数据）
        tag_hits_expr = """COALESCE((
            SELECT count(*) FROM unnest(
                string_to_array(COALESCE(NULLIF(s.tags_enriched,''), s.tags), ',')
            ) AS t(tag)
            WHERE lower(btrim(t.tag)) = ANY(%s)
        ), 0)"""

        # 语言/国家匹配（ILIKE ANY 传模式列表）
        lang_patterns = [f"%{l}%" for l in my_langs]
        code_patterns = [f"%{c}%" for c in my_langcodes]
        cc_patterns = [f"%{countrycode}%"] if countrycode else []  # 基于当前电台 countrycode
        country_patterns = [f"%{country}%"] if country else []

        match_cond = (
            f"{tag_hits_expr} > 0"
            f" OR lower(s.language) ILIKE ANY(%s)"
            f" OR lower(COALESCE(s.languagecodes,'')) ILIKE ANY(%s)"
            f" OR lower(s.countrycode) ILIKE ANY(%s)"
            f" OR lower(s.country) ILIKE ANY(%s)"
            f" OR lower(s.name) ILIKE ANY(%s)"
        )

        score_expr = (
            f"{tag_hits_expr} * 3"
            f" + CASE WHEN lower(s.language) ILIKE ANY(%s) THEN 2 ELSE 0 END"
            f" + CASE WHEN lower(COALESCE(s.languagecodes,'')) ILIKE ANY(%s) THEN 2 ELSE 0 END"
            f" + CASE WHEN lower(s.countrycode) ILIKE ANY(%s) THEN 1 ELSE 0 END"
            f" + CASE WHEN lower(s.country) ILIKE ANY(%s) THEN 1 ELSE 0 END"
            f" + CASE WHEN lower(s.name) ILIKE ANY(%s) THEN 2 ELSE 0 END"
        )

        # 注意：score_expr 出现在 SELECT 子句（WHERE 之前），
        # 参数占位符顺序必须按 SQL 中出现顺序排列：先 score 的 6 个，再排除项，再 WHERE 的 6 个，最后 limit
        score_params = [
            my_tags,       # tag_hits (score)
            lang_patterns, # language (score)
            code_patterns, # languagecodes (score)
            cc_patterns,   # countrycode (score)
            country_patterns,  # country (score)
            name_patterns,  # name (score) —— 1450：库内无记录时才非空
        ]
        where_params = [
            my_tags,       # tag_hits (WHERE)
            lang_patterns, # language (WHERE)
            code_patterns, # languagecodes (WHERE)
            cc_patterns,   # countrycode (WHERE)
            country_patterns,  # country (WHERE)
            name_patterns,  # name (WHERE) —— 1450
        ]

        # 1450：库内无记录（直连台）→ 按 URL 排除自身（库里没有它的 uuid）
        if me:
            exclude_clause = "s.station_uuid <> %s"
            exclude_params = [me["station_uuid"]]
        else:
            exclude_clause = "(s.url IS DISTINCT FROM %s AND COALESCE(s.url_resolved,'') IS DISTINCT FROM %s)"
            exclude_params = [station_url or "", station_url or ""]

        query_sql = f"""
            SELECT s.id, s.station_uuid, s.name, s.url, s.url_resolved,
                   s.homepage, s.favicon, s.country, s.countrycode, s.state,
                   s.language, s.languagecodes, s.tags, s.codec, s.bitrate,
                   s.hls, s.votes, s.delay_ms, s.heat AS clickcount, s.clicktrend,
                   s.stream_type, s.lastcheckok, s.lastchecktime,
                   s.loudness_db, s.loudness_measured_at, s.gain_db,
                   s.geo_lat, s.geo_long, s.created_at, s.updated_at,
                   {score_expr} AS sim_score
            FROM stations s
            WHERE s.is_active = true AND {exclude_clause}
              AND ({match_cond})
            ORDER BY sim_score DESC, s.heat DESC
            LIMIT %s
        """
        # 排除当前电台用真实 station_uuid（me 可能通过数字 id 匹配到），避免 uuid 类型转换错误
        params_sql = score_params + exclude_params + where_params + [limit]

        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(query_sql, params_sql)
            rows = cur.fetchall()

        data = [dict(r) for r in rows]
        for d in data:
            d.pop("sim_score", None)

        _result = {"total": len(data), "limit": limit, "count": len(data), "data": data}
        try:
            if len(_SIMILAR_FEAT_CACHE) >= _SIMILAR_FEAT_MAX:
                _SIMILAR_FEAT_CACHE.clear()
            _SIMILAR_FEAT_CACHE[_feat_key] = (time.time(), _result)
        except Exception:
            pass
        return _result
    except Exception as e:
        logger.warning("[stations/similar] 查询失败: %s", e)
        return {"total": 0, "limit": limit, "count": 0, "data": [], "error": str(e)}
    finally:
        conn.close()


# ============================================================
# 探索页 API — 国家列表、省份列表、筛选搜索
# ============================================================

@app.get("/api/v1/countries")
@_api_ttl_cache(ttl=60)
def list_countries(continent: Optional[str] = Query(None, description="大洲过滤: asia/europe/africa/north_america/south_america/oceania（003 磁贴墙）")):
    """返回有活跃电台的国家列表（含电台数）；可选按大洲过滤（003 探索页磁贴墙）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if continent:
                ccodes = list(_CONTINENT_COUNTRIES.get(continent.lower()) or [])
                if not ccodes:
                    return {"data": []}
                placeholders = ",".join(["%s"] * len(ccodes))
                # 2026-11-22：WHERE 用 UPPER(countrycode)，与 /continents 的 by_cc（大写键）口径一致；
                # GROUP BY UPPER 同时归并同码的大小写脏行（us/US 等），显示名取 MAX(country)
                cur.execute(f"""
                    SELECT UPPER(countrycode) AS countrycode,
                           MAX(country) AS country,
                           count(*) AS total
                    FROM stations WHERE is_active = true AND UPPER(countrycode) IN ({placeholders})
                    GROUP BY UPPER(countrycode)
                    ORDER BY total DESC
                """, ccodes)
            else:
                cur.execute("""
                    SELECT UPPER(countrycode) AS countrycode,
                           MAX(country) AS country,
                           count(*) AS total
                    FROM stations WHERE is_active = true AND countrycode IS NOT NULL AND UPPER(countrycode) NOT IN ('XX', 'AQ', 'UN')
                    GROUP BY UPPER(countrycode)
                    ORDER BY total DESC
                """)
            rows = cur.fetchall()
        return {"data": [dict(r) for r in rows]}
    finally:
        conn.close()


# ===== 003 探索页磁贴墙：大洲/语言/精选类型统计端点 =====
# 语言码 → 英文展示名（与前端 _LANG_LIST 的 code 口径同源；前端可用 i18n 原生名覆盖）
_LANG_NAMES = {
    "zh": "chinese", "en": "english", "ja": "japanese", "ko": "korean",
    "fr": "french", "de": "german", "es": "spanish", "pt": "portuguese",
    "it": "italian", "ru": "russian", "ar": "arabic", "hi": "hindi",
    "tr": "turkish", "id": "indonesian", "ms": "malay", "ta": "tamil",
    "te": "telugu", "bn": "bengali", "ur": "urdu", "fa": "persian",
    "th": "thai", "vi": "vietnamese", "pl": "polish", "nl": "dutch",
    "sv": "swedish", "no": "norwegian", "da": "danish", "fi": "finnish",
    "cs": "czech", "sk": "slovak", "uk": "ukrainian", "ro": "romanian",
    "hu": "hungarian", "el": "greek", "he": "hebrew", "pt-pt": "portuguese",
}


@app.get("/api/v1/continents")
@_api_ttl_cache(ttl=60)
def list_continents():
    """各大洲活跃电台数（003 探索页大洲磁贴数据；大洲映射静态零成本）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT UPPER(countrycode) AS countrycode, count(*) AS total
                FROM stations WHERE is_active = true AND countrycode IS NOT NULL AND countrycode != ''
                GROUP BY UPPER(countrycode)
            """)
            by_cc = {r["countrycode"]: r["total"] for r in cur.fetchall()}
            # 剔除不属于任何大洲的码（保持 tile 之和 = 各大洲国家磁贴之和的不变式）
            by_cc = {k: v for k, v in by_cc.items() if k in {c for cs in _CONTINENT_COUNTRIES.values() for c in cs}}
    finally:
        conn.close()
    data = []
    for name, ccodes in _CONTINENT_COUNTRIES.items():
        total = sum(by_cc.get(c, 0) for c in ccodes)
        data.append({"continent": name, "total": total})
    order = ["asia", "europe", "africa", "north_america", "south_america", "oceania"]
    data.sort(key=lambda d: order.index(d["continent"]) if d["continent"] in order else 99)
    return {"data": data}


@app.get("/api/v1/languages")
@_api_ttl_cache(ttl=3600)
def list_languages(limit: int = Query(15, ge=1, le=40, description="Top N 语言（003 磁贴墙语言组）")):
    """Top N 语言（按 languagecodes 拆分计数，003 探索页语言磁贴数据）

    languagecodes 形如 'zh,en'；只计 1-3 位纯字母 ISO 码，剔除脏数据。
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT LOWER(TRIM(lc)) AS code, count(*) AS total
                FROM stations, UNNEST(string_to_array(NULLIF(languagecodes, ''), ',')) AS lc
                WHERE is_active = true
                  AND TRIM(lc) ~ '^[a-z]{1,3}$'
                GROUP BY 1
                ORDER BY total DESC
                LIMIT %s
            """, (limit,))
            rows = cur.fetchall()
    finally:
        conn.close()
    return {"data": [
        {"code": r["code"], "name": _LANG_NAMES.get(r["code"], r["code"]), "total": r["total"]}
        for r in rows
    ]}


# 精选类型磁贴（003）：与 _CAT_PATTERNS 大分类对齐，直接复用其词表
_EXPLORE_TILE_CATS = ["music_all", "news", "sports", "talk", "religious", "entertainment"]
# 音乐流派细分（探索页音乐磁贴二级下钻）：流派小类与分类页音乐组同源；
# lossless 非标签类，按音质档筛选（_LOSSLESS_COND），端点内单独计算
_EXPLORE_MUSIC_GENRES = ["rock", "classical", "pop", "blues", "oldies", "instrumental", "jazz"]


@app.get("/api/v1/categories")
@_api_ttl_cache(ttl=3600)
def list_explore_categories():
    """精选类目电台数（003 探索页类型磁贴 + 音乐流派细分；tags_enriched 优先口径与 explore 一致）"""
    tags_col = "COALESCE(NULLIF(tags_enriched, ''), tags)"
    sums = []
    params = []
    for cat in _EXPLORE_TILE_CATS + _EXPLORE_MUSIC_GENRES:
        pats = _CAT_MAP.get(cat)
        if not pats:
            continue
        or_parts = [f"{tags_col} ILIKE %s" for _ in pats]
        sums.append(f"SUM(CASE WHEN {' OR '.join(or_parts)} THEN 1 ELSE 0 END) AS n_{cat}")
        params.extend([f"%{p}%" for p in pats])
    # 高清无损：音质档口径（非视频流 且 bitrate>=320 或 FLAC/ALAC/WAV），非标签模糊匹配
    sums.append(f"SUM(CASE WHEN {_LOSSLESS_COND} THEN 1 ELSE 0 END) AS n_lossless")
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"SELECT {', '.join(sums)} FROM stations WHERE is_active = true",
                params,
            )
            row = cur.fetchone()
    finally:
        conn.close()
    return {"data": [
        {"category": c, "total": int(row.get(f"n_{c}") or 0)}
        for c in _EXPLORE_TILE_CATS + _EXPLORE_MUSIC_GENRES + ["lossless"]
    ]}


@app.get("/api/v1/stations/nearby")
@_api_ttl_cache(ttl=600)
def list_nearby_stations(
    country: Optional[str] = Query(None, description="国家代码，如 CN"),
    state: Optional[str] = Query(None, description="州/省，如 Beijing / 广东"),
    limit: int = Query(120, ge=1, le=300, description="返回条数上限"),
    platform: Optional[str] = Query(None, description="客户端平台（仅参与缓存 key）"),
):
    """附近电台：按国家/省份浏览，**不受会员搜索深度门控限制**（1477）。

    与 /stations 的区别：
      1. 不走 entitlement 门控——首页「附近电台」是浏览入口而非搜索；
      2. 只出可播台（lastcheckok 且 delay_ms>0）——用户确认「附近」应只给能播的台，
         条数差异由前端副标题说明「仅显示可播电台」。
    排序：clickcount 降序（同为可播台时按热度）。
    """
    conditions = ["is_active = true", "lastcheckok = true AND delay_ms > 0"]
    params: list = []
    if country:
        conditions.append("countrycode = %s")
        params.append(country.upper())
    if state:
        state_condition = geo_regions.build_state_condition("state", country, state, params)
        if state_condition:
            conditions.append(state_condition)
    where_clause = "WHERE " + " AND ".join(conditions)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT count(*) AS total FROM stations " + where_clause, params
            )
            total = int(cur.fetchone()["total"] or 0)
            cur.execute(
                """SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
                          country, countrycode, state, language, languagecodes,
                          tags, codec, bitrate, hls, votes, delay_ms,
                          heat AS clickcount, clicktrend, stream_type,
                          lastcheckok, lastchecktime,
                          audio_speech_rate, audio_type,
                          loudness_db, loudness_measured_at, gain_db,
                          geo_lat, geo_long,
                          created_at, updated_at
                   FROM stations """ + where_clause
                + " ORDER BY heat DESC NULLS LAST"
                + " LIMIT %s",
                params + [limit],
            )
            rows = cur.fetchall()
    finally:
        conn.close()
    data = _annotate_duplicate_display([dict(r) for r in rows])
    return {"total": total, "limit": limit, "count": len(data), "data": data}


@app.get("/api/v1/states")
@_api_ttl_cache(ttl=3600)
def list_states(country: str = Query(..., description="国家代码，如 CN, US")):
    """返回指定国家的州/省列表（含电台数）

    同一省份的历史拼写会归并到规范名（Anhwei 并入 Anhui），
    非行政区取值（Others / CCTV / Music 等）会被过滤。
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT state, count(*) as total
                FROM stations
                WHERE countrycode = %s AND is_active = true AND state IS NOT NULL AND state != ''
                GROUP BY state
                ORDER BY count(*) DESC
            """, (country.upper(),))
            rows = cur.fetchall()
        merged = geo_regions.merge_state_rows(
            country, [(r["state"], r["total"]) for r in rows]
        )
        return {"data": [{"state": name, "total": total} for name, total in merged]}
    finally:
        conn.close()


# Category pattern mapping for explore endpoint
_CAT_PATTERNS = [
    ("news", ["news", "talk", "information", "current"]),
    ("talk", ["talk", "discussion", "interview"]),
    ("music_all", ["music", "pop", "rock", "jazz", "classical", "classic", "oldies", "electronic", "ambient", "country", "folk", "blues", "soul", "hip hop", "rap", "rnb", "dance", "house", "techno", "trance", "reggae", "metal", "punk", "latin", "reggaeton", "salsa", "merengue", "bachata", "cumbia", "tropical", "banda", "norteño", "ranchera", "mariachi", "grupera", "regional mexican", "ballads", "romantic", "hits", "top 40", "christmas", "instrumental", "piano", "opera", "world", "indie", "alternative"]),
    # 场景细分（用于分类页置顶场景组磁贴 / 搜索页下拉，点击量第一、延迟低第二）
    # 注意：场景 include 为整词匹配(见 _SCENE_WB_CATS)，词形必须给全 —— 复合词标签
    # (chillout/chillwave/chillsynth/chillhop/psychill/lovesongs/sleepingpill/seawaves)
    # 词边界不命中其内部子串，故需在词表显式列出。
    ("chill", ["chill", "chillout", "chill out", "lo-fi", "lo fi", "lofi", "chillwave", "chillsynth", "chillhop", "psychill", "study", "focus", "concentration"]),
    ("ambient", ["ambient", "atmospheric", "new age"]),
    ("romantic", ["romantic", "romance", "love songs", "lovesongs", "ballads"]),
    ("vacation", ["vacation", "tropical", "beach", "island", "caribbean", "summer", "travel"]),
    ("party", ["party", "club", "disco"]),
    ("holiday", ["christmas", "xmas", "holiday", "santa", "jingle", "seasonal"]),
    ("soft", ["soft", "easy listening", "soft rock", "quiet storm"]),
    ("meditation", ["meditation", "zen", "mindfulness", "yoga", "healing", "spiritual"]),
    ("whitenoise", ["white noise", "whitenoise", "white-noise", "nature", "rain", "ocean", "waves", "seawaves", "thunderstorm", "birdsong", "fireplace"]),
    # 音乐细分小类（用于分类页音乐组磁贴，点击量第一、延迟低第二）
    ("rock", ["rock", "hard rock", "metal", "punk", "alternative", "indie"]),
    ("classical", ["classical", "opera", "orchestra", "symphony", "baroque", "piano"]),
    ("pop", ["pop", "top 40", "hits", "dance", "charts"]),
    ("blues", ["blues", "soul", "rnb", "funk"]),
    ("oldies", ["oldies", "classic hits", "retro", "golden oldies", "vintage", "nostalgia", "60s", "70s", "80s"]),
    ("instrumental", ["instrumental", "elevator", "muzak", "lounge"]),
    ("jazz", ["jazz", "swing", "bebop", "smooth jazz", "fusion"]),
    ("relax", ["relax", "relaxing", "chill", "chillout", "ambient", "meditation", "new age", "calm", "easy listening", "nature"]),
    # 2026-09-06 收紧：sleep 词表移除 dream/night —— %dream% 会命中 "dream theater" 等乐队/流派名，
    # %night% 会命中 midnight/night club，导致摇滚台(DrGnu-Metallica 等)混入静夜安眠。真睡眠台
    # 均靠 sleep/sleeping/lullaby/hypnosis/white noise 命中，删除不损失有效台。
    # sleepingpill 是睡眠台标签常见复合词，词边界下需显式列出。
    ("sleep", ["sleep", "sleeping", "hypnosis", "lullaby", "sleepingpill", "white noise"]),
    ("economy", ["economy", "business", "finance"]),
    ("technology", ["technology", "tech", "science"]),
    ("culture", ["culture", "cultural", "arts"]),
    ("sports", ["sports", "sport"]),
    ("workout", ["workout", "fitness", "exercise", "gym", "running"]),
    ("entertainment", ["entertainment", "variety", "comedy"]),
    ("drama", ["opera", "drama", "traditional", "crosstalk", "xiangsheng", "comic", "performance", "peking opera", "traditional chinese", "stand-up", "monologue", "talk show"]),
    ("religious", ["religious", "religion", "christian", "gospel"]),
    ("kids", ["kids", "children", "child", "kid", "childrens", "kinder", "lullaby"]),
    ("general", ["general", "mixed"]),
]
_CAT_MAP = {c[0]: c[1] for c in _CAT_PATTERNS}

# ===== 音质类目（2026-09-19 新增）=====
# 与 _CAT_MAP 的「标签模糊匹配」不同，这类类目按音质字段筛选：分类页音乐组的
# 「高清无损」磁贴传的就是 category=lossless。口径严格镜像
# server/station_quality.py 的 quality_tier() == 'lossless'：
#   ① 排除视频流 codec（H.264/MP4/FLV/WEBM…，同 _VIDEO_HINTS），避免视频台被当音频标音质；
#   ② 非视频流中 bitrate >= 320 或 codec ∈ {FLAC, WAV, ALAC} → lossless。
# 注意 codec 为 NULL 时 !~* 返回 NULL，故必须 COALESCE 兜底。
_QUALITY_CATS = {"lossless"}
_LOSSLESS_COND = (
    "(COALESCE(codec, '') !~* 'H\\.?264|H264|AVC|FLV|WEBM|VP9|AV1|MP4|WMA|3GP')"
    " AND (bitrate >= 320 OR UPPER(COALESCE(codec, '')) ~ 'FLAC|ALAC|WAV')"
)

# ===== 场景分类（2026-09-06 新增，词边界匹配）=====
# _SCENE_WB_CATS：场景类目，include 用 PG 词边界正则 ~* '\m词\M' 匹配标签整词，
# 解决子串 ILIKE 的泛词误命中：rain→ukraine/bahrain、waves→airwaves、night→nightcore/midnight、
# spiritual→espiritual(西语基督教传教台)、soft→software、focus→focuses(句子标签) 等。
# 因词边界不命中复合词内部子串，词形已在 _CAT_PATTERNS 补齐
# (chillout/chillwave/chillsynth/chillhop/psychill/lovesongs/sleepingpill/seawaves)。
#
# 反向排除（保留子串 ILIKE，宽杀保底）：命中 include 后若标签还含激烈流派词，
# 视为不符合场景定义剔除。解决 DrGnu-Metallica 等摇滚/金属台混入静夜安眠的问题。
# 注意：排除词不能包含 "noise"（会误杀 white noise 白噪音台）。
# full（含 rock）用于 sleep/meditation/whitenoise —— 这些场景不允许任何摇滚；
# common（不含 rock）用于 chill/ambient/soft/romantic —— 保留 soft rock / dreamy 等轻柔摇滚。
# whitenoise 额外排除 hits —— 剔除 "ocean drive"/hits 这类仅靠地址词误入的主流电台。
_SCENE_WB_CATS = {"sleep", "meditation", "whitenoise", "chill", "ambient", "soft", "romantic"}
_SCENE_EXCLUDE_FULL = ["rock", "metal", "punk", "hardcore", "thrash", "screamo",
                       "grind", "hardstyle", "techno", "trance", "house", "dance",
                       "dubstep", "dnb", "jungle", "rave", "edm", "hip hop",
                       "hip-hop", "rap", "club", "disco"]
_SCENE_EXCLUDE_COMMON = [w for w in _SCENE_EXCLUDE_FULL if w != "rock"]
_CAT_EXCLUDE = {
    "sleep": _SCENE_EXCLUDE_FULL,
    "meditation": _SCENE_EXCLUDE_FULL,
    "whitenoise": _SCENE_EXCLUDE_FULL + ["hits"],
    "chill": _SCENE_EXCLUDE_COMMON,
    "ambient": _SCENE_EXCLUDE_COMMON,
    "soft": _SCENE_EXCLUDE_COMMON,
    "romantic": _SCENE_EXCLUDE_COMMON,
}


# ===== 儿童分类反向排除（2026-10-18 新增，App Store 审核风险项）=====
# kids 是 4+ 分级审核的重点关注面：命中儿童标签的电台若名称/标签同时含
# 成人/赌博类词，一律剔除（宽杀保底，宁可漏收、不可误放）。
# 注意词表避免过短子串（如 bet 会误杀 alphabet/betty），统一用完整词形。
_KIDS_EXCLUDE = [
    "porn", "xxx", "sexy", "sex", "adult", "18+", "erotic", "nsfw",
    "escort", "nude", "nudity", "strip", "fetish", "bdsm", "swinger", "horny",
    "playboy", "lingerie", "uncensored", "voyeur",
    "gambling", "casino", "betting", "poker", "roulette", "blackjack", "slot",
    "色情", "成人", "赌博", "博彩", "约炮", "裸聊", "援交", "一夜情",
]

# ===== 国家代码 → 大洲 映射 =====
_COUNTRY_CONTINENT = {
    # 亚洲 Asia
    "AF": "asia", "AM": "asia", "AZ": "asia", "BH": "asia", "BD": "asia",
    "BT": "asia", "BN": "asia", "KH": "asia", "CN": "asia", "CY": "asia",
    "GE": "asia", "HK": "asia", "IN": "asia", "ID": "asia", "IR": "asia", "IQ": "asia",
    "IL": "asia", "JP": "asia", "JO": "asia", "KZ": "asia", "KW": "asia",
    "KG": "asia", "LA": "asia", "LB": "asia", "MY": "asia", "MV": "asia",
    "MN": "asia", "MM": "asia", "MO": "asia", "NP": "asia", "KP": "asia", "OM": "asia",
    "PK": "asia", "PS": "asia", "PH": "asia", "QA": "asia", "SA": "asia",
    "SG": "asia", "KR": "asia", "LK": "asia", "SY": "asia", "TW": "asia",
    "TJ": "asia", "TH": "asia", "TL": "asia", "TR": "asia", "TM": "asia",
    "AE": "asia", "UZ": "asia", "VN": "asia", "YE": "asia",
    # 2026-11-22 补全：属地/领地归母国大洲（消除探索页大洲磁贴与各国之和的口径差）
    "IO": "asia",  # 英属印度洋领地
    # 欧洲 Europe
    "AL": "europe", "AD": "europe", "AT": "europe", "BY": "europe",
    "BE": "europe", "BA": "europe", "BG": "europe", "HR": "europe",
    "CZ": "europe", "DK": "europe", "EE": "europe", "FI": "europe",
    "FR": "europe", "DE": "europe", "HU": "europe",
    "IS": "europe", "IE": "europe", "LV": "europe",
    "LI": "europe", "LT": "europe", "LU": "europe", "MT": "europe",
    "MD": "europe", "MC": "europe", "ME": "europe", "NL": "europe",
    "MK": "europe", "NO": "europe", "PL": "europe", "PT": "europe",
    "RO": "europe", "RU": "europe", "SM": "europe", "RS": "europe",
    "SK": "europe", "SI": "europe", "ES": "europe", "SE": "europe",
    "CH": "europe", "UA": "europe", "GB": "europe", "VA": "europe", "XK": "europe",
    "AX": "europe", "FO": "europe", "GI": "europe", "GG": "europe", "IM": "europe", "JE": "europe",
    "GR": "europe", "IT": "europe",  # 补齐映射表遗漏的主权国家码
    "GP": "europe", "RE": "europe", "GF": "europe", "MQ": "europe", "YT": "europe",
    # 属地/领地归母国大洲：法罗/直布罗陀/格西/马恩/泽西/瓜德罗普/留尼汪/法属圭亚那/马提尼克/马约特
    # 非洲 Africa
    "DZ": "africa", "AO": "africa", "BJ": "africa", "BW": "africa",
    "BF": "africa", "BI": "africa", "CV": "africa", "CM": "africa",
    "CF": "africa", "TD": "africa", "KM": "africa", "CG": "africa",
    "CD": "africa", "CI": "africa", "DJ": "africa", "EG": "africa",
    "GQ": "africa", "ER": "africa", "SZ": "africa", "ET": "africa",
    "GA": "africa", "GM": "africa", "GH": "africa", "GN": "africa",
    "GW": "africa", "KE": "africa", "LS": "africa", "LR": "africa",
    "LY": "africa", "MG": "africa", "MW": "africa", "ML": "africa",
    "MR": "africa", "MU": "africa", "MA": "africa", "MZ": "africa",
    "NA": "africa", "NE": "africa", "NG": "africa", "RW": "africa",
    "ST": "africa", "SN": "africa", "SC": "africa", "SL": "africa",
    "SO": "africa", "ZA": "africa", "SS": "africa", "SD": "africa",
    "TZ": "africa", "TG": "africa", "TN": "africa", "UG": "africa",
    "EH": "africa", "ZM": "africa", "ZW": "africa",
    # 北美洲 North America
    "AG": "north_america", "BS": "north_america", "BB": "north_america",
    "BZ": "north_america", "CA": "north_america", "CR": "north_america",
    "CU": "north_america", "DM": "north_america", "DO": "north_america",
    "SV": "north_america", "GD": "north_america", "GT": "north_america",
    "HT": "north_america", "HN": "north_america", "JM": "north_america",
    "MX": "north_america", "NI": "north_america", "PA": "north_america",
    "KN": "north_america", "LC": "north_america", "VC": "north_america",
    "TT": "north_america", "US": "north_america", "GL": "north_america",
    "BM": "north_america", "KY": "north_america", "AW": "north_america",
    "CW": "north_america", "SX": "north_america", "PR": "north_america",
    "VI": "north_america", "PM": "north_america",
    "AI": "north_america", "MS": "north_america", "VG": "north_america",
    # 属地/领地归母洲：安圭拉/蒙特塞拉特/英属维尔京群岛（英属·加勒比）
    # 南美洲 South America
    "AR": "south_america", "BO": "south_america", "BR": "south_america",
    "CL": "south_america", "CO": "south_america", "EC": "south_america",
    "GY": "south_america", "PY": "south_america", "PE": "south_america",
    "SR": "south_america", "UY": "south_america", "VE": "south_america",
    "BQ": "south_america",  # 荷属加勒比（Bonaire/Sint Eustatius/Saba）
    # 大洋洲 Oceania
    "AU": "oceania", "FJ": "oceania", "KI": "oceania", "MH": "oceania",
    "FM": "oceania", "NR": "oceania", "NZ": "oceania", "PW": "oceania",
    "PG": "oceania", "WS": "oceania", "SB": "oceania", "TO": "oceania",
    "TV": "oceania", "VU": "oceania", "NC": "oceania", "PF": "oceania",
    "GU": "oceania", "AS": "oceania", "MP": "oceania", "CK": "oceania",
    "CC": "oceania", "CX": "oceania", "FK": "oceania", "NU": "oceania",
    "SH": "oceania", "TF": "oceania", "UM": "oceania", "WF": "oceania",
    # 属地/领地归母洲：科斯雷/圣诞岛/福克兰(南大西洋·英属)/纽埃/圣赫勒拿/法属南部领地/美属远海小岛/瓦利斯-富图纳
}
# 大洲 → 国家代码列表（支持前端直接按大洲筛选）
_CONTINENT_COUNTRIES = {}
for _cc, _cont in _COUNTRY_CONTINENT.items():
    _CONTINENT_COUNTRIES.setdefault(_cont, []).append(_cc)

# 2026-11-22：countrycode 大小写脏数据（fr/de/us/nl）统一归一到国家名再归洲，
# 与大洲磁贴统计口径对齐——小写码不再被 IN 查询漏掉，也不在国家磁贴里另立一行
_COUNTRY_CONTINENT_BY_NAME = {
    "fr": "europe", "de": "europe", "nl": "europe", "us": "north_america",
}


@app.get("/api/v1/explore")
@_api_ttl_cache(ttl=120)
def explore_stations(
    country: Optional[str] = Query(None, description="地区"),
    state: Optional[str] = Query(None, description="州/省"),
    category: Optional[str] = Query(None, description="分类: news/talk/music_all/流派(rock/jazz/...)/lossless(高清无损，按音质档筛选)"),
    language: Optional[str] = Query(None, description="语种: chinese/english/japanese/korean/french/german/spanish/portuguese/italian/russian/arabic"),
    continent: Optional[str] = Query(None, description="大洲: asia/europe/africa/north_america/south_america/oceania"),
    keyword: Optional[str] = Query(None, description="关键词"),
    sort: Optional[str] = Query("hot", description="排序: hot=点击量 / quality=点击量高+延迟低"),
    limit: int = Query(30, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """探索页筛选搜索 — 支持分类+大洲+地区+语种+关键词 组合查询"""
    conditions = ["is_active = true"]
    params = []

    if continent:
        ccountries = _CONTINENT_COUNTRIES.get(continent.lower())
        if ccountries:
            placeholders = ",".join(["%s"] * len(ccountries))
            conditions.append(f"countrycode IN ({placeholders})")
            params.extend(ccountries)
    if country:
        conditions.append("countrycode = %s")
        params.append(country.upper())
    if state:
        # 与 /stations 一致：按省份别名展开查询
        state_condition = geo_regions.build_state_condition("state", country, state, params)
        if state_condition:
            conditions.append(state_condition)
    if keyword:
        conditions.append("(name ILIKE %s OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE %s)")
        k = f"%{keyword}%"
        params.extend([k, k])

    # 语种筛选：前端传语言名称，映射到 languagecodes 字段
    _LANG_CODE_MAP = {
        "chinese": "zh",
        "english": "en",
        "japanese": "ja",
        "korean": "ko",
        "french": "fr",
        "german": "de",
        "spanish": "es",
        "portuguese": "pt",
        "italian": "it",
        "russian": "ru",
        "arabic": "ar",
        "persian": "fa",
        "vietnamese": "vi",
        "thai": "th",
    }
    if language:
        lc = _LANG_CODE_MAP.get(language.lower())
        if lc:
            conditions.append("(LOWER(languagecodes) = %s OR LOWER(languagecodes) LIKE %s)")
            params.extend([lc, f"{lc},%"])
        else:
            # 直接按传入值模糊匹配
            conditions.append("(LOWER(languagecodes) ILIKE %s OR LOWER(language) ILIKE %s)")
            k = f"%{language}%"
            params.extend([k, k])

    if category in _QUALITY_CATS:
        # 音质类目：走音质条件，不走标签匹配（category=lossless 在 _CAT_MAP 中无条目，
        # 若落到下方分支会被当成标签 ILIKE '%lossless%'，几乎查不到电台）
        conditions.append(_LOSSLESS_COND)
    elif category:
        patterns = _CAT_MAP.get(category)
        if patterns:
            or_clauses = []
            tags_col = "COALESCE(NULLIF(tags_enriched,''), tags)"
            # 场景类目整词边界匹配，避免 rain→ukraine / soft→software 等子串误命中；其余保持 ILIKE
            wb = category in _SCENE_WB_CATS
            for pat in patterns:
                if wb:
                    or_clauses.append(tags_col + " ~* %s")
                    params.append("\\m" + pat + "\\M")
                else:
                    or_clauses.append(tags_col + " ILIKE %s")
                    params.append(f"%{pat}%")
            conditions.append(f"({' OR '.join(or_clauses)})")
            # 场景分类反向排除：命中后若还带激烈流派标签(rock/metal/dance 等)，剔除
            excl = _CAT_EXCLUDE.get(category)
            if excl:
                not_clauses = []
                for w in excl:
                    not_clauses.append(tags_col + " ILIKE %s")
                    params.append(f"%{w}%")
                conditions.append(f"(NOT ({' OR '.join(not_clauses)}))")
            # 儿童分类硬过滤（App Store 审核）：名称/标签任一命中成人/赌博词即剔除。
            # 两列都做 COALESCE 兜底，避免 NULL 参与 NOT ILIKE 造成整行被误剔除。
            if category == "kids":
                _tags_col_kid = "COALESCE(NULLIF(tags_enriched,''), tags, '')"
                kid_not = []
                for w in _KIDS_EXCLUDE:
                    kid_not.append(f"(name NOT ILIKE %s AND {_tags_col_kid} NOT ILIKE %s)")
                    params.extend([f"%{w}%", f"%{w}%"])
                conditions.append(f"({' AND '.join(kid_not)})")
        else:
            conditions.append("COALESCE(NULLIF(tags_enriched,''), tags) ILIKE %s")
            params.append(f"%{category}%")

    where = "WHERE " + " AND ".join(conditions)
    p = params if params else None

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"SELECT count(*) as total FROM stations {where}", p)
            total = cur.fetchone()["total"]

            # 排序：quality=点击量高+延迟低（点击量为第一顺序，延迟低为第二顺序）
            if sort == "quality":
                order_clause = """
                    ORDER BY heat DESC NULLS LAST,
                             CASE WHEN delay_ms > 0 THEN delay_ms ELSE 1e9 END ASC
                """
            else:
                order_clause = "ORDER BY heat DESC NULLS LAST"

            cur.execute(f"""
                SELECT id, station_uuid, name, url, url_resolved, favicon,
                       country, countrycode, state, language, languagecodes,
                       tags, codec, bitrate, delay_ms, heat AS clickcount,
                       lastcheckok, lastchecktime,
                       audio_speech_rate, audio_type
                FROM stations {where}
                {order_clause}
                LIMIT %s OFFSET %s
            """, (params or []) + [limit, offset])
            rows = [dict(r) for r in cur.fetchall()]
            # P1-⑤ 重名归一：跨国重名加国家后缀、同国同名只留最优（读路径）
            rows = _annotate_duplicate_display(rows)

        return {
            "total": total,
            "limit": limit,
            "offset": offset,
            "count": len(rows),
            "data": rows,
        }
    finally:
        conn.close()


@app.get("/api/v1/stations/top")
@_api_ttl_cache(ttl=300)
def top_stations(
    request: Request,
    country: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=100),
    safe: Optional[str] = Query(None, description="安全源模式：1=过滤商业聚合源"),
):
    """全球热播 TOP：按近 7 天播放时长排序（原 generate_stations_top.py 逻辑，改为动态查询）。

    热度展示口径（2026-12-05 用户指定）：卡片上的热度统一取生成列 s.heat
    （= clickcount 外部基线 + local_clicks 本站会话），与其他栏目一致 ——
    同一个电台在哪儿都显示同一个数字，不因栏目而变。
    排序仍按 total_duration（近 7 天播放总时长，衡量收听深度），
    「排序看时长、展示看总热度」是两件事，故不共用一个指标。
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            sql = """
                SELECT s.id,
                       s.name, s.url, s.url_resolved, s.favicon,
                       s.country, s.countrycode, s.state,
                       s.language, s.languagecodes,
                       s.tags, s.codec, s.bitrate,
                       s.delay_ms, s.lastcheckok, s.lastchecktime,
                       s.audio_speech_rate, s.audio_type,
                       s.heat AS clickcount,
                       COALESCE(SUM(d.duration), 0) AS total_duration,
                       COUNT(*) AS play_count
                FROM (
                    SELECT station_id, duration FROM listening_anon_log
                    WHERE played_at > NOW() - INTERVAL '7 days'
                    UNION ALL
                    SELECT station_id, duration FROM user_history
                    WHERE played_at > NOW() - INTERVAL '7 days'
                ) d
                JOIN stations s ON d.station_id = s.id
                WHERE s.is_active = true
            """
            params = []
            if request is not None and _safe_mode(request, safe):
                sql += " AND " + _safe_source_clause("s.")
            if country:
                sql += " AND s.countrycode = %s"
                params.append(country.upper())
            sql += """
                GROUP BY s.id, s.name, s.url, s.url_resolved, s.favicon,
                         s.country, s.countrycode, s.state,
                         s.language, s.languagecodes,
                         s.tags, s.codec, s.bitrate,
                         s.delay_ms, s.lastcheckok, s.lastchecktime,
                         s.audio_speech_rate, s.audio_type,
                         s.heat
                ORDER BY total_duration DESC
                LIMIT %s
            """
            params.append(limit)
            cur.execute(sql, params)
            rows = cur.fetchall()
        stations = []
        for r in rows:
            d = dict(r)
            d['id'] = str(d['id']) if d.get('id') else None
            d['total_duration'] = d['total_duration'] or 0
            d['play_count'] = d['play_count'] or 0
            if isinstance(d.get('lastchecktime'), datetime):
                d['lastchecktime'] = d['lastchecktime'].isoformat()
            stations.append(d)
        # P1-⑤ 重名归一：跨国重名加国家后缀、同国同名只留最优（读路径）
        stations = _annotate_duplicate_display(stations)
        return {"count": len(stations), "data": stations}
    finally:
        conn.close()


@app.get("/api/v1/stations/builtin")
def builtin_stations():
    """返回按语种分类的备用电台列表（英语40+热门语种各20）"""
    builtin_fp = Path("/var/www/breezeradio/www/builtin_stations.json")
    if builtin_fp.exists():
        return json.loads(builtin_fp.read_text(encoding="utf-8"))
    # 文件不存在时实时查询
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM stations "
                "WHERE is_active = true AND lastcheckok = true AND heat > 0 "
                "ORDER BY heat DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC "
                "LIMIT 200"
            )
            rows = cur.fetchall()
        return {"count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.get("/api/v1/stations/new")
@_api_ttl_cache(ttl=300)
def new_stations(
    request: Request,
    limit: int = Query(12, ge=1, le=50, description="每页条数"),
    offset: int = Query(0, ge=0, description="偏移量"),
    safe: Optional[str] = Query(None, description="安全源模式：1=过滤商业聚合源"),
):
    """最近24小时内入库的新电台（按创建时间倒序，分页）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            _extra = (" AND " + _safe_source_clause()) if (request is not None and _safe_mode(request, safe)) else ""
            cur.execute(
                "SELECT COUNT(*) AS total FROM stations "
                "WHERE is_active = true AND created_at >= NOW() - INTERVAL '24 hours'" + _extra
            )
            total = cur.fetchone()["total"]
            cur.execute(
                "SELECT * FROM stations WHERE is_active = true "
                "AND created_at >= NOW() - INTERVAL '24 hours'" + _extra +
                " ORDER BY created_at DESC LIMIT %s OFFSET %s",
                (limit, offset),
            )
            rows = cur.fetchall()
        return {
            "count": len(rows),
            "total": total,
            "limit": limit,
            "offset": offset,
            "data": [dict(r) for r in rows],
        }
    finally:
        conn.close()


@app.get("/api/v1/admin/regenerate-builtin")
def regenerate_builtin_stations():
    """手动触发重新生成 builtin_stations.json（通过 API 调用）"""
    import subprocess
    import sys
    
    script_path = "/home/ubuntu/radio/backend/generate_builtin_stations.py"
    try:
        result = subprocess.run(
            [sys.executable, script_path],
            capture_output=True,
            text=True,
            timeout=60
        )
        if result.returncode == 0:
            return {"status": "success", "message": "已重新生成", "log": result.stdout}
        else:
            return {"status": "error", "message": "生成失败", "log": result.stderr}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.get("/api/v1/stations/{station_id}")
def get_station(station_id: str):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_id,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "电台不存在")
            return dict(row)
    finally:
        conn.close()


@app.get("/api/v1/stats")
@_api_ttl_cache(ttl=60)
def stats():
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT count(*) as total_stations FROM stations")
            total = cur.fetchone()["total_stations"]
            cur.execute("SELECT count(*) as active_stations FROM stations WHERE is_active = true")
            active = cur.fetchone()["active_stations"]
            cur.execute("SELECT count(*) as new_today FROM stations WHERE is_active = true AND created_at >= CURRENT_DATE")
            new_today = cur.fetchone()["new_today"]
            cur.execute("SELECT count(*) as connectivity_tested FROM stations WHERE lastchecktime IS NOT NULL")
            connectivity_tested = cur.fetchone()["connectivity_tested"]
            cur.execute("SELECT count(*) as loudness_tested FROM stations WHERE loudness_measured_at IS NOT NULL")
            loudness_tested = cur.fetchone()["loudness_tested"]
            cur.execute("SELECT count(*) as content_analyzed FROM stations WHERE audio_analyzed_at IS NOT NULL")
            content_analyzed = cur.fetchone()["content_analyzed"]
            cur.execute("SELECT count(DISTINCT countrycode) as total_countries FROM stations")
            countries = cur.fetchone()["total_countries"]
            cur.execute("SELECT count(DISTINCT language) as total_languages FROM stations")
            languages = cur.fetchone()["total_languages"]
            cur.execute("SELECT count(*) as online FROM stations WHERE lastcheckok = true")
            online = cur.fetchone()["online"]
            cur.execute("""
                SELECT countrycode, country, count(*) as cnt
                FROM stations GROUP BY countrycode, country
                ORDER BY cnt DESC LIMIT 10
            """)
            top_countries = [dict(r) for r in cur.fetchall()]
            # 语速分位数（P40/P70）：基于全量语音类电台（speech/mixed 且有语速数据）
            # 前端据此动态分档：<P40 慢速 / P40~P70 中速 / >P70 快速
            cur.execute("""
                SELECT
                    ROUND(PERCENTILE_CONT(0.40) WITHIN GROUP (ORDER BY audio_speech_rate)::numeric, 1) AS p40,
                    ROUND(PERCENTILE_CONT(0.70) WITHIN GROUP (ORDER BY audio_speech_rate)::numeric, 1) AS p70
                FROM stations
                WHERE audio_type IN ('speech', 'mixed')
                  AND audio_speech_rate IS NOT NULL
            """)
            p = cur.fetchone()
            speech_rate_p40 = float(p["p40"]) if p and p["p40"] is not None else None
            speech_rate_p70 = float(p["p70"]) if p and p["p70"] is not None else None
        return {
            "total_stations": total,
            "active_stations": active,
            "new_today": new_today,
            "connectivity_tested": connectivity_tested,
            "loudness_tested": loudness_tested,
            "content_analyzed": content_analyzed,
            "total_countries": countries,
            "total_languages": languages,
            "online_stations": online,
            "top_countries": top_countries,
            "speech_rate_p40": speech_rate_p40,
            "speech_rate_p70": speech_rate_p70,
            "ai_available": ai_service.available(),
            "ai_providers": ai_service.provider_names() if ai_service.available() else [],
        }
    finally:
        conn.close()


# ============================================================
# API v1 -- AI 语义搜索 & 电台简介 & AI 推荐
# ============================================================

def _fetch_candidates(limit: int = 30, lang: str = None) -> list[dict]:
    """获取候选电台列表（高热度 + 低延迟）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if lang:
                cur.execute(
                    """SELECT id, station_uuid, name, country, countrycode, language,
                              tags, codec, bitrate, heat AS clickcount, delay_ms
                       FROM stations
                       WHERE language ILIKE %s AND delay_ms > 0
                       ORDER BY heat DESC, delay_ms ASC
                       LIMIT %s""",
                    (f"%{lang.lower()}%", limit),
                )
            else:
                cur.execute(
                    """SELECT id, station_uuid, name, country, countrycode, language,
                              tags, codec, bitrate, heat AS clickcount, delay_ms
                       FROM stations
                       WHERE delay_ms > 0
                       ORDER BY heat DESC, delay_ms ASC
                       LIMIT %s""",
                    (limit,),
                )
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


def _fallback_ilike_search(q: str, limit: int) -> dict:
    """ILiKE 降级搜索 -- 按原文模糊匹配"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            k = f"%{q}%"
            cur.execute(
                """SELECT id, station_uuid, name, country, countrycode, language, tags, codec,
                          bitrate, heat AS clickcount, delay_ms, url, url_resolved, favicon
                   FROM stations
                   WHERE (name ILIKE %s OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE %s OR language ILIKE %s)
                     AND delay_ms > 0
                   ORDER BY heat DESC LIMIT %s""",
                (k, k, k, limit),
            )
            rows = cur.fetchall()
        return {
            "query": q,
            "count": len(rows),
            "data": [dict(r) for r in rows],
            "source": "fallback",
        }
    finally:
        conn.close()


def _attach_station_fields(items: list[dict]) -> list[dict]:
    """给语义检索结果补上播放必需字段。

    向量库表里只有 name/language/tags/ai_description/embedding，
    没有 url_resolved/url。而前端卡片是拿 url 拼 data-url 的
    （station-renderer 的 resolveStreamUrl），缺了就会出现
    「搜索结果看着正常、点了播不出声」。
    """
    ids = [it.get("id") for it in items if it.get("id") is not None]
    if not ids:
        return items

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT id, station_uuid, name, country, countrycode, language, tags,
                          codec, bitrate, heat AS clickcount, delay_ms, url, url_resolved,
                          favicon, homepage
                   FROM stations WHERE id = ANY(%s)""",
                (ids,),
            )
            by_id = {r["id"]: dict(r) for r in cur.fetchall()}
    finally:
        conn.close()

    out = []
    for it in items:
        st = by_id.get(it.get("id"))
        if not st:
            out.append(it)
            continue
        merged = dict(st)
        # 语义内核产出的字段（similarity / ai_reason / ai_description）优先
        for k, v in it.items():
            if v is not None:
                merged[k] = v
        out.append(merged)
    return out


@app.get("/api/v1/ai/search")
def ai_search(request: Request, q: str = Query(..., min_length=1, description="自然语言搜索词"),
              limit: int = Query(50, ge=1, le=200),
              platform: Optional[str] = Query(None, description="客户端平台: ios/android/web"),
              device_id: str = Query(None, max_length=64)):
    """老客户端兼容端点 —— 已发布的 App 仍然在调用这个地址。

    历史：这里原本是「AI 提关键词 → ILIKE 模糊匹配」。
    1078 起语义内核上线时把端点整个删掉了，导致线上旧版本 App 直接 404，
    表现就是「大白话搜索失效」。地址和响应结构（data/source）必须保持不变，
    内核换成 semantic_search，老客户端反而能拿到更好的结果。
    """
    access = entitlement.resolve_access(request, platform, device_id=device_id)
    quota = entitlement.check_and_consume_ai_quota(access, device_id)
    if not quota.get("allowed"):
        raise HTTPException(402, detail={
            "code": "AI_QUOTA_EXCEEDED",
            "message": quota.get("message", "AI 次数已用完"),
            "remaining": quota.get("remaining", 0),
        })

    # 老客户端默认 limit=50、上限 200；精排 24 条足够，再大只会拖慢还稀释相关度
    cap = min(limit, 30)

    if semantic_search is None:
        logger.warning("[ai/search] semantic_search 模块不可用，降级到 ILIKE 搜索")
        return _fallback_ilike_search(q, cap)

    try:
        result = semantic_search.search(q, limit=cap, use_rerank=True)
    except Exception as e:
        logger.exception(f"[ai/search] 语义检索失败，降级 ILIKE: {e}")
        return _fallback_ilike_search(q, cap)

    data = _attach_station_fields(result.get("data") or [])
    result["data"] = data
    result["count"] = len(data)
    logger.info(f"[ai/search] q={q!r} source={result.get('source')} count={len(data)}")
    return result


@app.get("/api/v1/ai/semantic-search")
def ai_semantic_search(request: Request,
                       q: str = Query(..., min_length=1, description="大白话搜索词，如：半夜听不吵能睡着的台"),
                       limit: int = Query(10, ge=1, le=30),
                       rerank: int = Query(1, ge=0, le=1, description="1=大模型精排(准但慢约1s)，0=只用向量序(快)"),
                       platform: Optional[str] = Query(None, description="客户端平台: ios/android/web"),
                       device_id: str = Query(None, max_length=64)):
    """语义搜索 —— pgvector 向量召回 + 大模型精排

    与 /api/v1/ai/search 的区别：
        /ai/search    AI 提关键词 → ILIKE 模糊匹配（只能搜标准词，标签里没有就搜不到）
        /semantic-search  BGE-M3 向量召回 → 大模型精排（能听懂"半夜听不吵能睡着的台"这种大白话）

    返回里带 intent（意图解析结果）与 timings（各阶段耗时），
    前端可以把 intent.semantic_core 展示成"搜的是：xxx"，并支持用户改词重搜。

    门控与 /ai/search 保持一致（方案 A：非会员 402）。
    """
    access = entitlement.resolve_access(request, platform, device_id=device_id)
    quota = entitlement.check_and_consume_ai_quota(access, device_id)
    if not quota.get("allowed"):
        raise HTTPException(402, detail={
            "code": "AI_QUOTA_EXCEEDED",
            "message": quota.get("message", "AI 次数已用完"),
            "remaining": quota.get("remaining", 0),
        })

    if semantic_search is None:
        # 向量依赖不可用 → 退回原来的 ILIKE 搜索，保证接口不 500
        logger.warning("semantic_search 模块不可用，降级到 ILIKE 搜索")
        return _fallback_ilike_search(q, limit)

    try:
        result = semantic_search.search(q, limit=limit, use_rerank=bool(rerank))
    except Exception as e:
        logger.exception(f"[semantic-search] 检索失败，降级 ILIKE: {e}")
        return _fallback_ilike_search(q, limit)

    data = _attach_station_fields(result.get("data") or [])
    result["data"] = data
    result["count"] = len(data)

    logger.info(
        f"[semantic-search] q={q!r} source={result.get('source')} "
        f"count={len(data)} timings={result.get('timings')}"
    )
    return result


MAX_AUDIO_BYTES = int(os.getenv("BR_ASR_MAX_BYTES", str(1024 * 1024)))  # 1MB 上限


@app.post("/api/v1/ai/transcribe")
def ai_transcribe(request: Request,
                  file: UploadFile = File(...),
                  platform: Optional[str] = Query(None, description="客户端平台: ios/android/web"),
                  device_id: str = Query(None, max_length=64)):
    """语音转写 —— App 内录音上传，转成搜索词。

    设计约束：
      - VIP only（与 AI 搜索保持一致）
      - 只做逐字转写，不翻译/不改写（提示词约束在 provider 侧，这里不再处理）
      - 音频只在内存里转写，不落盘、不留存
      - 听不清/静音 → 返回空字符串 text，由前端提示重说

    前端流程：录音 ≤30s → 上传 → 拿到 text → 填入输入框 → 走 AI 搜索。
    """
    access = entitlement.resolve_access(request, platform, device_id=device_id)
    entitlement.require_vip(access, "AI 语音搜索")

    if transcribe_service is None:
        raise HTTPException(503, detail={
            "code": "ASR_UNAVAILABLE",
            "message": "语音识别暂不可用",
        })

    try:
        data = file.file.read()
    except Exception as e:
        raise HTTPException(400, detail={"code": "BAD_AUDIO", "message": f"读取音频失败: {e}"})

    if not data:
        raise HTTPException(400, detail={"code": "EMPTY_AUDIO", "message": "没有收到音频"})
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, detail={
            "code": "AUDIO_TOO_LARGE",
            "message": f"音频超过 {MAX_AUDIO_BYTES // 1024}KB 限制",
        })

    try:
        result = transcribe_service.transcribe(
            data,
            filename=file.filename or "audio.wav",
            content_type=file.content_type or "audio/wav",
        )
    except transcribe_service.TranscribeError as e:
        logger.warning(f"[transcribe] {e.code}: {e}")
        raise HTTPException(e.status, detail={"code": e.code, "message": str(e)})
    except Exception as e:
        logger.exception(f"[transcribe] 未预期异常: {e}")
        raise HTTPException(502, detail={"code": "TRANSCRIBE_FAILED", "message": "语音识别失败"})

    logger.info(
        f"[transcribe] provider={result.get('provider')} bytes={len(data)} "
        f"text={result.get('text', '')[:40]!r}"
    )
    return result


@app.get("/api/v1/ping")
def ping():
    """极轻量连通检测，仅返回 ok"""
    return {"ok": True}


@app.get("/api/v1/discovery")
def get_discovery_data():
    """返回全球/World 页面的话题分类数据（由 cron 预生成）"""
    import json, os
    data_path = '/var/www/breezeradio/discovery_data.json'
    if not os.path.exists(data_path):
        return {"error": "discovery data not ready"}
    with open(data_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    return data


_PLAYLISTS_CC_CACHE = {"key": None, "ts": 0.0, "data": None}
# 场景歌单热度门槛（2026-12-05）：该栏目点击量普遍偏低（前 12 张里 >=50 的仅 0~3 张，
# 中位数 6），全量下发会让首屏满屏「2/4/9」这类个位数。故只注入 >= 该值的 clickcount，
# 其余保持无该字段——前端 _buildRecommendCard 的 `clickcount > 0` 判断自然跳过。
# 与 www/playlists_data.js（APK 内嵌兜底数据）使用同一门槛，保证「秒开」与
# 「API 刷新后」表现一致，不会闪变。
_PLAYLISTS_HEAT_MIN = 50
_PLAYLISTS_CC_TTL = 1800  # 30 分钟：端点无认证、无鉴权，避免每次请求都查库


@app.get("/api/v1/playlists")
def get_playlists_data():
    """返回场景歌单数据（由 cron 预先生成），并注入热度 clickcount。

    背景（2026-12-05）：静态 playlists.json 由 cron 生成，字段里没有 clickcount，
    导致首页「场景歌单」栏方卡全都没有热度（库内有值，只是没下发）。
    前端 station-data.js 启动 3s 后会调用本端点覆盖 window.PLAYLISTS_DATA，
    因此**只改静态文件无效**，必须在此注入。
    """
    import json, os, time
    data_path = '/var/www/breezeradio/static/playlists.json'
    if not os.path.exists(data_path):
        return {"error": "playlists data not ready", "playlists": []}
    try:
        st = os.stat(data_path)
        cache_key = (st.st_mtime, st.st_size)
    except Exception:
        cache_key = None
    now = time.time()
    if (cache_key is not None and _PLAYLISTS_CC_CACHE["key"] == cache_key
            and now - _PLAYLISTS_CC_CACHE["ts"] < _PLAYLISTS_CC_TTL):
        return _PLAYLISTS_CC_CACHE["data"]

    with open(data_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    # 批量取 clickcount（一次查询），只注入达标的台
    try:
        ids = []
        for pl in data.get("playlists") or []:
            for s in pl.get("stations") or []:
                try:
                    sid = int(s.get("id"))
                except (TypeError, ValueError):
                    continue
                ids.append(sid)
        if ids:
            conn = get_conn()
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT id, heat AS clickcount FROM stations WHERE id = ANY(%s)", (ids,)
                    )
                    rows = cur.fetchall()
            finally:
                conn.close()
            cc = {int(r[0]): int(r[1] or 0) for r in rows}
            for pl in data.get("playlists") or []:
                for s in pl.get("stations") or []:
                    try:
                        sid = int(s.get("id"))
                    except (TypeError, ValueError):
                        continue
                    v = cc.get(sid, 0)
                    if v >= _PLAYLISTS_HEAT_MIN:
                        s["clickcount"] = v
                    else:
                        s.pop("clickcount", None)
            data["clickcount_min"] = _PLAYLISTS_HEAT_MIN
    except Exception as e:
        # 热度注入失败不影响歌单主体可用性（降级为无热度，与旧行为一致）
        logger.warning(f"[playlists] 注入 clickcount 失败，降级返回无热度数据: {e}")

    _PLAYLISTS_CC_CACHE.update({"key": cache_key, "ts": now, "data": data})
    return data


# ============================================================
# 中国法定节假日状态接口（首页场景时间表切换用）
# 数据源: /var/www/breezeradio/holidays.json（可每年更新）
#         缺省回退到内置 2026 年表（国务院办公厅 2025-11-04 印发）
# 规则: 法定放假日 → weekend 时间表；调休补班的周六日 → weekday 时间表；其余按星期。
# ============================================================
_CN_HOLIDAY_DEFAULT = {
    "holidays": [
        "2026-01-01", "2026-01-02", "2026-01-03",  # 元旦
        "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19",  # 春节
        "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
        "2026-04-04", "2026-04-05", "2026-04-06",  # 清明
        "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",  # 劳动节
        "2026-06-19", "2026-06-20", "2026-06-21",  # 端午
        "2026-09-25", "2026-09-26", "2026-09-27",  # 中秋
        "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04",  # 国庆
        "2026-10-05", "2026-10-06", "2026-10-07",
    ],
    "makeup_workdays": [
        "2026-01-04", "2026-02-14", "2026-02-28",  # 元旦/春节补班
        "2026-05-09",                              # 劳动节补班
        "2026-09-20", "2026-10-10",                # 国庆补班
    ],
}

_CN_HOLIDAY_CACHE = None  # (cache_date, cfg)


def _get_cn_holiday_table(date_str):
    """读取 holidays.json（存在则合并覆盖默认），每天最多重载一次"""
    global _CN_HOLIDAY_CACHE
    if _CN_HOLIDAY_CACHE and _CN_HOLIDAY_CACHE[0] == date_str:
        return _CN_HOLIDAY_CACHE[1]
    cfg = {
        'holidays': set(_CN_HOLIDAY_DEFAULT['holidays']),
        'makeup_workdays': set(_CN_HOLIDAY_DEFAULT['makeup_workdays']),
    }
    try:
        p = '/var/www/breezeradio/holidays.json'
        if os.path.exists(p):
            with open(p, 'r', encoding='utf-8') as f:
                ext = json.load(f)
            if isinstance(ext, dict):
                if isinstance(ext.get('holidays'), list):
                    cfg['holidays'] = set(str(x) for x in ext['holidays'])
                if isinstance(ext.get('makeup_workdays'), list):
                    cfg['makeup_workdays'] = set(str(x) for x in ext['makeup_workdays'])
    except Exception as e:
        logger.warning(f"读取 holidays.json 失败，使用内置节假日表: {e}")
    _CN_HOLIDAY_CACHE = (date_str, cfg)
    return cfg


@app.get("/api/v1/date-status")
def get_date_status():
    """返回“今天”的作息类型，供前端选择 工作日/周末(含法定假日) 场景时间表"""
    cn_tz = timezone(timedelta(hours=8))
    now = datetime.now(cn_tz)
    date_str = now.strftime('%Y-%m-%d')
    iso_weekday = now.weekday()               # 0=周一 .. 6=周日
    js_day = (iso_weekday + 1) % 7            # 0=周日 .. 6=周六（同 JS Date.getDay()）
    cfg = _get_cn_holiday_table(date_str)
    is_holiday = date_str in cfg['holidays']
    is_makeup = date_str in cfg['makeup_workdays']
    is_weekend = js_day == 0 or js_day == 6
    use_weekend = is_holiday or (is_weekend and not is_makeup)
    return {
        "date": date_str,
        "day_of_week": js_day,
        "is_weekend": is_weekend,
        "is_holiday": is_holiday,
        "is_makeup_workday": is_makeup,
        "scheme": "weekend" if use_weekend else "weekday",
    }


def _describe_fallback(station: dict, lang: str) -> str:
    """2026-11-12：AI 生成失败（空响应/熔断/异常）时的元数据兜底简介。

    线上抽测 3 台 HTTP 200 但 description 为空（OUI FM / a HABER / Inforadio），
    前端因此显示暂无简介。用库内元数据拼一段可用文案，保证信息页不缺内容。
    兜底文案不写 station_schedules 缓存，AI 恢复后由预热或下次请求覆盖。
    """
    name = str(station.get("name") or "").strip()
    country = str(station.get("country") or "").strip()
    language = str(station.get("language") or "").strip()
    tags = [t.strip() for t in str(station.get("tags") or "").split(",") if t.strip()][:3]
    codec = str(station.get("codec") or "").strip().upper()
    try:
        bitrate = int(station.get("bitrate") or 0)
    except (TypeError, ValueError):
        bitrate = 0
    if lang == "en":
        text = f"{name} is a radio station" + (f" from {country}" if country else "") + "."
        if language:
            text += f" It broadcasts in {language}."
        if tags:
            text += " Its programming covers " + ", ".join(tags) + "."
        if codec:
            text += f" The stream is served in {codec}" + (f" at {bitrate} kbps" if bitrate else "") + "."
        return text
    text = f"{name}是一家" + (f"来自{country}的" if country else "") + "电台"
    if language:
        text += f"，使用{language}播音"
    text += "。"
    if tags:
        text += "节目内容以" + "、".join(tags) + "为主。"
    if codec:
        text += f"当前以 {codec}" + (f" {bitrate} kbps" if bitrate else "") + " 音质提供稳定收听。"
    return text


@app.get("/api/v1/ai/describe")

def ai_describe(station_uuid: Optional[str] = Query(None, description="电台 UUID"),

                lang: str = Query("zh", description="语言: zh=中文, en=English"),

                station_url: Optional[str] = Query(None, description="直连电台播放地址（uuid 查不到时按 URL 反查）"),

                name: Optional[str] = Query(None, description="电台名（库内无记录时现场生成简介）"),

                country: Optional[str] = Query(None, description="国家/地区（库内无记录时的简介素材）"),

                language: Optional[str] = Query(None, description="语言（库内无记录时的简介素材）"),

                tags: Optional[str] = Query(None, description="标签（库内无记录时的简介素材）")):

    """AI 生成电台简介（支持多语言）

    1450：直连台（direct-*，不在 stations 表里）也要有简介——先按 URL 反查库内电台，
    查不到就用前端带来的 name/country/language/tags 现场生成（不写 station_schedules 缓存）。
    """

    conn = get_conn()

    try:

        station = None
        pseudo = False   # 1450：库内无记录，简介由前端元数据现场生成

        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:

            try:

                # 先校验是否为合法 UUID，避免 Postgres 对非法字符串抛 uuid 语法错误
                if station_uuid and re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", station_uuid):
                    cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_uuid,))
                    row = cur.fetchone()
                else:
                    row = None

                if not row and station_uuid:

                    # 传入值可能不是合法 uuid（如前端 fallback 到数值 id），改按 id 重试

                    try:

                        cur.execute("SELECT * FROM stations WHERE id = %s", (int(station_uuid),))

                        row = cur.fetchone()

                    except (ValueError, TypeError):

                        row = None

                station = dict(row) if row else None

            except Exception:

                # 任何查询异常（uuid/类型错误等）都视为电台不存在，避免 500

                station = None

        # 1450：直连台 URL 反查——收藏/历史里的台多数仍在库内，只是播放时没带 uuid
        if not station and station_url:
            try:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute("SELECT * FROM stations WHERE (url = %s OR url_resolved = %s) LIMIT 1", (station_url, station_url))
                    row = cur.fetchone()
                station = dict(row) if row else None
                if station:
                    station_uuid = str(station.get("station_uuid") or "")
            except Exception:
                station = None

        # 1450：库内无记录 → 用前端元数据现场生成
        if not station:
            if not name:
                raise HTTPException(404, "电台不存在")
            station = {
                "name": name,
                "country": country or "",
                "language": language or "",
                "tags": tags or "",
                "codec": "",
                "bitrate": 0,
                "delay_ms": 0,
            }
            pseudo = True
            # 1450：进程内命中（同一台同语种 7 天内不重算 AI）
            _pk = (str(name).strip().lower(), lang)
            _hit = _PSEUDO_DESC_CACHE.get(_pk)
            if _hit and (time.time() - _hit[0]) < _PSEUDO_DESC_TTL and _hit[1]:
                return {
                    "station_uuid": station_uuid or "",
                    "name": name,
                    "description": _hit[1],
                    "subtitle": _hit[2],
                    "source": "cached",
                }

        if not station:

            raise HTTPException(404, "电台不存在")
        # 检查缓存（station_schedules 表的 description 字段）
        # description 按语言 JSON 存储: {"zh": "...", "en": "..."}，各语言独立缓存互不覆盖
        cached_desc = None
        # 1450：库内无记录（直连台）时 station_uuid 是 direct-* 这类非 uuid 串，
        # 进缓存表查询会触发类型错误（station_schedules.station_uuid 是 uuid），因此直接跳过缓存。
        if not pseudo:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("""
                    SELECT description, updated_at FROM station_schedules
                    WHERE station_uuid = %s AND description != ''
                """, (station_uuid,))
                row = cur.fetchone()
                if row and row['description']:
                    # 缓存未过期（30 天内）。
                    # 电台的风格/定位/特色属高度静态信息，无需频繁重算；
                    # 放宽到 30 天可让闲时预热的简介长期命中，同时避开高峰期 AI 拥堵。
                    if row['updated_at'] and (datetime.now() - row['updated_at']).total_seconds() < 2592000:
                        raw = row['description']
                        try:
                            desc_map = json.loads(raw)
                            if isinstance(desc_map, dict) and lang in desc_map:
                                _v = desc_map[lang]
                                # JSON 缓存同样校验语言：zh 请求要求中文字符占比 >= 30%。
                                # 历史英文污染缓存视为无效（跳过走重新生成），
                                # 否则前端语言校验会静默丢弃导致"没有 AI 简介"
                                if lang == 'zh' and isinstance(_v, str):
                                    _zh = len(re.findall(r'[\u4e00-\u9fff]', _v))
                                    if _zh / max(len(_v), 1) < 0.30:
                                        _v = None
                                if _v:
                                    cached_desc = _v
                        except (ValueError, TypeError):
                            # 旧版纯文本缓存（未按语言 JSON 存储）：
                            # 通过内容语言特征判断是否与请求语言匹配，避免英文缓存被中文请求误用
                            has_zh = bool(re.search(r'[\u4e00-\u9fff]', raw))
                            if (lang == 'zh' and has_zh) or (lang != 'zh' and not has_zh):
                                cached_desc = raw

        if cached_desc:
            # 使用缓存，直接返回（兼容变体分隔符：---sep--- / ——sep--- / --sep-- 等）
            # 历史缓存可能带"然后简介："等废话前缀，统一剥离后再返回
            parts = re.split(r"[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}", cached_desc, 1, flags=re.IGNORECASE)
            if len(parts) == 2:
                _desc_body = _strip_describe_noise(parts[1])
                _sub = _clean_subtitle(parts[0])
            else:
                _desc_body = _strip_describe_noise(cached_desc)
                _sub = ""
            # 防御校验：老版本管线在截断检测上线前写入的半截简介/思考残留缓存
            # 会在 30 天窗口内反复命中（EPG 任务还会刷新 updated_at 使其永不过期），
            # 此处对缓存正文做与生成端一致的收尾/思考检测，不合格视为未命中 → 现场重生成覆盖
            _bad = (not _desc_body) or _is_truncated_ending(_desc_body) or any(k in _desc_body for k in _THINK_KEYWORDS)
            if not _bad:
                return {
                    "station_uuid": station_uuid,
                    "name": station["name"],
                    "description": _desc_body,
                    "subtitle": _sub,
                    "source": "cached",
                }
            logging.warning(f"[ai_describe] 缓存正文不合格（截断/思考残留），重新生成 uuid={station_uuid}")










        delay_ms = station.get('delay_ms', 0) or 0

        if lang == "en":

            info = f"Name: {station['name']}\nCountry: {station.get('country','')}\nLanguage: {station.get('language','')}\nTags: {station.get('tags','')}\nCodec: {station.get('codec','')} {station.get('bitrate','')}kbps\nDelay: {delay_ms}ms"

        else:

            info = f"名称: {station['name']}\n国家: {station.get('country','')}\n语言: {station.get('language','')}\n标签: {station.get('tags','')}\n编码: {station.get('codec','')} {station.get('bitrate','')}kbps\n延迟: {delay_ms}ms"

        try:

            raw = ai_service.describe(info, lang=lang)

        except Exception:

            # AI 调用异常不影响主流程，description 保持空字符串，前端使用模板简介兜底

            raw = ""



        subtitle = ""

        description = ""

        source = "ai"



        if raw:

            parts = re.split(r"[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}", raw, 1, flags=re.IGNORECASE)

            if len(parts) == 2:

                subtitle = _clean_subtitle(parts[0])

                description = _strip_describe_noise(parts[1])

            else:

                description = _strip_describe_noise(raw)

        # 2026-11-12：AI 空结果重试一次（免费池偶发空响应，或清洗后为空）。
        # 线上抽测 OUI FM / a HABER / Inforadio：HTTP 200 但 description 为空。
        if not description:
            try:
                raw2 = ai_service.describe(info, lang=lang)
            except Exception:
                raw2 = ""
            if raw2:
                parts2 = re.split(r"[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}", raw2, 1, flags=re.IGNORECASE)
                if len(parts2) == 2:
                    subtitle = _clean_subtitle(parts2[0])
                    description = _strip_describe_noise(parts2[1])
                else:
                    description = _strip_describe_noise(raw2)
                if description:
                    raw = raw2

        # 2026-11-12：重试仍空 → 元数据模板兜底（source=fallback，不写库，AI 恢复后覆盖）
        if not description:
            description = _describe_fallback(station, lang)
            subtitle = ""
            source = "fallback"
            logger.warning(f"[describe] AI 空结果且重试失败，走元数据兜底 uuid={station_uuid} lang={lang}")

        if description and source == "ai":
            # 保存到缓存表（按语言 JSON 存储，各语言独立互不覆盖）
            # 1450：直连台（库内无记录）不落缓存——station_schedules.station_uuid 是 uuid，direct-* 写不进去
            if not pseudo:
                try:
                    with conn.cursor() as cur:
                        # 读取现有缓存，按语言合并
                        desc_map = {}
                        cur.execute("SELECT description FROM station_schedules WHERE station_uuid = %s", (station_uuid,))
                        old_row = cur.fetchone()
                        if old_row and old_row[0]:
                            old_raw = old_row[0]
                            try:
                                parsed = json.loads(old_raw)
                                if isinstance(parsed, dict):
                                    desc_map = parsed
                            except (ValueError, TypeError):
                                # 旧版纯文本缓存：按内容语言归入对应语言键
                                has_zh = bool(re.search(r'[\u4e00-\u9fff]', old_raw))
                                desc_map['zh' if has_zh else 'en'] = old_raw
                        desc_map[lang] = raw
                        cur.execute("""
                            INSERT INTO station_schedules (station_uuid, description, programs, timezone, source, created_at, updated_at)
                            VALUES (%s, %s, '[]'::jsonb, '', 'ai_describe', NOW(), NOW())
                            ON CONFLICT (station_uuid) DO UPDATE SET
                                description = EXCLUDED.description,
                                updated_at = NOW()
                        """, (station_uuid, json.dumps(desc_map, ensure_ascii=False)))
                    conn.commit()
                except Exception as e:
                    logger.warning(f"[describe] 缓存保存失败: {e}")









        # 1450：直连台简介写入进程内缓存（不进 station_schedules）
        # 2026-11-12：模板兜底不写进程缓存（否则 7 天内不再尝试 AI）
        if pseudo and description and source == "ai":
            try:
                if len(_PSEUDO_DESC_CACHE) >= _PSEUDO_DESC_MAX:
                    _PSEUDO_DESC_CACHE.clear()
                _PSEUDO_DESC_CACHE[(str(name or '').strip().lower(), lang)] = (time.time(), description, subtitle)
            except Exception:
                pass

        return {

            "station_uuid": station_uuid,

            "name": station["name"],

            "description": description,

            "subtitle": subtitle,

            "source": source,

        }
    except HTTPException:
        # 业务异常（如 404 电台不存在）原样透传，避免被通用兜底吞掉变成 500
        raise
    except Exception as e:
        # 捕获所有异常并记录，避免 500 错误
        # 注意：不能用函数内 `import logging`（会把 logging 标成本函数局部变量，
        # 让上方所有 logging.* 引用（含 ai_describe 缓存校验的 warning）抛 UnboundLocalError）
        logging.error(f"ai_describe error: {e}")
        raise HTTPException(500, "AI 描述服务暂时不可用")
    finally:

        conn.close()

@app.get("/api/v1/station/{station_uuid}/schedule")
def get_station_schedule(station_uuid: str):
    """获取电台节目表（EPG）"""
    conn = get_conn()
    try:
        # 1) 查询数据库缓存
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT programs, timezone, source, updated_at FROM station_schedules WHERE station_uuid = %s",
                (station_uuid,)
            )
            row = cur.fetchone()

        if row:
            # 有缓存，直接返回
            return {
                "station_uuid": station_uuid,
                "programs": row["programs"] or [],
                "timezone": row["timezone"] or "",
                "source": row["source"] or "cached",
                "updated_at": row["updated_at"].isoformat() if row["updated_at"] else None,
                "cached": True
            }

        # 2) 无缓存，尝试从官网抓取 + AI 提取
        # 先获取电台基本信息
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            try:
                cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_uuid,))
                row = cur.fetchone()
                if not row:
                    try:
                        cur.execute("SELECT * FROM stations WHERE id = %s", (int(station_uuid),))
                        row = cur.fetchone()
                    except (ValueError, TypeError):
                        row = None
                station = dict(row) if row else None
            except Exception:
                station = None

        if not station:
            raise HTTPException(404, "电台不存在")

        # 2a) 先尝试结构化数据源（AzuraCast → SR），命中即写库返回，点到即有
        try:
            from epg_fetcher import fetch_station_epg_on_demand
            on_demand = asyncio.run(fetch_station_epg_on_demand(station, _AZURACAST_CACHE))
            if on_demand and on_demand.get("programs"):
                programs = on_demand["programs"]
                with conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO station_schedules
                               (station_uuid, programs, timezone, source, source_url, created_at, updated_at)
                           VALUES (%s, %s, %s, %s, %s, NOW(), NOW())
                           ON CONFLICT (station_uuid) DO UPDATE SET
                             programs = EXCLUDED.programs,
                             timezone = EXCLUDED.timezone,
                             source = EXCLUDED.source,
                             source_url = EXCLUDED.source_url,
                             updated_at = NOW()""",
                        (station_uuid, json.dumps(programs, ensure_ascii=False),
                         on_demand.get("timezone", ""), on_demand.get("source", "structured"),
                         on_demand.get("source_url", "")))
                conn.commit()
                logger.info(f"[schedule] 按需命中 {on_demand.get('source')}: {station.get('name')} ({len(programs)} 个节目)")
                return {
                    "station_uuid": station_uuid,
                    "programs": programs,
                    "timezone": on_demand.get("timezone", ""),
                    "source": on_demand.get("source", "structured"),
                    "updated_at": datetime.now().isoformat(),
                    "cached": False
                }
        except Exception as e:
            logger.warning(f"[schedule] 按需结构化源失败: {e}")

        homepage = station.get("homepage") or station.get("url_resolved") or ""
        if not homepage:
            raise HTTPException(404, "电台无官网链接，无法获取节目表")

        # 抓取官网 HTML
        import httpx
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(homepage, headers={"User-Agent": "Mozilla/5.0"})
                html_content = resp.text
        except Exception as e:
            logger.warning(f"[schedule] 抓取 {homepage} 失败: {e}")
            raise HTTPException(502, "无法抓取电台官网")

        # AI 提取节目表
        if not ai_service.available():
            raise HTTPException(503, "AI 服务不可用，无法提取节目表")

        prompt = f"""从以下电台官网 HTML 中提取节目时间表。

电台名称: {station.get('name', '')}
官网 URL: {homepage}

请提取节目表，格式为 JSON 数组：
[
  {{"time": "HH:MM", "program": "节目名称"}},
  {{"time": "HH:MM", "program": "节目名称"}}
]

只返回 JSON 数组，不要其他文字。如果找不到节目表，返回空数组 []。"""

        try:
            result = ai_service.chat([
                {"role": "system", "content": "你是一个节目表提取助手。只返回 JSON 数组，不要其他文字。"},
                {"role": "user", "content": prompt},
            ], temperature=0.1, max_tokens=1024, provider="", scene="schedule", timeout=30.0)
        except Exception as e:
            logger.warning(f"[schedule] AI 提取失败: {e}")
            raise HTTPException(503, "AI 提取节目表失败")

        # 解析 AI 返回的 JSON
        try:
            programs = json.loads(result) if result else []
        except json.JSONDecodeError:
            logger.warning(f"[schedule] AI 返回的 JSON 无效: {result[:200]}")
            programs = []

        # 存入数据库
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO station_schedules (station_uuid, programs, timezone, source, created_at, updated_at)
                   VALUES (%s, %s, %s, 'ai_extracted', NOW(), NOW())
                   ON CONFLICT (station_uuid) DO UPDATE SET
                     programs = EXCLUDED.programs,
                     timezone = EXCLUDED.timezone,
                     source = EXCLUDED.source,
                     updated_at = NOW()""",
                (station_uuid, json.dumps(programs, ensure_ascii=False), "")
            )
        conn.commit()

        return {
            "station_uuid": station_uuid,
            "programs": programs,
            "timezone": "",
            "source": "ai_extracted",
            "updated_at": datetime.now().isoformat(),
            "cached": False
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[schedule] 获取节目表失败: {e}")
        raise HTTPException(500, "获取节目表失败")
    finally:
        conn.close()


@app.get("/api/v1/station/{station_uuid}/epg-now")
def get_station_epg_now(station_uuid: str):
    """
    获取电台当前正在播出的节目和未来1小时的节目
    用于迷你播放条和浮动播放页展示
    """
    conn = get_conn()
    try:
        # 1) 查询 EPG 数据
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT programs, timezone, source, updated_at FROM station_schedules WHERE station_uuid = %s",
                (station_uuid,)
            )
            row = cur.fetchone()

        if not row or not row["programs"]:
            return {"current": None, "upcoming": [], "source": "none", "has_epg": False}

        programs = row["programs"]
        tz_str = row.get("timezone", "UTC")
        source = row.get("source", "")

        # 2) 确定当前时间（根据数据来源的时区格式）
        now = datetime.now(timezone.utc)

        # 解析时区：支持 pytz 名称、UTC 偏移字符串（"+00:00"）或 UTC
        if tz_str and tz_str != "UTC":
            try:
                import pytz
                tz = pytz.timezone(tz_str)
                now_local = datetime.now(tz)
            except Exception:
                # 尝试解析 UTC 偏移（如 "+08:00"）
                if re.match(r'[+-]\d{2}:\d{2}$', tz_str):
                    try:
                        sign = 1 if tz_str[0] == "+" else -1
                        h, m = int(tz_str[1:3]), int(tz_str[4:6])
                        offset = timezone(timedelta(hours=sign * h, minutes=sign * m))
                        now_local = datetime.now(offset)
                    except Exception:
                        now_local = now
                else:
                    now_local = now
        else:
            now_local = now

        current_program = None
        upcoming_programs = []
        now_hour_later = now_local.timestamp() + 3600

        # 3) 检查 AzuraCast 格式（含 ISO 时间戳）
        first_prog = programs[0] if programs else {}
        if "start" in first_prog and first_prog["start"]:
            try:
                # 尝试解析时间戳（ISO 8601, Unix 秒, 或 HH:MM）
                def parse_ts(ts_str: str) -> float | None:
                    if not ts_str:
                        return None
                    ts_str = str(ts_str)
                    # Unix 整数时间戳
                    if ts_str.isdigit() and len(ts_str) >= 10:
                        return float(ts_str)
                    # ISO 8601
                    if "T" in ts_str:
                        dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                        return dt.timestamp()
                    # HH:MM 格式
                    if ":" in ts_str and len(ts_str) <= 5:
                        parts = ts_str.split(":")
                        h, m = int(parts[0]), int(parts[1])
                        base = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
                        target = base.replace(hour=h, minute=m)
                        return target.timestamp()
                    return None

                now_ts = now_local.timestamp()

                # 第一期：解析所有节目时间戳
                parsed = []
                for p in programs:
                    start = p.get("start", "")
                    end = p.get("end", "")

                    # 对蜻蜓FM每日循环格式，按今天日期补全
                    if start and ":" in start and len(start) <= 5:
                        base = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
                        parts = start.split(":")
                        h, m = int(parts[0]), int(parts[1])
                        start_dt = base.replace(hour=h, minute=m)
                        start_ts = start_dt.timestamp()

                        if end and ":" in end and len(end) <= 5:
                            parts = end.split(":")
                            h, m = int(parts[0]), int(parts[1])
                            end_dt = base.replace(hour=h, minute=m)
                            if end_dt <= start_dt:
                                end_dt += timedelta(days=1)
                            end_ts = end_dt.timestamp()
                        else:
                            end_ts = start_ts + 3600  # 默认1小时
                    else:
                        start_ts = parse_ts(start)
                        end_ts = parse_ts(end) if end else None

                    if start_ts is None:
                        continue

                    parsed.append({
                        "title": p.get("title", ""),
                        "description": p.get("description", ""),
                        "start": start,
                        "end": end,
                        "start_ts": int(start_ts),
                        "end_ts": int(end_ts) if end_ts else int(start_ts),
                        "type": p.get("type", ""),
                        "broadcaster": p.get("broadcaster", ""),
                    })

                # 对节目按开始时间排序
                parsed.sort(key=lambda x: x["start_ts"])

                # 查找当前节目：开始时间 <= now 且（结束时间 > now 或是最晚开始的节目）
                for item in reversed(parsed):
                    if item["start_ts"] <= now_ts:
                        if item["end_ts"] > now_ts:
                            current_program = item
                        elif not current_program:
                            current_program = item  # 最接近过去的节目
                    else:
                        break

                # 未来节目：全部（浮动播放器显示剩余时间）
                for item in parsed:
                    if item["start_ts"] > now_ts and item["start_ts"] <= now_hour_later:
                        upcoming_programs.append(item)
                # 如果未来1小时不足, 补充下一个节目
                if not upcoming_programs:
                    for item in parsed:
                        if item["start_ts"] > now_ts:
                            upcoming_programs.append(item)
                            break

            except Exception as e:
                logger.warning(f"[epg-now] 时间解析失败: {e}")

        # 4) 兜底：直接返回 programs 中的第一条作为 "now"
        if not current_program and programs:
            p = programs[0]
            current_program = {
                "title": p.get("title") or p.get("program") or p.get("name", ""),
                "description": p.get("description", ""),
                "start": p.get("time") or p.get("start", ""),
                "end": p.get("end", ""),
            }

        return {
            "current": current_program,
            "upcoming": upcoming_programs[:6],  # 最多6个
            "timezone": tz_str,
            "source": source,
            "has_epg": True,
            "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
        }

    except Exception as e:
        logger.error(f"[epg-now] 错误: {e}")
        return {"current": None, "upcoming": [], "source": "error", "has_epg": False}
    finally:
        conn.close()


@app.get("/api/v2/ai/recommendations")
def ai_recommendations(request: Request, limit: int = Query(5, ge=1, le=12),
                       lang: str = Query(None), device_id: str = Query(None, max_length=64),
                       platform: Optional[str] = Query(None, description="客户端平台: ios/android/web")):
    """AI 智能推荐 -- 时长加权画像 + 相似用户协同 + AI 推断偏好并排序
    登录用 user_id；未登录带 device_id 时做匿名个性化；皆无 → 热门"""
    uid = None
    try:
        uid = get_user_id(request)
    except HTTPException:
        pass  # 未登录：若有 device_id 用匿名画像，否则热门

    # ===== 方案A 全平台门控：AI 推荐为会员功能；非会员降级为「热门推荐」而非报错（含 Android） =====
    _access = entitlement.resolve_access(request, platform, device_id=device_id)
    _vip_limited = _access["enforced"] and not _access["vip"]
    if _vip_limited:
        uid = None
        device_id = None

    # P1-② 推荐池按用户所在国+低延迟加权（VIP 门控降级到热门兜底时同样生效）
    try:
        user_cc = lookup_country(_extract_client_ip(request))
    except Exception:
        user_cc = None

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            profile, candidates, is_hot = _build_reco_candidates(cur, uid, device_id, limit, user_cc=user_cc)
            # P1-⑤ 重名归一：跨国重名加国家后缀、同国同名只留最优（读路径）
            candidates = _annotate_duplicate_display(candidates)
            if not candidates:
                return {"count": 0, "data": [], "source": "empty", "tags": []}
            tags_out = [t for t, _ in profile["tags"]][:10] if profile else []

            if not profile:
                # 冷启动/未登录且无匿名画像：纯热门（不耗 AI）
                return {"count": len(candidates[:limit]), "data": candidates[:limit],
                        "source": "sql", "tags": []}

            # 硬超时 20s：同步 handler 中调用 AI 兜底链（agnes→siliconflow），
            # 全部 Provider 超时时最坏可拖住线程池 30-90s，必须护栏降级
            ordered = _ai_rerank(profile, candidates, limit, timeout=20)
            if ordered:
                return {"count": len(ordered), "data": ordered[:limit], "source": "ai", "tags": tags_out}
            return {"count": len(candidates[:limit]), "data": candidates[:limit],
                    "source": "sql", "tags": tags_out}
    finally:
        conn.close()


# ============================================================
# 页面代理：解决 iframe 内嵌浏览 X-Frame-Options/CSP 限制
# ============================================================

BLOCKED_HEADERS = {
    "x-frame-options",
    "content-security-policy",
    "content-security-policy-report-only",
}

# ============================================================
# 音频代理连接池（全局共享，避免每次请求重新 TCP+TLS 握手）
# 播放秒开的关键：热门源站连接复用于下一次请求
# ============================================================
# 【2026-11-04 停顿修复】直播 listener 全程占用池槽位（每条 /proxy/audio 流从起播到停止不释放），
# 原全局上限 50 意味着并发收听超过 50 人后，新连接等池最长 pool=10s 即超时 → 504 →
# 客户端看门狗重连 = 用户侧「偶发性停顿」。提额到 300：单源站并发仍由
# _PROXY_PER_HOST_LIMIT=8 的 per-host 信号量约束，不会放大对任一源站的压力。
_PROXY_LIMITS = httpx.Limits(max_keepalive_connections=60, max_connections=300)
_proxy_client: httpx.AsyncClient | None = None

# ---- 图标专用连接池（短超时）-------------------------------------------
# 【2026-11-17 全站 504 风暴修复】/proxy/audio 兼做图标代理（客户端 Accept: image/*），
# 原先与直播流共用 read=300s 的共享池：一次 stations?limit=200 会瞬时打出几百个 favicon
# 请求，死源站把连接挂满 300s（还带一次重试），占满 uvicorn limit_concurrency=300 的
# 全部槽位 → /api/v1/ping 也只能排队 → nginx /api/ 60s 超时 → 全站 504/499 风暴。
# 图标是「拿不到就用默认图」的资源：独立池 + 短超时，死源站最多占用 8s 即释放。
_ICON_LIMITS = httpx.Limits(max_keepalive_connections=30, max_connections=120)
_icon_client: httpx.AsyncClient | None = None
_ICON_TIMEOUT = httpx.Timeout(connect=5.0, read=8.0, write=5.0, pool=3.0)
# 图标类 URL 特征（只看 path，避免 query 里的 .png 误伤音频地址）
_ICON_URL_RE = re.compile(
    r"(favicon|/icon|icon\.|logo|apple-touch-icon|\.(?:ico|png|jpe?g|gif|webp|svg|bmp)$)",
    re.I,
)


def _is_icon_request(url: str, accept: str) -> bool:
    """判定该 /proxy/audio 请求其实是图标抓取（而非音频流）。"""
    if "image/" in (accept or "").lower():
        return True
    try:
        path = urlparse(url).path or ""
    except Exception:
        return False
    return bool(_ICON_URL_RE.search(path))


# ---- /proxy/* 全局并发闸门 ---------------------------------------------
# uvicorn 的 limit_concurrency=300 是进程级硬上限：/proxy 的慢连接一旦占满，
# /api/* 全部在门口排队（nginx 只等 60s → 504）。这里给 /proxy 单独限额并「快失败」：
# 超限直接 503 + Retry-After，让播放器立刻换线，把槽位留给 API。
# 【关键】流式响应必须在生成器的 finally 里释放，不能在本函数 finally 提前释放，
# 否则长连接会立刻把额度还回去，闸门形同虚设。
_PROXY_GLOBAL_LIMIT = 100
_PROXY_GLOBAL_WAIT = 2.0
_proxy_global_sem = asyncio.Semaphore(_PROXY_GLOBAL_LIMIT)


# ============================================================
# 【代理签名】/proxy/audio 的 URL 绑定签名（防盗链）
# ------------------------------------------------------------
# 问题：/proxy/audio?url=<任意源站> 是公开可用的「免费加速器」。第三方网页、
# 爬虫或他人 App 只要拿到这个前半段，就能白嫖本站带宽与出口 IP。
#
# 算法：sig = HMAC-SHA256(secret, url) 取前 32 位十六进制，与 url 严格绑定。
# 不绑 IP——移动端 Wi-Fi/蜂窝切换会让 IP 漂移，绑 IP 必然误杀正常用户。
#
# 密钥：优先 BR_PROXY_SIG_SECRET；未配置时由 BR_DB_PASSWORD 派生，保证零配置
# 可用、且进程重启后签名不失效（否则已发出的签名会全部作废）。
#
# 【兼容策略】必须保住已安装的旧 APK——它们只会拼 url、永远不带 sig：
#   1) sig 校验通过        → 放行（签名本身即凭证，不限来源）
#   2) 无 sig / sig 不符   → 再看 Origin/Referer 是否本站白名单 → 放行
#   3) 两者都不满足        → 仅 BR_PROXY_STRICT=1 时 403；否则放行并计数
# 先让沙箱开严格模式跑通，生产先观察日志再收紧，避免上线即误杀。
# ============================================================
_PROXY_STRICT = os.getenv("BR_PROXY_STRICT", "0") == "1"
# 本站自有域名 + Capacitor WebView 的虚拟源（Android https://localhost，
# iOS capacitor://localhost，两者 hostname 都解析成 localhost）
_PROXY_ALLOWED_ORIGIN_HOSTS = {
    "breezeradio.com.cn",
    "www.breezeradio.com.cn",
    "dev.breezeradio.com.cn",
    "localhost",
    "127.0.0.1",
    "::1",
}
_proxy_reject_count = 0


def _proxy_sig_secret() -> bytes:
    raw = (os.getenv("BR_PROXY_SIG_SECRET", "") or "").strip()
    if not raw:
        raw = "br-proxy-sig-v1|" + (os.getenv("BR_DB_PASSWORD", "") or "")
    return raw.encode("utf-8")


def _proxy_sig(url: str) -> str:
    return hmac.new(_proxy_sig_secret(), url.encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def _proxy_origin_ok(request) -> bool:
    """Origin / Referer 是否本站。两个头都缺（curl、部分隐私浏览器、原生直连）视为不通过。"""
    if request is None:
        return False
    for hname in ("origin", "referer"):
        try:
            v = request.headers.get(hname) or ""
        except Exception:
            continue
        if not v:
            continue
        try:
            h = (urlparse(v).hostname or "").lower()
        except Exception:
            continue
        if h in _PROXY_ALLOWED_ORIGIN_HOSTS:
            return True
    return False


@app.get("/api/v2/proxy/sig")
def proxy_sign(urls: str = Query("", description="要签名的音频 URL，多个用 | 分隔，最多 60 个")):
    """批量签发 /proxy/audio 的 sig。只对 http(s) 开头的项签名，其余忽略。"""
    out = {}
    for u in (urls or "").split("|"):
        u = u.strip()
        if u[:4].lower() not in ("http",):
            continue
        if len(u) > 2000:
            continue
        out[u] = _proxy_sig(u)
        if len(out) >= 60:
            break
    return {"data": out}


# 图标子限额：图标风暴（客户端一次拉 200 个台标）不能把 100 个 /proxy 槽位全吃掉，
# 否则用户点「播放」会被图标挤到 503。图标最多占 40 个，剩下的留给音频流与 API 代理。
_ICON_CONCURRENCY = 40
_icon_sem = asyncio.Semaphore(_ICON_CONCURRENCY)


async def _acquire_sem(sem: asyncio.Semaphore, limit: int, label: str) -> None:
    """占用一个并发槽；2s 内拿不到就 503 快失败（绝不排队到 nginx 60s 超时）。"""
    if not sem.locked():
        await sem.acquire()
        return
    try:
        await asyncio.wait_for(sem.acquire(), timeout=_PROXY_GLOBAL_WAIT)
    except asyncio.TimeoutError:
        logger.warning(f"[Proxy] 并发已满({limit})，快速拒绝: {label[:70]}")
        raise HTTPException(status_code=503, detail="proxy busy",
                            headers={"Retry-After": "2"})


def _release_sem(sem: asyncio.Semaphore) -> None:
    try:
        sem.release()
    except ValueError:
        pass


async def _acquire_proxy_slot(label: str) -> None:
    await _acquire_sem(_proxy_global_sem, _PROXY_GLOBAL_LIMIT, label)


def _release_proxy_slot() -> None:
    _release_sem(_proxy_global_sem)


async def _acquire_icon_slot(label: str) -> None:
    await _acquire_sem(_icon_sem, _ICON_CONCURRENCY, label)


def _release_icon_slot() -> None:
    _release_sem(_icon_sem)


# ---- 每源站并发额度 ----------------------------------------------------
# 实测：对同源站并发发起大量新建连接时，源站会限流/拒绝，表现为成片 502。
# 这里给每个上游 host 一个「同时建连」额度，超额的请求最多等 _HOST_SLOT_WAIT 秒，
# 等不到就放行（宁可多连一个，也不能把请求卡死）。
_PROXY_PER_HOST_LIMIT = 8
_HOST_SLOT_WAIT = 2.0
_HOST_SLOT_MAX_HOSTS = 4096
_host_sems: dict[str, asyncio.Semaphore] = {}


def _host_sem(host: str) -> asyncio.Semaphore:
    sem = _host_sems.get(host)
    if sem is None:
        if len(_host_sems) > _HOST_SLOT_MAX_HOSTS:
            _host_sems.clear()
        sem = asyncio.Semaphore(_PROXY_PER_HOST_LIMIT)
        _host_sems[host] = sem
    return sem


async def _acquire_host_slot(host: str):
    """占用一次上游建连额度；返回 semaphore 或 None（None 表示未占用/不需释放）。"""
    if not host:
        return None
    sem = _host_sem(host)
    if not sem.locked():
        await sem.acquire()
        return sem
    try:
        await asyncio.wait_for(sem.acquire(), timeout=_HOST_SLOT_WAIT)
        return sem
    except asyncio.TimeoutError:
        return None


def _release_host_slot(sem) -> None:
    if sem is not None:
        try:
            sem.release()
        except ValueError:
            pass

_PROXY_WARMUP_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
}


async def _proxy_send_with_http_fallback(client, method, url, headers):
    """发送上游请求；若 https 在连接/协议阶段失败，自动用 http 明文重试一次。

    返回 (resp, used_url)。两次都失败则抛最后一次异常。
    背景：前端 getAudioUrl 常把 http 源站升级为 https 直连/代理（httpsUpgraded），
    而大量国际台 ICEcast 实际只监听明文 http（尤其 8000/8080/8081/9530 等非标端口），
    导致 nginx 日志中 502 的 url 几乎全是 https、Python 层报 WRONG_VERSION_NUMBER。

    降级判定注意：不能用 str(exc) 匹配错误消息 —— httpcore 会把 TLS 握手超时
    包装成 ConnectTimeout，其 str() 为空字符串（旧实现按关键词猜 TLS 特征会漏判，
    日志表现为 ERROR 行 "-> " 后无内容），导致 ESEENet(8000 纯明文) 等对 TLS
    ClientHello 静默的源站不降级而直接 502。因此放宽为：只要 send(stream=True)
    在响应头返回前抛异常（即建连/TLS/发送请求头阶段失败），https 一律降级 http
    试一次 —— 此时流尚未建立，换明文无副作用，最多多一次连接尝试。
    """
    try:
        req = client.build_request(method, url, headers=headers)
        resp = await client.send(req, stream=(method.upper() == "GET"))
        return resp, url
    except Exception as e:
        is_https = url.lower().startswith("https://")
        if not is_https:
            raise
        http_url = "http://" + url[len("https://"):]
        try:
            req2 = client.build_request(method, http_url, headers=headers)
            resp2 = await client.send(req2, stream=(method.upper() == "GET"))
            logger.warning(f"[ProxyAudio] https→http 降级成功: {url[:70]} -> {http_url[:70]} ({type(e).__name__})")
            return resp2, http_url
        except Exception as e2:
            logger.error(f"[ProxyAudio] 连接上游失败(https与http均失败): {url[:80]} -> {e} | {e2}")
            raise


# 上游「瞬时性」错误：HTTP 层返回这些码时再试一次往往就通了
_PROXY_RETRY_STATUS = {429, 500, 502, 503, 504}


async def _proxy_send_with_retry(client, method: str, url: str, headers: dict,
                                 attempts: int = 2):
    """在上游"建连失败"或"返回瞬时错误码"时再试一次。

    依据：备用电台实测中失败以瞬时抖动为主（同一电台不同轮次结果不同、
    低负载下重测 1.9~7.6s 即通过），一次重试可直接把这类抖动救回来。
    注意：上游 4xx（403/404）是确定性结果，不重试，避免无谓放大源站压力。
    """
    last_exc = None
    for i in range(attempts):
        try:
            resp, used_url = await _proxy_send_with_http_fallback(client, method, url, headers)
        except Exception as e:
            last_exc = e
            if i + 1 < attempts:
                await asyncio.sleep(0.4)
                continue
            raise
        if resp.status_code in _PROXY_RETRY_STATUS and i + 1 < attempts:
            logger.warning(f"[ProxyAudio] 上游瞬时错误 {resp.status_code}，重试一次: {url[:70]}")
            await resp.aclose()
            last_exc = RuntimeError(f"upstream status {resp.status_code}")
            await asyncio.sleep(0.4)
            continue
        return resp, used_url
    raise last_exc if last_exc else RuntimeError("proxy retry exhausted")


def _upstream_status_to_http(code: int) -> int:
    """把上游状态码映射为对客户端返回的状态码。

    为什么不再统一转 502：
      1) Cloudflare 会用自家的 HTML 错误页覆盖 502，客户端拿不到真实原因，
         排查时只能看到 "502 Bad gateway"（已用源站直连 8100 验证应用侧本返回 JSON）；
      2) hls.js 默认对 5xx 反复重试、对 4xx 才快速失败——把"源站地址已失效"
         伪装成 5xx 会让播放器无意义地重试；
      3) 前端可据此区分「该电台不可用」与「代理链路故障」，避免无谓的出口切换。
    """
    if code in (401, 403):
        return 403          # 源站拒绝访问：通常是对代理出口 IP / UA 的封锁
    if code in (404, 410):
        return 404          # 源站地址已失效
    if code == 429:
        return 429          # 源站限流
    if 400 <= code < 500:
        return code
    return 503              # 上游 5xx：源站暂时性故障


def _get_proxy_client() -> httpx.AsyncClient:
    """获取全局共享的异步连接池（懒初始化）。"""
    global _proxy_client
    if _proxy_client is None or _proxy_client.is_closed:
        _proxy_client = httpx.AsyncClient(
            verify=False,  # 大量国际源站证书过期/自签/域名不匹配(IP直连)，校验必失败；流媒体无敏感数据
            follow_redirects=True,
            # 【2026-11-04 停顿修复】read 是「空闲超时」：直播流上游静默 >30s（编码器抖动 / 源空闲挂起）
            # 会掐断健康播放流（stream_generator 异常 → 响应关闭），客户端空窗到看门狗 15~30s 才重连。
            # 直播代理场景放宽到 300s：真源故障由客户端重连/源站健康检查兜底，不需要代理提前剪线。
            timeout=httpx.Timeout(connect=8.0, read=300.0, write=10.0, pool=10.0),
            limits=_PROXY_LIMITS,
        )
    return _proxy_client


async def _close_proxy_client():
    """服务关闭时释放连接池。"""
    global _proxy_client
    if _proxy_client is not None and not _proxy_client.is_closed:
        await _proxy_client.aclose()
    _proxy_client = None


def _get_icon_client() -> httpx.AsyncClient:
    """图标抓取专用连接池（懒初始化，短超时，不与直播流共享槽位）。"""
    global _icon_client
    if _icon_client is None or _icon_client.is_closed:
        _icon_client = httpx.AsyncClient(
            verify=False,
            follow_redirects=True,
            timeout=_ICON_TIMEOUT,
            limits=_ICON_LIMITS,
        )
    return _icon_client


async def _close_icon_client():
    global _icon_client
    if _icon_client is not None and not _icon_client.is_closed:
        await _icon_client.aclose()
    _icon_client = None


async def _warm_proxy_connections():
    """预热热门电台源站连接（利用空闲 CPU + 低峰带宽）。

    对热门源站做 HEAD（直连流）或完整读取 playlist（HLS），
    让 TCP/TLS 连接进入全局连接池，用户首次播放即可复用，
    消除跨洲源站的首次握手延迟。
    """
    await asyncio.sleep(50)  # 等服务与 DB 完全就绪
    try:
        conn = get_conn()
        try:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT url, url_resolved FROM stations "
                    "WHERE is_active=true AND lastcheckok=true AND url IS NOT NULL "
                    "ORDER BY heat DESC LIMIT 60"
                )
                rows = cur.fetchall()
        finally:
            conn.close()
    except Exception as e:
        logger.warning(f"[proxy-warmup] 查询热门电台失败: {e}")
        return

    # host 去重，每个源站只预热一次
    seen, urls = set(), []
    for r in rows:
        for u in (r.get("url") or "", r.get("url_resolved") or ""):
            if not u:
                continue
            try:
                host = urlparse(u).netloc.split(":")[0]
            except Exception:
                continue
            if host and host not in seen:
                seen.add(host)
                urls.append(u)
            if len(urls) >= 20:
                break
        if len(urls) >= 20:
            break
    if not urls:
        logger.info("[proxy-warmup] 无热门源站可预热")
        return

    client = _get_proxy_client()
    sem = asyncio.Semaphore(3)  # 低并发，避免压到源站

    async def _warm_one(u: str) -> bool:
        try:
            async with sem:
                if ".m3u8" in u.lower():
                    resp = await client.get(u, headers=_PROXY_WARMUP_HEADERS)
                    await resp.aread()
                    await resp.aclose()
                else:
                    resp = await client.head(u, headers=_PROXY_WARMUP_HEADERS)
                    await resp.aclose()
            return True
        except Exception:
            return False

    results = await asyncio.gather(*[_warm_one(u) for u in urls])
    ok = sum(1 for x in results if x)
    logger.info(f"[proxy-warmup] 预热完成：{ok}/{len(urls)} 源站连接已建立（{len(seen)} 个去重 host）")


# ============================================================
# HLS(m3u8) 播放列表重写
# ============================================================
# 背景：HLS 的 media playlist 里分片常写相对路径（如 cctv2_audio/xxx.ts），
# 且 master playlist 的变体流同理。客户端经 /proxy/audio 拉取时，相对路径会被
# 解析到代理域名下（https://breezeradio.com.cn/proxy/<分片>）→ 404，表现为
# "国内 HLS 电台走代理播不出声"（CNR 等 myalicdn 源即此问题）。
# 因此代理转发 m3u8 时必须把每个 URI 重写为「回到本代理」的相对地址，
# 让客户端始终只与本代理通信，彻底消除相对路径断裂与 CORS 两类问题。
_HLS_PROXY_PATH = "/proxy/audio?url="


def _is_hls_playlist(url: str, content_type: str) -> bool:
    """判断上游响应是否为 HLS 播放列表。"""
    if "mpegurl" in (content_type or "").lower():
        return True
    return ".m3u8" in (url or "").lower()


def _wrap_segment_url(ref: str, base_url: str) -> str:
    """把一个 playlist URI 引用重写为经本代理的相对地址。

    用相对地址（/proxy/audio?url=...）而非绝对地址，客户端会基于当前
    playlist 的 URL 自行解析，因此腾讯云主域名与 Render 备用域名的请求
    都能正确回指自身，无需探测 Host / X-Forwarded-Host。
    """
    ref = (ref or "").strip()
    if not ref:
        return ref
    # 已是本代理地址 → 原样返回，避免二次包装
    if ref.startswith(_HLS_PROXY_PATH.lstrip("/")) or _HLS_PROXY_PATH in ref:
        return ref
    abs_url = urljoin(base_url, ref)
    return _HLS_PROXY_PATH + quote(abs_url, safe="")


def _rewrite_m3u8(text: str, base_url: str) -> str:
    """重写 m3u8 内容。

    - 普通行（非 # 开头）即分片/子播放列表 URI
    - #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA 等标签内的 URI="..." 是加密密钥、
      初始化分片、备用音轨地址，同样需要重写
    - 其余标签（#EXTINF / #EXT-X-MEDIA-SEQUENCE / #EXT-X-TARGETDURATION 等）原样保留
    """
    out = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            out.append(raw)
            continue
        if line.startswith("#"):
            if 'URI="' in line:
                line = re.sub(
                    r'URI="([^"]*)"',
                    lambda m: 'URI="%s"' % _wrap_segment_url(m.group(1), base_url),
                    line,
                )
            out.append(line)
            continue
        out.append(_wrap_segment_url(line, base_url))
    return "\n".join(out) + "\n"


# ============================================================
# 音频代理端点：/proxy/audio?url=ENCODED_URL
# 用于绕过 CORS 限制，流式转发音频数据
#
# 【别名路由 /proxy/audio.m3u8 存在的原因】(v5.31.13/code761)
# Android ExoPlayer 只按 URL「最后一段路径」的扩展名推断媒体类型：
#   .../proxy/audio?url=xxx   → 末段是 audio，无扩展名 → ProgressiveMediaSource
#   → 把 m3u8 playlist 文本当音频解码 → UnrecognizedInputFormat → HLS 电台必挂
# 因此提供带 .m3u8 后缀的等价入口，客户端（老 APK）可直接下发给 ExoPlayer，
# 使其正确走 HlsMediaSource；分片仍由本端点重写为 /proxy/audio?url=... 回指自身。
# 注意：nginx 的 location /proxy/ 是前缀匹配，本别名无需改动 nginx 配置。
# ============================================================
def _looks_like_svg(url: str, ct: str) -> bool:
    """粗略判定上游响应是否为 SVG 图标（用于栅格化兜底）。"""
    if ct and "svg" in (ct or "").lower():
        return True
    if url:
        _path = url.split("?")[0].lower()
        if _path.endswith(".svg") or ".svg." in _path:
            return True
    return False


def _rasterize_svg_to_png(raw: bytes, size: int = 128):
    """把 SVG 字节栅格化为 size×size 的 PNG；无 cairosvg 或渲染失败返回 None。

    懒加载 cairosvg：仅疑似 SVG 的请求才会触发本函数，库缺失时优雅降级为 None，
    不影响音频等其它路径（调用方会原样透传）。
    """
    try:
        import cairosvg  # noqa: 仅在 SVG 请求时导入，缺失不污染其它路径
    except Exception:
        return None
    try:
        return cairosvg.svg2png(bytestring=raw, output_width=size, output_height=size)
    except Exception:
        return None


# ============================================================
# 实时收听汇聚点（范围 B：Node proxy + CF Worker 上报）
# 各音频转发点转发期间周期性 upsert listening_active，
# admin 仪表盘读「最近 90s 活跃」即得当前在线收听估算（流经 proxy/CF 的下界）。
# session_key 用「source|client_ip|url_host」折叠 HLS 分片（同台 m3u8+segment 同 host → 1 session），
# 防止 segment 轮询把台数/会话数刷虚高。
# ============================================================
_LA_DDL = """CREATE TABLE IF NOT EXISTS listening_active (
    session_key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    client_ip TEXT NOT NULL,
    url TEXT,
    url_host TEXT,
    station_uuid TEXT,
    last_seen TIMESTAMP NOT NULL DEFAULT NOW(),
    created_at TIMESTAMP NOT NULL DEFAULT NOW());"""
_LA_IDX = "CREATE INDEX IF NOT EXISTS idx_la_last_seen ON listening_active(last_seen)"


def _upsert_active_row(session_key, source, client_ip, url, station_uuid, url_host):
    """同步写库（在 async handler 里经 asyncio.to_thread 调用）。惰性建表兜底。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(_LA_DDL)
            cur.execute(_LA_IDX)
            cur.execute(
                """INSERT INTO listening_active(session_key, source, client_ip, url, url_host, station_uuid, last_seen)
                   VALUES (%s,%s,%s,%s,%s,%s, NOW())
                   ON CONFLICT (session_key) DO UPDATE
                     SET last_seen = NOW(), source = EXCLUDED.source,
                         url = EXCLUDED.url, url_host = EXCLUDED.url_host,
                         station_uuid = EXCLUDED.station_uuid""",
                (session_key, source, client_ip, url, url_host, station_uuid),
            )
        conn.commit()
    finally:
        conn.close()


@app.post("/api/telemetry/active")
async def telemetry_active(request: Request):
    """范围 B 实时收听上报端点（供 proxy-server / cf-worker 调用）。

    配了 env BR_TELEMETRY_KEY 则强校验 X-Br-Telemetry-Key，避免外部刷表；
    未配置 key 时放行（本地/过渡态），避免忘配导致全链路挂掉。"""
    key = os.environ.get("BR_TELEMETRY_KEY", "")
    provided = request.headers.get("X-Br-Telemetry-Key", "")
    if key and provided != key:
        raise HTTPException(status_code=403, detail="invalid telemetry key")
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="bad json body")
    if not isinstance(body, dict):
        body = {}
    source = str(body.get("source") or "proxy")[:16]
    client_ip = str(body.get("client_ip") or "").strip()[:64]
    if not client_ip:
        xff = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        client_ip = xff or (request.client.host if request.client else "")
    url = str(body.get("url") or "")[:512]
    station_uuid = str(body.get("station_uuid") or "")[:64]
    url_host = ""
    # blob:/data: 是 MSE/本地对象地址，没有真实 host，不能当成「一台」
    if url and not url.startswith(("blob:", "data:")):
        try:
            url_host = urlparse(url).netloc or ""
        except Exception:
            url_host = ""
    if source == "web":
        # 客户端心跳：一个人只保留一条会话，切台只更新当前台，
        # 否则切 N 次台就会在 5 分钟窗口里堆出 N 条「会话/N 台」。
        session_key = ("web|%s" % client_ip)[:1024]
    else:
        # proxy / cf：同 IP 的不同目标主机（HLS 播放列表与分片常不在同一域名）分开记，
        # 台数由后台优先按 station_uuid 去重，见 admin_server.get_realtime_listeners
        ident = station_uuid or url_host or "unknown"
        session_key = ("%s|%s|%s" % (source, client_ip, ident))[:1024]
    await asyncio.to_thread(_upsert_active_row, session_key, source, client_ip, url, station_uuid, url_host)
    return {"status": "ok", "session_key": session_key[:80]}


@app.get("/proxy/audio")
@app.get("/proxy/audio.m3u8")
async def proxy_audio(url: str = Query(..., description="要代理的音频 URL"),
                      sig: str = Query("", description="URL 绑定签名（可选；缺省时走来源白名单）"),
                      request: Request = None):
    """
    音频代理端点。
    获取目标音频流，设置正确的 CORS 头，流式转发给前端。
    支持 AAC/MP3/OGG 等格式，支持 Range 请求。
    """
    # 1. 验证 URL
    decoded_url = url
    try:
        parsed = urlparse(decoded_url)
        if not parsed.scheme or not parsed.netloc:
            raise ValueError("Invalid URL")
        if parsed.scheme not in ("http", "https"):
            raise ValueError("Only http/https schemes allowed")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"无效的 URL: {e}")

    # 1b. 【防盗链】签名优先，其次来源白名单；两者都不满足时按模式处理。
    #     旧 APK 永远不带 sig，靠 Referer/Origin 放行，所以这里不能无条件拒绝。
    global _proxy_reject_count
    if not (sig and hmac.compare_digest(_proxy_sig(decoded_url), sig)):
        if not _proxy_origin_ok(request):
            _proxy_reject_count += 1
            if _PROXY_STRICT:
                logger.warning(f"[ProxyAuth] 拒绝无签名外站请求 #{_proxy_reject_count}: {decoded_url[:80]}")
                raise HTTPException(status_code=403, detail="invalid signature")
            if _proxy_reject_count == 1 or _proxy_reject_count % 200 == 0:
                logger.warning(f"[ProxyAuth] 无签名且非本站来源 #{_proxy_reject_count}（当前为观察模式，已放行）: {decoded_url[:80]}")

    # 2. 上游请求头
    # 使用 minimal User-Agent 避免某些流服务器（如 streamtheworld.com）
    # 在检测到浏览器头后截断流（如 32KB 限制）
    # 但除了 streamtheworld 外的多数流服务器（BBC等）需要浏览器级 UA 才能正常响应，
    # 所以为 streamtheworld 特殊处理使用 minimal UA，其他用浏览器级 UA
    is_streamtheworld = "streamtheworld" in decoded_url.lower()
    if is_streamtheworld:
        upstream_headers = {"User-Agent": "BreezeRadioProxy/1.0"}
    else:
        upstream_headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        }

    # 转发客户端的 Range 头
    if request and request.headers.get("range"):
        upstream_headers["Range"] = request.headers["range"]

    # 【修复 code782】通知栏/迷你条图标也走本代理（客户端 Accept 为 image/*）。
    # 部分 favicon 源站按 Referer/Sec-Fetch 头做防盗链，只带 UA 会被 403
    # （实测 cdn.onlineradiobox.com）；仅对图片请求补头，不影响音频流兼容性。
    # 【修复 Highway Country Radio】部分源站会按 User-Agent 拦截完整 Chrome UA
    # （highwaycountryradio.com 对 "Mozilla/5.0 (Windows NT ... Chrome/120...)" 返回 403，
    # 但对极简 "Mozilla/5.0" 返回 200），故图片请求改用极简 UA，避免被误判为异常客户端。
    _client_accept = (request.headers.get("accept") or "") if request else ""
    if "image/" in _client_accept.lower():
        upstream_headers["Accept"] = _client_accept
        upstream_headers["User-Agent"] = "Mozilla/5.0"
        upstream_headers["Referer"] = f"{parsed.scheme}://{parsed.netloc}/"
        upstream_headers["Sec-Fetch-Dest"] = "image"
        upstream_headers["Sec-Fetch-Mode"] = "no-cors"
        upstream_headers["Sec-Fetch-Site"] = "cross-site"

    # 3. 全局并发闸门 + 上游请求（不在 generator 内部 raise HTTPException）
    #    闸门必须先占：它限的是「同时挂在本端点上的请求数」，含排队等上游的阶段。
    await _acquire_proxy_slot("audio:" + decoded_url)
    _handoff_to_stream = False   # True = 槽位交给 stream_generator 的 finally 释放
    _icon_held = False           # True = 图标子限额也由本请求持有（需成对释放）
    try:
        response_headers = {
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
            "Access-Control-Expose-Headers": "Content-Length, Content-Range, Content-Type",
            # 明确告知前置 nginx（及其它反代）不要缓冲本响应；
            # 否则中间层会把小块合并成整块，重新制造「攒够才转发」的延迟。
            "X-Accel-Buffering": "no",
        }

        # 图标请求走独立短超时池 + 独立子限额，且不重试（重试只会把死源站的占用翻倍）
        is_icon = _is_icon_request(decoded_url, _client_accept)
        if is_icon:
            response_headers["Cache-Control"] = "public, max-age=86400"
            await _acquire_icon_slot("audio-icon:" + decoded_url)
            _icon_held = True

        client = _get_icon_client() if is_icon else _get_proxy_client()
        upstream_host = (parsed.netloc or "").split("@")[-1].split(":")[0].lower()
        slot = await _acquire_host_slot(upstream_host)
        try:
            resp, used_url = await _proxy_send_with_retry(
                client, "GET", decoded_url, upstream_headers,
                attempts=1 if is_icon else 2,
            )
        except Exception as e:
            logger.error(f"[ProxyAudio] 连接上游失败: {decoded_url[:80]} -> {e}")
            raise HTTPException(status_code=504, detail=f"连接上游失败: {e}")
        finally:
            _release_host_slot(slot)

        if resp.status_code >= 400:
            code = resp.status_code
            await resp.aclose()
            mapped = _upstream_status_to_http(code)
            logger.info(f"[ProxyAudio] 上游 {code} -> 客户端 {mapped}: {decoded_url[:80]}")
            raise HTTPException(status_code=mapped, detail=f"源站返回 {code}")

        upstream_ct = resp.headers.get("content-type", "audio/mpeg")
        response_headers["Content-Type"] = upstream_ct

        # 4. SVG favicon 栅格化兜底（第三条修复）。
        #    原生 BitmapFactory 与前端 canvas 均无法解码无内禀尺寸的 SVG，
        #    导致通知栏/迷你条图标留白。探测到 SVG 即栅格化为 PNG 再下发，
        #    使「原生直连兜底」与「JS canvas」两条图标通道都能拿到可解码的 PNG。
        #    仅对疑似 SVG 的请求整包读取并栅格化；音频流（audio/* 且 URL 非 .svg）
        #    不受影响，仍走下方流式透传。
        if _looks_like_svg(used_url or decoded_url, upstream_ct):
            try:
                _svg_raw = await resp.aread()
                _png = _rasterize_svg_to_png(_svg_raw)
                if _png:
                    _hdr = {k: v for k, v in response_headers.items() if k.lower() != "content-type"}
                    logger.info(
                        f"[ProxyAudio] SVG 栅格化为 PNG: {decoded_url[:70]} "
                        f"({len(_svg_raw)}B -> {len(_png)}B)"
                    )
                    return Response(content=_png, status_code=200, headers=_hdr, media_type="image/png")
            except Exception as _e:
                logger.warning(f"[ProxyAudio] SVG 栅格化失败，原样透传: {decoded_url[:70]} -> {_e}")

        # 5. HLS 播放列表特殊处理：必须读全文、重写分片 URI，不能字节透传。
        #    分片常为相对路径，透传会让客户端把分片解析到代理域名下 → 404。
        if _is_hls_playlist(used_url or decoded_url, upstream_ct):
            try:
                raw = await resp.aread()
            except Exception as e:
                logger.error(f"[ProxyAudio] 读取 m3u8 失败: {decoded_url[:80]} -> {e}")
                raise HTTPException(status_code=503, detail=f"读取上游 m3u8 失败: {e}")
            finally:
                try:
                    await resp.aclose()
                except Exception:
                    pass

            text = raw.decode("utf-8", errors="replace")
            if "#EXTM3U" in text:
                rewritten = _rewrite_m3u8(text, used_url or decoded_url)
                logger.info(
                    f"[ProxyAudio] HLS 播放列表重写: {decoded_url[:70]} "
                    f"({len(text)}B -> {len(rewritten)}B)"
                )
                hdr = {k: v for k, v in response_headers.items() if k.lower() != "content-type"}
                return Response(
                    content=rewritten,
                    status_code=200,
                    headers=hdr,
                    media_type="application/vnd.apple.mpegurl",
                )
            # 扩展名/Content-Type 像 HLS 但内容不是播放列表 → 原样返回，避免误伤
            logger.warning(f"[ProxyAudio] 无 #EXTM3U 标识，按原始流返回: {decoded_url[:70]}")
            hdr = {k: v for k, v in response_headers.items() if k.lower() != "content-type"}
            return Response(content=raw, status_code=200, headers=hdr, media_type=upstream_ct)

        async def stream_generator(resp=resp):
            try:
                # 【关键·勿改】实时透传：chunk_size 必须保持 None（不传）。
                # httpx 的 ByteChunker 只有在缓冲区攒满 chunk_size 时才吐出内容
                # （httpx 0.28.1 _decoders.ByteChunker.decode：`if self._buffer.tell() >= self._chunk_size`），
                # 因此 chunk_size=65536 会把无限流变成「每 65536/字节率 秒才发一坨」：
                # 64kbps→8.1s、128kbps→4.0s（2026-09-27 实测，直连上游则是连续 1254B 小包）。
                # 该节奏的实测危害（客户端真实表现）：
                #   ① 起播慢 —— ExoPlayer 起播需缓冲 2.5~3s 音频
                #      （RadioService.BUFFER_LEVEL_PARAMS 第 3 列），但这段数据要等
                #      首块攒满才送达，起播被推迟到「首个 64KB 到达」时刻。
                #   ② 零缓冲余量 —— 块内音频时长≈一个周期（64kbps 下都是 8.2s），
                #      网络层没有任何提前量，缓冲条长期贴 0，抗抖动能力≈0；
                #      一旦触发重缓冲，需再攒 5~10s 音频（= 又一个周期）才能恢复。
                # 注：不会触发客户端读超时（Android 为 30/35/45s，
                #    见 RadioService.BUFFER_LEVEL_READ_TIMEOUT，远大于 8.2s 空档）。
                # chunk_size=None 时 decode() 直接 `return [content]`，
                # 上游有多少字节就立刻转发多少，TTFB=上游首字节。
                async for chunk in resp.aiter_bytes():
                    yield chunk
            except Exception as e:
                logger.error(f"[ProxyAudio] 流式转发中断: {decoded_url[:80]} -> {e}")
            finally:
                try:
                    await resp.aclose()
                except Exception:
                    pass
                if _icon_held:
                    _release_icon_slot()
                _release_proxy_slot()   # 【必须】流结束/客户端断开时归还全局槽位

        _handoff_to_stream = True
        return StreamingResponse(
            stream_generator(),
            status_code=resp.status_code if resp.status_code >= 200 else 200,
            headers=response_headers,
            media_type=upstream_ct,
        )
    finally:
        if not _handoff_to_stream:
            if _icon_held:
                _release_icon_slot()
            _release_proxy_slot()


@app.options("/proxy/audio")
@app.options("/proxy/audio.m3u8")
async def proxy_audio_options():
    """CORS preflight"""
    return Response(
        status_code=204,
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
            "Access-Control-Max-Age": "86400",
        },
    )


@app.head("/proxy/audio")
@app.head("/proxy/audio.m3u8")
async def proxy_audio_head(url: str = Query(..., description="要代理的音频 URL"), request: Request = None):
    """
    音频代理 HEAD 端点。
    只返回响应头，不返回数据体。
    """
    decoded_url = url
    try:
        parsed = urlparse(decoded_url)
        if not parsed.scheme or not parsed.netloc:
            raise ValueError("Invalid URL")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"无效的 URL: {e}")

    upstream_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "*/*",
        "Referer": f"{parsed.scheme}://{parsed.netloc}/",
    }
    try:
        await _acquire_proxy_slot("head:" + decoded_url)
        try:
            async with httpx.AsyncClient(verify=False, follow_redirects=True, timeout=httpx.Timeout(10.0)) as client:
                resp, used_url = await _proxy_send_with_http_fallback(client, "HEAD", decoded_url, upstream_headers)
                # 注意：Content-Length 只在有有效值时才写入，否则空串头会让 h11/uvicorn
                # 在协议层判定非法头直接断开连接（表现为 HEAD 请求 Empty reply / nginx 502）。
                resp_headers = {
                    "Content-Type": resp.headers.get("content-type", "audio/mpeg"),
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
                    "Access-Control-Allow-Headers": "Range, Content-Type",
                }
                upstream_cl = resp.headers.get("content-length")
                if upstream_cl and upstream_cl.isdigit():
                    resp_headers["Content-Length"] = upstream_cl
                return Response(status_code=resp.status_code, headers=resp_headers)
        finally:
            _release_proxy_slot()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=504, detail=f"上游请求失败: {e}")


# ============================================================
# 图标按需代理端点：/proxy/icon?url=ENCODED_FAVICON
# 与批量预取(icon_fetcher)共用同一套抓取/转码/落盘；落盘路径与静态
# /icons/<hash>.png 完全一致——首次未命中时抓取一次并落盘，之后所有客户端
# （含本次）直接命中 nginx 静态，不再过应用。
# 客户端永远先试静态 /icons/（命中即返回），仅 404 才到本端点；本端点对未命中
# 做 SSRF 校验 + 三出口抓取 + 转 PNG + 落盘，失败返回 404 由前端 onerror 兜底 app-icon。
# SVG 由 icon_fetcher 跳过(state=skip)，前端走专属 /proxy/audio + canvas 栅格化路径。
# ============================================================
_ICON_CACHE_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
}
_icon_lock = threading.Lock()
_icon_events = {}


@app.get("/proxy/icon")
async def proxy_icon(url: str = Query(..., description="要代理的电台图标 URL")):
    if not url or not re.match(r"^https?://", url, re.I):
        raise HTTPException(status_code=400, detail="invalid url")

    from icon_fetcher import icon_abspath, icon_hash, resolve_verdict, fetch_icon, write_png

    # 已落盘（重复请求 / 缓存穿透时直接读盘返回，省一次抓取）
    abspath = icon_abspath(url)
    if os.path.exists(abspath):
        return FileResponse(abspath, media_type="image/png", headers=_ICON_CACHE_HEADERS)

    await _acquire_proxy_slot("icon:" + url)
    _icon_held = False
    try:
        await _acquire_icon_slot("icon:" + url)
        _icon_held = True
        # SSRF 防护：拒绝内网 / 不可解析主机（private / dns_fail / dns_timeout）
        verdict, _ = await asyncio.to_thread(resolve_verdict, url)
        if verdict != "ok":
            raise HTTPException(status_code=404, detail="unreachable host")

        # 防缓存击穿：同一未命中 URL 并发时，后到的等创建者抓取完成再读盘；
        # 创建者成功则文件已落盘，失败则统一 404 交给前端兜底。
        key = icon_hash(url)
        with _icon_lock:
            ev = _icon_events.get(key)
            created = ev is None
            if created:
                ev = threading.Event()
                _icon_events[key] = ev
        try:
            if not created:
                # 【关键】必须丢到线程里等：threading.Event.wait() 直接调用会阻塞
                # 整个事件循环（最长 25s）——那一刻全站 API 一起卡死。
                await asyncio.to_thread(ev.wait, 25)
                if os.path.exists(abspath):
                    return FileResponse(abspath, media_type="image/png", headers=_ICON_CACHE_HEADERS)
                raise HTTPException(status_code=404, detail="icon fetch failed")
            # 创建者：抓取 + 转 PNG + 落盘（落盘路径 == 静态 /icons/<hash>.png）
            res = await asyncio.to_thread(fetch_icon, url, 6.0, 8.0)
            if res.get("state") == "ok" and res.get("data"):
                await asyncio.to_thread(write_png, url, res["data"])
                return Response(res["data"], media_type="image/png", headers=_ICON_CACHE_HEADERS)
            raise HTTPException(status_code=404, detail="icon fetch failed")
        finally:
            with _icon_lock:
                _icon_events.pop(key, None)
            ev.set()
    finally:
        if _icon_held:
            _release_icon_slot()
        _release_proxy_slot()


# ============================================================
# monogram 按需端点：/proxy/monogram?name=ENCODED_STATION_NAME
# 无图标台的「单字 monogram」服务端渲染：与客户端 www/favicon-resolver.js
# _favMonoDataUrl 同一视觉契约（台名首字 + 台名 hash 渐变圆角磁贴）。
# 用途限定「系统侧按 URL 直拉 artwork」的场景（data: dataURL 不可用）：
#   - iOS 锁屏/控制中心「正在播放」（WebKit 直接拉 artwork URL，不经过页面）
#   - Web mediaSession artwork（同上）
# 页面卡片/迷你栏仍用客户端 SVG dataURL（零请求），两者同字母同底色同圆角：
#   首字 = 去前导空白后首个 Unicode 字母/数字（拉丁小写转大写）；
#   hue  = FNV-1a 32bit（UTF-16 码元，与客户端 _favNameHash 同源）% 360；
#   底色 = 对角双段 hsl 渐变 (hue,62%,42%) → ((hue+42)%360,68%,58%)；
#   圆角 rx=28/128、白字 95% 不透明、字号 62/128（客户端 SVG 128 坐标等比放大）。
# 渲染结果落盘 /icons/mono/<md5(name)>.png（全环境共用图标库，nginx 静态直出，
# 此后不过应用、immutable 长缓存）。纯本地渲染：无外发请求、无 SSRF 面。
# 字体：CJK 首字用 wqy-microhei（需 apt install fonts-wqy-microhei，服务器无内置
# CJK 字体），其余拉丁/符号用 DejaVu Sans Bold（与客户端系统 sans 字形族一致）。
def _fav_name_hash_py(name: str) -> int:
    """客户端 www/favicon-resolver.js _favNameHash 同源：FNV-1a 32bit over UTF-16 码元"""
    h = 2166136261
    buf = name.encode("utf-16-le")
    for i in range(0, len(buf), 2):
        h ^= buf[i] | (buf[i + 1] << 8)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def _fav_mono_letter_py(name: str) -> str:
    """客户端 _favMonoLetter 同源：去前导空白取首个 Unicode 字母/数字；拉丁小写转大写"""
    import unicodedata
    n = name.lstrip()
    if not n:
        return ""
    for ch in n:
        if ch.isalpha() or unicodedata.category(ch).startswith("N"):
            return ch.upper() if "a" <= ch <= "z" else ch
    return n[0]


def _render_mono_png(name: str, size: int = 512) -> bytes:
    """按上述契约渲染 monogram PNG（512：锁屏/大窗放大清晰，与原生 512 口径同）"""
    import colorsys
    import tempfile
    from PIL import Image, ImageDraw, ImageFont
    letter = _fav_mono_letter_py(name)
    hue = _fav_name_hash_py(name) % 360
    hue2 = (hue + 42) % 360
    c1 = tuple(int(round(v * 255)) for v in colorsys.hls_to_rgb(hue / 360.0, 0.42, 0.62))
    c2 = tuple(int(round(v * 255)) for v in colorsys.hls_to_rgb(hue2 / 360.0, 0.58, 0.68))
    s = size
    denom = 2 * (s - 1)
    base = Image.new("RGB", (s, s))
    bp = base.load()
    for y in range(s):
        t_row = y * 255
        for x in range(s):
            t = (x + t_row) // denom if denom else 0
            t = min(255, t)
            bp[x, y] = (c1[0] + (c2[0] - c1[0]) * t // 255,
                        c1[1] + (c2[1] - c1[1]) * t // 255,
                        c1[2] + (c2[2] - c1[2]) * t // 255)
    img = base.convert("RGBA")
    # 圆角（客户端 SVG rect rx=28 / 128 边长）
    rmask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(rmask).rounded_rectangle([0, 0, s - 1, s - 1],
                                            radius=int(round(28.0 / 128 * s)), fill=255)
    img.putalpha(rmask)
    if letter:
        cjk = ("\u3400" <= letter <= "\u9fff") or ("\uf900" <= letter <= "\ufaff")
        cjk_fonts = ["/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
                     "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"]
        latin_fonts = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                       "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]
        font = None
        for fp in (cjk_fonts + latin_fonts) if cjk else latin_fonts:
            try:
                font = ImageFont.truetype(fp, int(round(62.0 / 128 * s)))
                break
            except OSError:
                continue
        if font is None:
            font = ImageFont.load_default()
        # 白字 95%（客户端 fill-opacity 0.95）；锚点 x=64/128 水平居中、y=68/128 垂直居中
        txt = Image.new("L", (s, s), 0)
        ImageDraw.Draw(txt).text((s // 2, int(round(68.0 / 128 * s))), letter,
                                 font=font, fill=242, anchor="mm")
        white = Image.new("RGBA", (s, s), (255, 255, 255, 255))
        img = Image.composite(white, img, txt)
    fd = tempfile.NamedTemporaryFile(delete=False, suffix=".png")
    tmp_path = fd.name
    fd.close()
    img.save(tmp_path, "PNG")
    with open(tmp_path, "rb") as f:
        data = f.read()
    os.remove(tmp_path)
    return data


@app.get("/proxy/monogram")
async def proxy_monogram(name: str = Query(..., description="台名（monogram 首字与底色）")):
    if not name or not name.strip() or len(name) > 120:
        raise HTTPException(status_code=404, detail="invalid name")
    from icon_fetcher import ICON_ROOT
    key = hashlib.md5(name.encode("utf-8")).hexdigest()
    mono_dir = os.path.join(ICON_ROOT, "mono")
    abspath = os.path.join(mono_dir, key + ".png")
    if os.path.exists(abspath):
        return FileResponse(abspath, media_type="image/png", headers=_ICON_CACHE_HEADERS)
    await _acquire_proxy_slot("monogram:" + name)
    _icon_held = False
    try:
        await _acquire_icon_slot("monogram:" + name)
        _icon_held = True
        # 防缓存击穿：同名并发首渲时，后到的等创建者（与 /proxy/icon 同模式）
        ev_key = "mono:" + key
        with _icon_lock:
            ev = _icon_events.get(ev_key)
            created = ev is None
            if created:
                ev = threading.Event()
                _icon_events[ev_key] = ev
        try:
            if not created:
                # 同上：绝不能直接 ev.wait()，会阻塞事件循环
                await asyncio.to_thread(ev.wait, 20)
                if os.path.exists(abspath):
                    return FileResponse(abspath, media_type="image/png", headers=_ICON_CACHE_HEADERS)
                raise HTTPException(status_code=404, detail="monogram render failed")
            data = await asyncio.to_thread(_render_mono_png, name)
            os.makedirs(mono_dir, exist_ok=True)
            with open(abspath, "wb") as f:
                f.write(data)
            return Response(data, media_type="image/png", headers=_ICON_CACHE_HEADERS)
        finally:
            with _icon_lock:
                _icon_events.pop(ev_key, None)
            ev.set()
    finally:
        if _icon_held:
            _release_icon_slot()
        _release_proxy_slot()


@app.get("/proxy/page")
async def proxy_page(url: str = Query(..., description="要代理的目标页面 URL"), request: Request = None):
    """
    页面代理端点。
    获取目标页面，剥离阻止 iframe 内嵌的 HTTP 响应头，重写相对 URL 为绝对 URL。
    前端 iframe 加载此端点返回的 HTML，即可绕过 X-Frame-Options 限制。
    """
    # 1. 验证 URL
    decoded_url = url
    try:
        parsed = urlparse(decoded_url)
        if not parsed.scheme or not parsed.netloc:
            raise ValueError("Invalid URL")
        if parsed.scheme not in ("http", "https"):
            raise ValueError("Only http/https schemes allowed")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"无效的 URL: {e}")

    # 2. 使用 httpx 获取目标页面
    try:
        async with httpx.AsyncClient(
            follow_redirects=True,
            timeout=15.0,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            },
        ) as client:
            resp = await client.get(decoded_url)

        if resp.status_code >= 400:
            return Response(
                content=f"<html><body><h3>代理错误</h3><p>目标服务器返回状态码: {resp.status_code}</p></body></html>",
                media_type="text/html; charset=utf-8",
                status_code=502,
            )

        content_type = resp.headers.get("content-type", "")

        # 3. 如果是 HTML，重写相对 URL + 注入 base 标签
        if "text/html" in content_type:
            soup = BeautifulSoup(resp.text, "html.parser")

            # 构建 base URL（用于相对路径解析）
            base_url = f"{parsed.scheme}://{parsed.netloc}/"

            # 已有 base 标签则更新，否则新建
            base_tag = soup.find("base")
            if base_tag:
                base_tag["href"] = base_url
            else:
                base = soup.new_tag("base", href=base_url)
                if soup.head:
                    soup.head.insert(0, base)

            # 重写所有标签的 URL 属性（href, src, action, srcset, data-* 等）
            _rewrite_urls(soup, base_url)

            # 剥离 target="_blank"/"_top"/"_parent"，防止新标签页或顶部导航跳出 iframe
            for tag in soup.find_all(target=True):
                if tag.get("target", "").lower() in ("_blank", "_top", "_parent"):
                    del tag["target"]

            # 注入导航代理脚本（拦截 window.open 和链接点击，使所有导航走代理）
            nav_script = soup.new_tag("script")
            nav_script.string = """
(function(){
  var PREFIX = '/proxy/page?url=';
  function toProxy(u){
    if(!u||u.indexOf('data:')===0||u.indexOf('javascript:')===0||u.indexOf('mailto:')===0) return u;
    if(u.indexOf(PREFIX)>=0) return u;
    var a=document.createElement('a'); a.href=u;
    return PREFIX+encodeURIComponent(a.href);
  }
  window.open=function(u){if(u)window.location.href=toProxy(u);return window;};
  document.addEventListener('click',function(e){
    var el=e.target; while(el&&el.tagName!=='A') el=el.parentNode;
    if(el&&el.tagName==='A'&&el.href&&!e.defaultPrevented){
      var h=el.getAttribute('href');
      if(h&&h.charAt(0)!=='#'&&h.indexOf('javascript:')!==0&&h.indexOf('mailto:')!==0){
        e.preventDefault(); window.location.href=toProxy(el.href);
      }
    }
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target;
    if(f&&f.tagName==='FORM'){
      var a=f.getAttribute('action');
      if(a&&a.charAt(0)!=='#'&&a.indexOf('javascript:')!==0){
        e.preventDefault();
        var el=document.createElement('a'); el.href=a;
        window.location.href=toProxy(el.href);
      }
    }
  },true);
})();
"""
            if soup.body:
                soup.body.append(nav_script)
            else:
                soup.append(nav_script)

            # 提取 HTML 字符串
            body = str(soup)

            return Response(
                content=body,
                media_type="text/html; charset=utf-8",
                headers={
                    "Access-Control-Allow-Origin": "*",
                    "X-Proxy-By": "BR-PageProxy",
                },
            )

        else:
            # 非 HTML（图片、CSS、JS 等）→ 透传代理
            return Response(
                content=resp.content,
                media_type=content_type or "application/octet-stream",
                headers={
                    "Cache-Control": "public, max-age=3600",
                    "Access-Control-Allow-Origin": "*",
                    "X-Proxy-By": "BR-PageProxy",
                },
            )

    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="请求目标页面超时")
    except httpx.RequestError as e:
        raise HTTPException(status_code=502, detail=f"代理请求失败: {e}")


def _rewrite_urls(soup: BeautifulSoup, base_url: str):
    """重写 HTML 中所有相对 URL 为绝对 URL"""
    # 确保 base_url 末尾有 /
    if not base_url.endswith("/"):
        base_url += "/"

    def make_abs(url_str: str) -> str:
        if not url_str or url_str.startswith("data:") or url_str.startswith("javascript:") or url_str.startswith("mailto:"):
            return url_str
        if url_str.startswith("//"):
            return "https:" + url_str
        if url_str.startswith("http://") or url_str.startswith("https://"):
            return url_str
        # 绝对路径 /path 或相对路径
        if url_str.startswith("/"):
            parsed = urlparse(base_url)
            return f"{parsed.scheme}://{parsed.netloc}{url_str}"
        else:
            return base_url.rstrip("/") + "/" + url_str.lstrip("/")

    # href 属性
    for tag in soup.find_all(href=True):
        tag["href"] = make_abs(tag["href"])

    # src 属性
    for tag in soup.find_all(src=True):
        tag["src"] = make_abs(tag["src"])

    # action 属性
    for tag in soup.find_all(action=True):
        tag["action"] = make_abs(tag["action"])

    # srcset 属性（逗号分隔的多分辨率图片）
    for tag in soup.find_all(srcset=True):
        parts = tag["srcset"].split(",")
        rewritten = []
        for part in parts:
            part = part.strip()
            if part:
                url_part = part.split()[0]
                rest = part[len(url_part):]
                rewritten.append(make_abs(url_part) + rest)
        tag["srcset"] = ", ".join(rewritten)


# ============================================================
# Geo 语言推荐 — 根据 IP 地址推荐电台语言
# ============================================================

@app.get("/api/v1/geo/language")
def geo_language(request: Request):
    """
    根据用户 IP 和 Accept-Language 头推荐对应语言的电台列表。
    返回: { "language": "chinese", "language_code": "zh", "country": "CN", ... }
    """
    # 获取客户端真实 IP（优先 X-Forwarded-For，其次 X-Real-IP，最后直连 IP）
    forwarded = request.headers.get("X-Forwarded-For", "")
    real_ip = request.headers.get("X-Real-IP", "")
    client_ip = (
        forwarded.split(",")[0].strip()
        or real_ip
        or request.client.host
        or ""
    )

    accept_lang = request.headers.get("Accept-Language", "")
    result = recommend_language(client_ip, accept_lang)
    return result


@app.get("/api/v1/geo/reverse")
def geo_reverse(
    request: Request,
    lat: float = Query(..., description="纬度"),
    lon: float = Query(..., description="经度"),
):
    """按 GPS 坐标反查地区，供浏览器定位使用。

    反查失败返回 503，由前端回退到 /geo/language 的 IP 定位，
    不会让"附近电台"功能整体失效。
    """
    geo = geo_regions.reverse_geocode(lat, lon)
    if not geo or not geo.get("country"):
        raise HTTPException(503, "坐标反查失败")

    accept_lang = request.headers.get("Accept-Language", "")
    result = recommend_language(
        "",
        accept_lang,
        country_override=geo["country"],
        state_override=("", geo.get("state") or ""),
    )
    result["source"] = "gps"
    return result


# ============================================================
# 电台登记 — 用户提交新电台
# ============================================================

class StationSubmission(BaseModel):
    name: str
    url: str
    homepage: str = ""
    favicon: str = ""
    countrycode: str = ""
    language: str = ""
    codec: str = ""
    bitrate: int = 0
    tags: str = ""
    description: str = ""
    submitter_name: str = ""
    submitter_email: str = ""
    timezone: str = ""
    broadcast_start: str = ""
    broadcast_end: str = ""


class StationReport(BaseModel):
    """用户举报问题电台（App Store 1.2 内容治理）"""
    station_uuid: str = ""
    station_name: str = ""
    reason: str                       # nsfw / violence / copyright / broken / other
    detail: str = ""
    contact_email: str = ""           # 举报人联系邮箱（必填：处理结果反馈用）
    device_id: str = ""


class DeleteAccountConfirm(BaseModel):
    """注销账号的确认载荷：confirm 必须为 DELETE，防前端误触
    （App Store 5.1.1(v) 要求提供自助账号删除）"""
    confirm: str = ""


def validate_station_url(url: str) -> dict:
    """验证电台URL是否可访问"""
    try:
        with httpx.Client(follow_redirects=True, timeout=8.0) as client:
            resp = client.head(url, headers={"User-Agent": "BreezeRadio/1.0"})
            ct = resp.headers.get("content-type", "").lower()
            if resp.status_code >= 400:
                resp = client.get(url, headers={"User-Agent": "BreezeRadio/1.0", "Range": "bytes=0-1023"})
            
            ok = resp.status_code in (200, 206)
            codec = ""
            bitrate = 0
            
            if "audio" in ct or "mpeg" in ct:
                codec = "MP3" if "mpeg" in ct else ct.split("/")[-1].upper()
            elif "ogg" in ct:
                codec = "OGG"
            elif "aac" in ct:
                codec = "AAC"
            
            icy_br = resp.headers.get("icy-br", "")
            if icy_br and icy_br.isdigit():
                bitrate = int(icy_br)
            
            return {"ok": ok, "codec": codec, "bitrate": bitrate, "content_type": ct}
    except httpx.TimeoutException:
        return {"ok": False, "detail": "连接超时"}
    except Exception as e:
        return {"ok": False, "detail": str(e)[:100]}


# ============================================================
# 电台举报（App Store 1.2 内容治理：用户提供举报渠道）
# ============================================================

_REPORT_REASONS = {"nsfw", "violence", "copyright", "broken", "other"}
# 联系邮箱格式：x@y.z 形式（举报结果反馈到该邮箱；宽松校验，防明显乱填）
_REPORT_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


@app.post("/api/v1/stations/report")
def report_station(rep: StationReport, request: Request):
    """用户举报问题电台（匿名可用，不要求登录；联系邮箱尽力收集）。

    - reason 白名单校验，detail 截断 500 字，防滥用
    - contact_email：前端新版必填（用于反馈处理结果）；服务端宽松——非空时校验
      格式、空值放行。理由：生产 www 尚未整包更新，存量旧前端/旧包不带该字段，
      服务端强制会把她们的举报渠道打挂；邮箱质量由新前端 UI 保证
    - （station_uuid, device_id）唯一索引：同设备对同一台仅记录一次，
      重复提交返回幂等成功；对未入库电台也接受举报（station_id 为空）
    - ip 仅内部风控存底，不下发任何前端
    """
    reason = (rep.reason or "").strip().lower()
    if reason not in _REPORT_REASONS:
        raise HTTPException(400, "无效的举报类型")
    suuid = (rep.station_uuid or "").strip()[:64]
    sname = (rep.station_name or "").strip()[:300]
    if not suuid and not sname:
        raise HTTPException(400, "缺少电台标识")
    contact_email = (rep.contact_email or "").strip().lower()[:254]
    if contact_email and not _REPORT_EMAIL_RE.match(contact_email):
        raise HTTPException(400, "请填写有效的联系邮箱")
    device_id = (rep.device_id or "").strip()[:64]
    detail = (rep.detail or "").strip()[:500]

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            station_id = None
            if suuid:
                # 只有合法的UUID格式才尝试关联stations表
                import re
                uuid_pattern = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
                if uuid_pattern.match(suuid):
                    try:
                        cur.execute("SELECT id FROM stations WHERE station_uuid = %s LIMIT 1", (suuid,))
                        r = cur.fetchone()
                        station_id = r[0] if r else None
                    except Exception:
                        station_id = None
            duplicate = False
            try:
                cur.execute(
                    """INSERT INTO station_reports
                       (station_uuid, station_id, station_name, reason, detail, contact_email, device_id, ip_address)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                    (suuid, station_id, sname, reason, detail, contact_email, device_id,
                     _extract_client_ip(request)),
                )
            except psycopg2.errors.UniqueViolation:
                conn.rollback()
                duplicate = True
        conn.commit()
        return {
            "status": "ok",
            "duplicate": duplicate,
            "message": ("你已举报过该电台，我们会尽快核实处理" if duplicate
                        else "已收到举报，我们将在 24 小时内核实处理，处理结果会发送到你的邮箱"),
        }
    finally:
        conn.close()


def filter_content(text: str) -> dict:
    """内容筛选：检查垃圾关键词、有害内容"""
    if not text:
        return {"ok": True, "reason": ""}
    
    text_lower = text.lower()
    
    # 垃圾关键词（中英文）
    spam_keywords = [
        "赌博", "博彩", "彩票", "赌球", "赌马", "六合彩", "时时彩",
        "成人", "色情", "裸聊", "约炮", "一夜情", "援交",
        "枪支", "毒品", "冰毒", "大麻", "海洛因",
        "代办证件", "假证", "发票", "洗钱",
        "代开发票", "信用卡套现", "网贷", "高利贷",
        "刷单", "兼职日赚", "日入过万", "躺赚",
        "vpn", "翻墙", "科学上网", "梯子",
        "hack", "crack", "keygen", "serial",
        "casino", "gambling", "porn", "xxx", "adult",
        "drug", "gun", "weapon", "counterfeit",
        "money laundering", "fake id",
    ]
    
    for keyword in spam_keywords:
        if keyword in text_lower:
            return {"ok": False, "reason": f"包含违规内容: {keyword}"}
    
    # 检查是否全是数字或无意义字符
    if len(text.strip()) < 2:
        return {"ok": False, "reason": "名称过短"}
    
    # 检查是否包含过多特殊字符
    special_count = sum(1 for c in text if not c.isalnum() and not c.isspace() and c not in "-_.&()+/':,")
    if special_count > len(text) * 0.3:
        return {"ok": False, "reason": "包含过多特殊字符"}
    
    return {"ok": True, "reason": ""}


_REGISTER_TOGGLE_CACHE = {"ts": 0.0, "value": None}


def _station_register_enabled() -> bool:
    """「新台登记」开关（admin_settings 单库共享；30 秒缓存，admin 改后最多 30s 生效）。

    管理后台只有一个实例，沙箱/生产 API 共读同一行；表或行缺失时默认开启。
    """
    now = time.time()
    if _REGISTER_TOGGLE_CACHE["value"] is None or now - _REGISTER_TOGGLE_CACHE["ts"] > 30:
        value = None
        try:
            conn = get_conn()
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT value FROM admin_settings WHERE key = 'station_register_enabled'")
                    row = cur.fetchone()
                value = True if row is None else (row[0] or "true").strip().lower() != "false"
            finally:
                conn.close()
        except Exception:
            value = True
        _REGISTER_TOGGLE_CACHE.update(ts=now, value=value)
    return _REGISTER_TOGGLE_CACHE["value"]


@app.post("/api/v1/stations/register")
def register_station(sub: StationSubmission):
    """用户提交新电台登记 - 转人工审核（admin 后台通过后写入 stations 表）"""
    if not _station_register_enabled():
        raise HTTPException(503, "新台登记已暂停，请稍后再试")
    name = sub.name.strip()
    url = sub.url.strip()
    if not name or not url:
        raise HTTPException(400, "电台名称和直播流地址为必填项")
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "直播流地址必须以 http:// 或 https:// 开头")

    # 1. 内容筛选
    name_check = filter_content(name)
    if not name_check["ok"]:
        raise HTTPException(400, f"电台名称不符合要求: {name_check['reason']}")
    
    desc_check = filter_content(sub.description)
    if not desc_check["ok"]:
        raise HTTPException(400, f"电台描述不符合要求: {desc_check['reason']}")
    
    tags_check = filter_content(sub.tags)
    if not tags_check["ok"]:
        raise HTTPException(400, f"电台标签不符合要求: {tags_check['reason']}")

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 2. 重复检查
            cur.execute("SELECT id, name FROM stations WHERE url = %s OR url_resolved = %s LIMIT 1", (url, url))
            existing = cur.fetchone()
            if existing:
                raise HTTPException(409, f"该电台已收录（ID: {existing[0]}, 名称: {existing[1]}）")

            cur.execute(
                "SELECT id FROM station_submissions WHERE url = %s AND status = 'approved' LIMIT 1",
                (url,),
            )
            dup = cur.fetchone()
            if dup:
                raise HTTPException(409, f"该电台已通过审核（提交编号: {dup[0]}）")

            # 名称查重：同名且同国家（或均无国家）视为重复
            if sub.countrycode:
                cur.execute(
                    "SELECT id, name FROM stations WHERE is_active = TRUE AND LOWER(name) = LOWER(%s) AND countrycode = %s LIMIT 1",
                    (name, sub.countrycode),
                )
            else:
                cur.execute(
                    "SELECT id, name FROM stations WHERE is_active = TRUE AND LOWER(name) = LOWER(%s) AND (countrycode IS NULL OR countrycode = '') LIMIT 1",
                    (name,),
                )
            existing_name = cur.fetchone()
            if existing_name:
                raise HTTPException(409, f"该名称电台已收录（ID: {existing_name[0]}, 名称: {existing_name[1]}）")

            # 3. URL 验证
            url_check = validate_station_url(url)
            if not url_check["ok"]:
                # URL 验证失败，记录到 station_submissions 但标记为 rejected
                country_names = {
                    "CN": "China", "TW": "Taiwan, Province of China", "HK": "Hong Kong", "JP": "Japan",
                    "KR": "South Korea", "US": "United States", "GB": "United Kingdom",
                    "DE": "Germany", "FR": "France", "RU": "Russia", "ES": "Spain",
                    "PT": "Portugal", "IT": "Italy", "NL": "Netherlands", "SE": "Sweden",
                    "NO": "Norway", "DK": "Denmark", "FI": "Finland", "PL": "Poland",
                    "CZ": "Czech Republic", "AT": "Austria", "CH": "Switzerland",
                    "BE": "Belgium", "AU": "Australia", "NZ": "New Zealand",
                    "CA": "Canada", "MX": "Mexico", "BR": "Brazil", "AR": "Argentina",
                    "IN": "India", "TH": "Thailand", "VN": "Vietnam", "ID": "Indonesia",
                    "MY": "Malaysia", "SG": "Singapore", "PH": "Philippines",
                    "TR": "Turkey", "SA": "Saudi Arabia", "AE": "United Arab Emirates",
                    "IL": "Israel", "EG": "Egypt", "ZA": "South Africa", "NG": "Nigeria",
                    "KE": "Kenya",
                }
                country = country_names.get(sub.countrycode, "")
                
                cur.execute(
                    """INSERT INTO station_submissions
                       (name, url, homepage, favicon, country, countrycode, language, codec, bitrate, tags, description, submitter_name, submitter_email, timezone, broadcast_start, broadcast_end, status, admin_notes)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'rejected', %s)
                       RETURNING id""",
                    (name, url, sub.homepage, sub.favicon, country, sub.countrycode, sub.language, sub.codec, sub.bitrate, sub.tags, sub.description, sub.submitter_name, sub.submitter_email, sub.timezone, sub.broadcast_start or None, sub.broadcast_end or None, f"URL验证失败: {url_check.get('detail', '无法访问')}"),
                )
                sid = cur.fetchone()[0]
                conn.commit()
                
                raise HTTPException(400, f"电台URL验证失败: {url_check.get('detail', '无法访问')}。提交已记录（#{sid}），请检查URL后重试。")

            # 4. 转人工审核：URL 校验通过后写 station_submissions(pending)，由 admin 后台审核入库
            country_names = {
                "CN": "China", "TW": "Taiwan, Province of China", "HK": "Hong Kong", "JP": "Japan",
                "KR": "South Korea", "US": "United States", "GB": "United Kingdom",
                "DE": "Germany", "FR": "France", "RU": "Russia", "ES": "Spain",
                "PT": "Portugal", "IT": "Italy", "NL": "Netherlands", "SE": "Sweden",
                "NO": "Norway", "DK": "Denmark", "FI": "Finland", "PL": "Poland",
                "CZ": "Czech Republic", "AT": "Austria", "CH": "Switzerland",
                "BE": "Belgium", "AU": "Australia", "NZ": "New Zealand",
                "CA": "Canada", "MX": "Mexico", "BR": "Brazil", "AR": "Argentina",
                "IN": "India", "TH": "Thailand", "VN": "Vietnam", "ID": "Indonesia",
                "MY": "Malaysia", "SG": "Singapore", "PH": "Philippines",
                "TR": "Turkey", "SA": "Saudi Arabia", "AE": "United Arab Emirates",
                "IL": "Israel", "EG": "Egypt", "ZA": "South Africa", "NG": "Nigeria",
                "KE": "Kenya",
            }
            country = country_names.get(sub.countrycode, "")
            
            # 使用验证到的 codec 和 bitrate（如果用户没提供）
            codec = sub.codec or url_check.get("codec", "")
            bitrate = sub.bitrate or url_check.get("bitrate", 0)



            cur.execute(
                """INSERT INTO station_submissions
                   (name, url, homepage, favicon, country, countrycode, language, codec, bitrate, tags, description, submitter_name, submitter_email, timezone, broadcast_start, broadcast_end, status, admin_notes)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'pending', '等待管理员审核')
                   RETURNING id""",
                (name, url, sub.homepage, sub.favicon, country, sub.countrycode, sub.language, codec, bitrate, sub.tags, sub.description, sub.submitter_name, sub.submitter_email, sub.timezone, sub.broadcast_start or None, sub.broadcast_end or None),
            )
            submission_id = cur.fetchone()[0]

            conn.commit()

        logger.info(f"[station_register] 转人工审核 #{submission_id}: {name} ({url})")
        return {
            "status": "ok",
            "submission_id": submission_id,
            "pending_review": True,
            "message": "提交成功，电台将在管理员审核后加入数据库"
        }
    except HTTPException:
        raise
    except Exception as e:
        conn.rollback()
        logger.error(f"[station_register] 错误: {e}")
        raise HTTPException(500, f"服务器内部错误: {e}")
    finally:
        conn.close()


@app.get("/api/v1/stations/check-url")
async def check_station_url(url: str = Query(..., description="音频流 URL")):
    """检测音频流 URL 是否可访问，并尝试提取编码和码率"""
    if not url.startswith(("http://", "https://")):
        return {"ok": False, "detail": "无效的 URL"}

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=8.0) as client:
            resp = await client.head(url, headers={"User-Agent": "BreezeRadio/1.0"})
            ct = resp.headers.get("content-type", "").lower()
            if resp.status_code >= 400:
                # 有些流不支持 HEAD，尝试 GET 前几字节
                resp = await client.get(url, headers={"User-Agent": "BreezeRadio/1.0", "Range": "bytes=0-1023"})

            ok = resp.status_code in (200, 206)
            codec = ""
            bitrate = 0
            if "audio" in ct or "mpeg" in ct:
                codec = "MP3" if "mpeg" in ct else ct.split("/")[-1].upper()
            elif "ogg" in ct:
                codec = "OGG"
            elif "aac" in ct:
                codec = "AAC"

            # 尝试从 Icy 响应头提取码率
            icy_br = resp.headers.get("icy-br", "")
            if icy_br and icy_br.isdigit():
                bitrate = int(icy_br)

            return {"ok": ok, "codec": codec, "bitrate": bitrate, "content_type": ct}
    except httpx.TimeoutException:
        return {"ok": False, "detail": "连接超时"}
    except Exception as e:
        return {"ok": False, "detail": str(e)[:100]}


# ============================================================
# 电台分享 — 独立迷你播放页
# ============================================================

# 多语言文字表
LIVE_PLAYER_TEXTS = {
    'en': {
        'title': 'Breeze Radio',
        'tap_to_play': 'Tap to play',
        'connecting': 'Connecting...',
        'no_url': 'No playable URL',
        'playback_failed_prefix': 'Playback failed: ',
        'hls_load_failed': 'Failed to load HLS player',
        'hls_not_supported': 'HLS not supported in this browser',
        'hls_error': 'HLS playback error',
        'now_playing': 'Now Playing',
        'paused': 'Paused',
        'playback_failed': 'Playback failed',
        'more_stations': 'More exciting radios',
        'powered_by': 'Shared by Breeze Radio',
        'station_not_found': 'Station not found',
        'link_expired': 'This shared link may have expired',
    },
    'zh': {
        'title': '寰宇听风',
        'tap_to_play': '点击播放',
        'connecting': '连接中...',
        'no_url': '无可用播放地址',
        'playback_failed_prefix': '播放失败：',
        'hls_load_failed': 'HLS 播放器加载失败',
        'hls_not_supported': '浏览器不支持 HLS 播放',
        'hls_error': 'HLS 播放错误',
        'now_playing': '正在播放',
        'paused': '已暂停',
        'playback_failed': '播放失败',
        'more_stations': '更多精彩电台',
        'powered_by': '由寰宇听风 (Breeze Radio) 分享',
        'station_not_found': '电台未找到',
        'link_expired': '该分享链接可能已失效',
    }
}

LIVE_PLAYER_HTML = """<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>{text_title}</title>
<!-- Social Media Meta Tags -->
<meta property="og:type" content="website">
<meta property="og:title" content="{name} - Breeze Radio">
<meta property="og:description" content="Listen to {name} on Breeze Radio - Global Internet Radio Player">
<meta property="og:url" content="{canonical_url}">
<meta property="og:image" content="{favicon}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{name} - Breeze Radio">
<meta name="twitter:description" content="Listen to {name} on Breeze Radio - Global Internet Radio Player">
<meta name="twitter:image" content="{favicon}">
<style>
*{{margin:0;padding:0;box-sizing:border-box}}
body{{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:linear-gradient(135deg,#1a1a2e 0%,#16213e 50%,#0f3460 100%);color:#fff;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center}}
.card{{background:rgba(255,255,255,0.08);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-radius:20px;padding:40px 30px;max-width:400px;width:100%;box-shadow:0 8px 32px rgba(0,0,0,0.3)}}
.favicon{{width:96px;height:96px;border-radius:16px;object-fit:cover;margin:0 auto 16px;display:block;background:rgba(255,255,255,0.1);box-shadow:0 4px 16px rgba(0,0,0,0.2)}}
h1{{font-size:20px;font-weight:600;margin:8px 0 4px;line-height:1.3}}

.station-name{{font-size:20px;font-weight:600;margin:0 0 8px;line-height:1.3}}
.btn-play{{width:64px;height:64px;border-radius:50%;border:none;background:linear-gradient(135deg,#e94560,#ff6b6b);color:#fff;font-size:28px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;margin:8px 0;transition:transform 0.2s,box-shadow 0.2s;box-shadow:0 4px 20px rgba(233,69,96,0.4)}}
.btn-play:hover{{transform:scale(1.08);box-shadow:0 6px 28px rgba(233,69,96,0.6)}}
.btn-play:active{{transform:scale(0.95)}}
.btn-play.playing{{background:linear-gradient(135deg,#555,#777)}}
.error{{color:#ff6b6b;font-size:13px;margin-top:12px;display:none}}
.footer{{font-size:11px;color:rgba(255,255,255,0.3);margin-top:24px}}
.footer a{{color:rgba(255,255,255,0.5);text-decoration:none;transition:color 0.2s}}
.footer a:hover{{color:#e94560;text-decoration:underline}}
.powered-by{{font-size:12px;font-weight:600;color:rgba(255,255,255,0.7);margin-top:20px;text-align:center;letter-spacing:0.3px}}
audio{{display:none}}
.spinner{{width:20px;height:20px;border:2px solid rgba(255,255,255,0.2);border-top-color:#e94560;border-radius:50%;animation:spin 0.8s linear infinite;display:none;margin:8px auto}}
@keyframes spin{{to{{transform:rotate(360deg)}}}}
</style>
</head>
<body>
<div class="card">
<img class="favicon" id="faviconImg" src="{favicon}" alt="" onerror="this.src='data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect fill=%22%23333%22 width=%22100%22 height=%22100%22/><text x=%2250%%22 y=%2255%%22 text-anchor=%22middle%22 fill=%22%23fff%22 font-size=%2240%22>📻</text></svg>'">
<div class="station-name" id="stationName">{name}</div>
<button class="btn-play" id="playBtn" onclick="togglePlay()">▶</button>
<div class="spinner" id="spinner"></div>
<div class="error" id="errorMsg"></div>
<div class="footer"><a href="https://globalbreezeradio.com" target="_blank" rel="noopener">{text_more_stations}</a></div>
<div class="powered-by">{text_powered_by}</div>
</div>
<audio id="audioPlayer"></audio>
<script>
// 错误处理器：捕获所有 JavaScript 执行错误
window.addEventListener('error', function(e) {{
    console.error('[LivePlayer] JS Error:', e.message);
    var errDiv = document.createElement('div');
    errDiv.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);color:#ff6b6b;z-index:9999;padding:30px;font-family:sans-serif;font-size:14px;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;';
    errDiv.innerHTML = '<h2 style="color:#ff6b6b;margin-bottom:20px">⚠️ Page Error</h2><pre style="background:rgba(255,255,255,0.1);padding:15px;border-radius:8px;max-width:600px;text-align:left">' + escapeHtml(e.message + '\\n at ' + (e.filename || '') + ':' + (e.lineno || '')) + '</pre><p style="margin-top:20px;color:rgba(255,255,255,0.7)">Please open in Safari/Chrome to see console logs</p>';
    document.body.appendChild(errDiv);
}});

function escapeHtml(text) {{
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}}

// Safe station data parsing
var stationData = (function() {{
    try {{
        var raw = '{station_json}';
        if (typeof raw === 'string' && raw.length > 0) {{
            return JSON.parse(raw);
        }}
        return {{}};
    }} catch(e) {{
        console.error('[LivePlayer] Failed to parse station data:', e.message);
        return {{name: 'Unknown', url: '', url_resolved: ''}};
    }}
}})();

var audio = document.getElementById('audioPlayer');
var playBtn = document.getElementById('playBtn');
var spinner = document.getElementById('spinner');
var errorMsg = document.getElementById('errorMsg');
var isPlaying = false;
var hlsInstance = null;
var textNoUrl = '{text_no_url}';
var textPlaybackFailedPrefix = '{text_playback_failed_prefix}';
var textHlsLoadFailed = '{text_hls_load_failed}';
var textHlsNotSupported = '{text_hls_not_supported}';
var textHlsError = '{text_hls_error}';

// 统一的全局配置：强制代理域名列表
window.FORCE_PROXY_DOMAINS = ['sexsoundradio.com', 'lhttp.qtfm.cn', 'qtfm.cn', 'live.ximalaya.com'];

// CORS 受限域名列表（浏览器端 HLS 必须走代理）
window.CORS_RESTRICTED_DOMAINS = ['ifeng.com', 'ifengimg.com'];

// 云端代理基础 URL
var CLOUD_PROXY_BASE = 'https://breezeradio.com.cn/proxy/audio?url=';

// 检查是否为 CORS 受限域名
window._isCorsRestricted = function(url) {{
    return window.CORS_RESTRICTED_DOMAINS.some(function(d) {{ return url.includes(d); }});
}};

// 直连不可达的 HLS 主机（与 www/stream-router.js 的 DEAD_HLS_HOSTS 保持一致）
// a.files.bbci.co.uk 从国内直连 10s 超时无响应，只有走服务端代理才可播
window.DEAD_HLS_HOSTS = ['a.files.bbci.co.uk'];

// 检查是否为直连不可达主机（命中则 HLS 必须走代理）
window._isDeadHlsHost = function(url) {{
    try {{
        var host = new URL(url, location.href).hostname.toLowerCase();
        return window.DEAD_HLS_HOSTS.some(function(d) {{
            return host === d || host.slice(-(d.length + 1)) === '.' + d;
        }});
    }} catch (e) {{
        return false;
    }}
}};

function togglePlay() {{
    if (isPlaying) {{ stop(); }} else {{ play(); }}
}}

function play() {{
    spinner.style.display = 'block';
    errorMsg.style.display = 'none';
    var url = stationData.url_resolved || stationData.url || '';
    if (!url) {{ showError(textNoUrl); return; }}
    
    // 检查是否需要强制代理
    var shouldProxy = FORCE_PROXY_DOMAINS.some(function(d) {{ return url.includes(d); }});
    
    // HLS 流处理
    if (url.match(/\\.m3u8/i)) {{
        // 两种必须走代理的情况：
        //   1) CORS 受限域名（如 ifeng.com），浏览器 Hls.js 拿不到 CORS 头
        //   2) 直连不可达主机（如 BBC a.files.bbci.co.uk），直连超时
        var isCorsRestricted = typeof window._isCorsRestricted === 'function' 
            && window._isCorsRestricted(url);
        var isDeadHost = typeof window._isDeadHlsHost === 'function'
            && window._isDeadHlsHost(url);
        if (isCorsRestricted || isDeadHost) {{
            console.log('[LivePlayer] HLS 需代理('
                + (isCorsRestricted ? 'CORS受限' : '直连不可达')
                + ')，通过代理播放:', url.substring(0, 80));
            var proxyUrl = CLOUD_PROXY_BASE + encodeURIComponent(url);
            loadHlsAndPlay(proxyUrl);
        }} else {{
            loadHlsAndPlay(url);
        }}
    }} else if (shouldProxy) {{
        // 强制代理域名 → 先尝试 HTTPS 升级，失败再走代理
        var httpsUrl = url;
        if (url.startsWith('http://')) {{
            httpsUrl = 'https://' + url.substring(7);
        }}
        
        // 先尝试 HTTPS 直连
        audio.src = httpsUrl;
        _lastSrcChange = Date.now();  // 标记 src 变更时间
        audio.load();
        audio.play().then(onPlay).catch(function(e) {{
            console.log('[LivePlayer] HTTPS 直连失败，降级走代理:', e.message);
            // 直连失败，走代理
            var proxyUrl = CLOUD_PROXY_BASE + encodeURIComponent(url);
            audio.src = proxyUrl;
            _lastSrcChange = Date.now();  // 标记 src 变更时间
            audio.load();
            audio.play().then(onPlay).catch(function(e2) {{
                showError(textPlaybackFailedPrefix + e2.message);
            }});
        }});
    }} else {{
        // 非强制代理 → 尝试 HTTPS 升级
        var httpsUrl = url;
        if (url.startsWith('http://')) {{
            httpsUrl = 'https://' + url.substring(7);
        }}
        audio.src = httpsUrl;
        _lastSrcChange = Date.now();  // 标记 src 变更时间
        audio.load();
        audio.play().then(onPlay).catch(function(e) {{
            showError(textPlaybackFailedPrefix + e.message);
        }});
    }}
}}

function loadHlsAndPlay(url) {{
    if (typeof Hls !== 'undefined') {{
        initHls(url);
        return;
    }}
    var script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/hls.js@latest';
    script.onload = function() {{ initHls(url); }};
    script.onerror = function() {{ showError(textHlsLoadFailed); }};
    document.head.appendChild(script);
}}

// 自定义 HLS Proxy Loader — 解决 CORS 限制
// 注意：服务端 /proxy/audio 已会把 m3u8 里的分片/子播放列表重写为回指本代理的
// 相对地址（/proxy/audio?url=...）。若这里再重写一次，会套娃成
// /proxy/audio?url=http://host/proxy/audio?url=... 导致 404 / 播放失败。
// 因此只对「尚未走代理」的行做重写。
function _createHlsProxyLoader(proxyBase) {{
    var PROXY_PATH = '/proxy/audio?url=';
    var DefaultLoader = Hls && Hls.DefaultConfig && Hls.DefaultConfig.loader;
    return function HlsProxyLoader(config) {{
        var _loader = DefaultLoader ? new DefaultLoader(config) : null;
        return {{
            load: function(context, loadConfig, callbacks) {{
                var lType = context.type;
                if (_loader && (lType === 'manifest' || lType === 'level')) {{
                    if (context.url.indexOf(proxyBase) !== 0) {{
                        context.url = proxyBase + encodeURIComponent(context.url);
                    }}
                    var origSuccess = callbacks.onSuccess;
                    callbacks.onSuccess = function(response, stats, ctx, details) {{
                        if (response && typeof response.data === 'string') {{
                            var fetchUrl = (ctx ? ctx.url : '') || '';
                            var origUrl = fetchUrl;
                            if (origUrl.indexOf(proxyBase) === 0) {{
                                origUrl = decodeURIComponent(origUrl.substring(proxyBase.length));
                            }}
                            var base = origUrl.slice(0, origUrl.lastIndexOf('/') + 1);
                            response.data = response.data.split('\\n').map(function(ln) {{
                                var t = ln.trim();
                                if (!t || t.charAt(0) === '#') return ln;
                                // 服务端已重写为代理地址 → 原样放行，避免二次套娃
                                if (t.indexOf(PROXY_PATH) !== -1) return ln;
                                try {{
                                    return proxyBase + encodeURIComponent(new URL(t, base).toString());
                                }} catch(e) {{ return ln; }}
                            }}).join('\\n');
                        }}
                        origSuccess(response, stats, ctx, details);
                    }};
                }}
                if (_loader) _loader.load(context, loadConfig, callbacks);
            }},
            abort: function() {{ if (_loader) _loader.abort(); }},
            destroy: function() {{ if (_loader) _loader.destroy(); }},
            get stats() {{ return _loader ? _loader.stats : {{ aborted: false, loaded: 0, total: 0 }}; }},
        }};
    }};
}}

function initHls(url) {{
    if (hlsInstance) {{ hlsInstance.destroy(); }}
    if (!Hls.isSupported()) {{ showError(textHlsNotSupported); return; }}
    
    // 检查 URL 是否已经通过代理
    var isProxied = url.indexOf(CLOUD_PROXY_BASE) === 0;
    var proxyBase = isProxied ? CLOUD_PROXY_BASE : '';
    
    console.log('[LivePlayer] HLS init:', isProxied ? 'proxied' : 'direct', url.substring(0, 80));
    
    var hlsConfig = {{
        maxRetry: 6,
        retryDelay: 1000,
        maxRetryDelay: 15000,
        enableWorker: true,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 10000,
        levelLoadingTimeOut: 10000,
        fragLoadingTimeOut: 5000,
    }};
    // 注意：不能写成 loader: undefined —— hls.js v1 收到显式的 undefined 会覆盖内置
    // XhrLoader，导致完全不发起任何请求（直连 HLS 全线播不出来，且无报错）。代理时才注入。
    if (proxyBase) {{
        hlsConfig.loader = _createHlsProxyLoader(proxyBase);
    }}
    
    hlsInstance = new Hls(hlsConfig);
    
    hlsInstance.loadSource(url);
    hlsInstance.attachMedia(audio);
    hlsInstance.on(Hls.Events.MANIFEST_PARSED, function() {{
        console.log('[LivePlayer] HLS manifest parsed, playing...');
        audio.play().then(onPlay).catch(function(e) {{ 
            console.error('[LivePlayer] HLS play failed:', e);
            showError(textPlaybackFailedPrefix + e.message); 
        }});
    }});
    hlsInstance.on(Hls.Events.ERROR, function(event, data) {{
        console.log('[LivePlayer] HLS error:', data.type, data.details);
        if (data.fatal) {{
            switch (data.details) {{
                case 'manifestLoadTimedout':
                case 'levelLoadTimedout':
                    console.warn('[LivePlayer] Timeout, retrying...');
                    hlsInstance.startLoad();
                    break;
                case 'manifestParseError':
                    showError(textHlsLoadFailed);
                    break;
                default:
                    showError(textHlsError);
                    break;
            }}
        }}
    }});
}}

function onPlay() {{
    isPlaying = true;
    playBtn.textContent = '⏸';
    playBtn.classList.add('playing');
    spinner.style.display = 'none';
}}

function stop() {{
    isPlaying = false;
    audio.pause();
    // 清理 HLS 实例
    if (hlsInstance) {{
        hlsInstance.destroy();
        hlsInstance = null;
    }}
    // 清除 audio.error 状态，避免 stop() 后触发 error 事件显示错误
    _lastSrcChange = Date.now();  // 标记 src 变更时间，忽略随后的 error 事件
    audio.src = '';
    playBtn.textContent = '▶';
    playBtn.classList.remove('playing');
    spinner.style.display = 'none';
    errorMsg.style.display = 'none';
}}

function showError(msg) {{
    spinner.style.display = 'none';
    errorMsg.textContent = msg;
    errorMsg.style.display = 'block';
}}

// 全局错误处理器：捕获音频播放失败时的详细信息
// 注意：stop() 清空 src 时会触发 error 事件，需要忽略
var _isStopping = false;
var _lastSrcChange = 0;

audio.addEventListener('error', function(e) {{
    // 如果最近刚改变过 src（stop() 清空），忽略此错误
    if (Date.now() - _lastSrcChange < 500) {{
        console.log('[LivePlayer] Ignoring error after src change (stop)');
        return;
    }}
    
    if (!audio.error) return;
    
    var errorMsg = 'Unknown error';
    switch (audio.error.code) {{
        case MediaError.MEDIA_ERR_ABORTED:
            errorMsg = 'Playback aborted by user';
            break;
        case MediaError.MEDIA_ERR_NETWORK:
            errorMsg = 'Network error: ' + textPlaybackFailedPrefix + 'checking connection...';
            break;
        case MediaError.MEDIA_ERR_DECODE:
            errorMsg = 'Decode error: ' + textPlaybackFailedPrefix + 'trying alternative...';
            break;
        case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
            errorMsg = 'Source not supported';
            break;
    }}
    
    console.error('[LivePlayer] Audio error:', audio.error, errorMsg);
    // 只在非中止错误时显示
    if (audio.error.code !== MediaError.MEDIA_ERR_ABORTED) {{
        showError(errorMsg);
    }}
}});
</script>
</body>
</html>"""


@app.get("/live/{station_uuid}")
def live_player(station_uuid: str, 
                name: Optional[str] = Query(None),
                url: Optional[str] = Query(None),
                favicon: Optional[str] = Query(None),
                lang: Optional[str] = Query('zh')):
    """返回独立迷你播放页，通过 UUID 或 URL 参数播放电台"""
    # 根据 lang 参数选择多语言文字
    if lang not in ('zh', 'en'):
        lang = 'zh'
    texts = LIVE_PLAYER_TEXTS[lang]
    
    station = None
    
    # 1. 尝试从数据库查找
    if station_uuid:
        try:
            conn = get_conn()
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                # ::text 比较 + 数字 id 兜底：老分享链接/老客户端会传数字 id
                cur.execute("SELECT * FROM stations WHERE station_uuid::text = %s", (station_uuid,))
                station = cur.fetchone()
                if not station and str(station_uuid).isdigit():
                    cur.execute("SELECT * FROM stations WHERE id = %s", (int(station_uuid),))
                    station = cur.fetchone()
            conn.close()
        except Exception:
            pass
    
    # 2. 从 URL 参数构建（降级）
    if not station and name and url:
        station = {
            "name": name,
            "url": url,
            "url_resolved": url,
            "favicon": favicon or "",
            "country": "",
            "bitrate": 0,
            "codec": "",
        }
    
    if not station:
        return HTMLResponse(
            "<html lang=\"{lang}\"><body style='font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#1a1a2e;color:#fff;text-align:center;padding:20px'>"
            "<div><h2>😕 {not_found}</h2><p style='color:rgba(255,255,255,0.6);margin-top:8px'>{expired}</p></div></body></html>".format(
                lang=lang, not_found=texts['station_not_found'], expired=texts['link_expired']
            ),
            status_code=404,
        )
    
    safe = {
        "name": (station.get("name") or "Unknown").replace("\\", "\\\\").replace("'", "\\'"),
        "url_resolved": (station.get("url_resolved") or station.get("url") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "url": (station.get("url") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "favicon": (station.get("favicon") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "country": (station.get("country") or "").replace("\\", "\\\\").replace("'", "\\'"),
        "bitrate": station.get("bitrate") or 0,
        "codec": (station.get("codec") or "").replace("\\", "\\\\").replace("'", "\\'"),
    }
    
    canonical_url = f"https://breezeradio.com.cn/live/{station_uuid}"
    favicon_url = safe["favicon"] or "https://breezeradio.com.cn/app-icon.png"
    
    html = LIVE_PLAYER_HTML.format(
        name=safe["name"],
        favicon=favicon_url,
        canonical_url=canonical_url,
        bitrate=safe["bitrate"],
        codec=safe["codec"],
        station_json=json.dumps(safe, ensure_ascii=False),
        lang=lang,
        text_title=texts['title'],
        text_no_url=texts['no_url'],
        text_playback_failed_prefix=texts['playback_failed_prefix'],
        text_hls_load_failed=texts['hls_load_failed'],
        text_hls_not_supported=texts['hls_not_supported'],
        text_hls_error=texts['hls_error'],
        text_more_stations=texts['more_stations'],
        text_powered_by=texts['powered_by'],
    )
    return HTMLResponse(
        content=html,
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
            "X-Robots-Tag": "noindex, noarchive",
        }
    )


# ============================================================
# 翻译 API — BR Language Learner
# ============================================================

class TranslateRequest(BaseModel):
    text: str
    source_lang: str = "auto"
    target_lang: str = "zh"
    mode: str = "translate"  # "translate" 或 "dictionary"

class TranslateResponse(BaseModel):
    translation: Optional[str] = None
    definition: Optional[str] = None
    phonetic: Optional[str] = None
    example: Optional[str] = None
    error: Optional[str] = None
    # 实际完成翻译的 Provider（便于观测降级是否生效，如 agnes 挂了切到 deepseek）
    provider: Optional[str] = None
    # "local" = 云端 Provider 全部失败，调用方应降级到端侧（显示原文，字幕不中断）
    fallback: Optional[str] = None


def _translate_chat(prompt: str, max_tokens: int = 500):
    """翻译专用 AI 调用：多 Provider 快速降级，绝不单点依赖（2026-11-24）。

    链路：Agnes(首选) → DeepSeek → 其余已配置 Provider → 全失败返回 (None, "")。
    每个 Provider 短超时 + 零重试：主 Provider 报错/超时立即切下一个，
    不再像旧实现那样 timeout=30 + retries=1（Agnes 挂起要等约 60s 才轮到兜底）。

    开关（.env 环境变量，改配置即可调整，无需改代码）：
      BR_TRANSLATE_FALLBACK=1/0    是否启用逐 Provider 降级（默认 1；0 = 退回旧的整链单次调用）
      BR_TRANSLATE_PROVIDER_ORDER  自定义顺序，如 "agnes,deepseek,siliconflow"（默认用全局已配置顺序）
      BR_TRANSLATE_TIMEOUT         单个 Provider 超时秒数（默认 8）
    返回 (content, provider_name)；全部失败时 content=None，由调用方标记 fallback=local。
    """
    if os.getenv("BR_TRANSLATE_FALLBACK", "1") != "1":
        return ai_service.chat(
            messages=[{"role": "user", "content": prompt}],
            scene="translate", temperature=0.3,
            max_tokens=max_tokens, timeout=30.0)

    order = [n.strip() for n in
             os.getenv("BR_TRANSLATE_PROVIDER_ORDER", "").split(",") if n.strip()]
    if not order:
        # 翻译专用默认顺序（2026-11-24 用户指定）：
        #   hunyuanmt     = tencent/Hunyuan-MT-7B，硅基流动托管，官方定价「免费」
        #   siliconflow   = Qwen2.5-7B-Instruct，失败降级用（约 $0.05/1M，最便宜的付费档）
        # 其余已配置 provider 排后面兜底。
        # 放在代码里而不是 .env，避免新环境漏配时退回 agnes（付费且常 429）。
        base = ai_service.provider_names()
        preferred = ["hunyuanmt", "siliconflow"]
        order = [n for n in preferred if n in base] + \
                [n for n in base if n not in preferred]
    if not order:
        logger.warning("[translate] 未配置任何 AI Provider")
        return None, ""
    per_timeout = float(os.getenv("BR_TRANSLATE_TIMEOUT", "8"))

    for name in order:
        if not ai_service.available(name):
            continue
        try:
            content, used = ai_service.chat(
                messages=[{"role": "user", "content": prompt}],
                scene="translate", temperature=0.3,
                max_tokens=max_tokens, timeout=per_timeout,
                retries=0, provider=name)
            if content and content.strip():
                return content.strip(), used
            logger.warning(f"[translate] provider={name} 返回空内容，切下一个")
        except Exception as e:
            logger.warning(f"[translate] provider={name} 报错/超时: {e}，切下一个")
    logger.warning("[translate] 所有云端 Provider 均失败 → fallback=local（端侧显示原文）")
    return None, ""


@app.post("/api/v2/translate")
async def translate_text(req: TranslateRequest):
    """
    翻译 API — 支持两种模式：
    1. translate - 翻译整段文本
    2. dictionary - 查词模式（返回释义+音标+例句）

    降级：Agnes 报错/超时 → 自动切 DeepSeek（及后续已配置 Provider）；
    全部云端失败时返回 fallback="local"，由客户端降级到端侧显示原文，字幕不中断。
    """
    if not req.text or not req.text.strip():
        raise HTTPException(400, "text 参数不能为空")

    try:
        if req.mode == "dictionary":
            prompt = f"""解释单词 '{req.text}'，返回 JSON 格式：
{{
    "definition": "中文释义",
    "phonetic": "音标（如 /juːˈbɪkwɪtəs/）",
    "example": "例句（英文，包含该单词）"
}}
只返回 JSON，不要其他内容。"""
            response, provider = _translate_chat(prompt, max_tokens=200)
            if not response:
                return TranslateResponse(
                    fallback="local", error="all translation providers failed")
            import json
            try:
                result = json.loads(response)
                return TranslateResponse(
                    definition=result.get("definition"),
                    phonetic=result.get("phonetic"),
                    example=result.get("example"),
                    provider=provider)
            except (json.JSONDecodeError, TypeError):
                return TranslateResponse(error="解析翻译结果失败")
        else:
            target_lang_map = {
                "zh": "中文",
                "en": "English"
            }
            target_name = target_lang_map.get(req.target_lang, req.target_lang)

            prompt = f"""将以下文本翻译成{target_name}：
{req.text}

只返回翻译结果，不要其他内容。"""
            translation, provider = _translate_chat(prompt, max_tokens=500)
            if translation:
                return TranslateResponse(translation=translation, provider=provider)
            return TranslateResponse(
                translation=None, provider=None, fallback="local",
                error="all translation providers failed")
    except Exception as e:
        logger.error(f"[translate] 错误: {e}")
        return TranslateResponse(error=str(e)[:200], fallback="local")


# ============================================================
# 电台图标预取端点
# ============================================================

_icon_lock = threading.Lock()
_icon_in_flight = {}  # favicon_url -> threading.Event（用于并发去重）


def _download_icon_task(favicon_url: str, event: threading.Event):
    """后台任务：下载图标并落盘。结束后清理 in-flight 表，允许失败后重试。"""
    try:
        from icon_fetcher import fetch_icon, write_png
        result = fetch_icon(favicon_url, timeout=8.0, proxy_timeout=10.0)
        if result.get("state") == "ok" and result.get("data"):
            write_png(favicon_url, result["data"])
    except Exception as e:
        logging.debug(f"[icon] 下载失败 {favicon_url}: {e}")
    finally:
        with _icon_lock:
            _icon_in_flight.pop(favicon_url, None)
        event.set()


@app.get("/api/v1/icon")
def get_icon(url: str = Query(..., description="Favicon URL")):
    """确保指定 favicon 的本地图标存在，返回其站点根相对路径。

    - 已存在：立即返回 {icon: "/icons/xx/hhhh.png"}
    - 不存在：触发后台下载，最多等 2s；成功返回路径，超时返回 {icon: None}
    并发安全：同一 URL 只触发一次下载，后续请求共用同一等待事件。
    """
    if not url or not url.startswith(("http://", "https://")):
        return {"icon": None, "fallback": url, "source": "invalid"}

    from icon_fetcher import icon_relpath, ICON_ROOT
    import os

    rel = icon_relpath(url)   # "icons/ab/cdef1234.png"
    local_path = os.path.join(ICON_ROOT, rel[len("icons/"):])

    if os.path.exists(local_path):
        return {"icon": f"/{rel}", "fallback": None, "source": "cache"}

    with _icon_lock:
        event = _icon_in_flight.get(url)
        if event is None:
            event = threading.Event()
            _icon_in_flight[url] = event
            threading.Thread(
                target=_download_icon_task,
                args=(url, event),
                daemon=True,
            ).start()

    event.wait(timeout=2.0)

    if os.path.exists(local_path):
        return {"icon": f"/{rel}", "fallback": None, "source": "fresh"}
    return {"icon": None, "fallback": url, "source": "origin"}


# ============================================================
# 会员权益（方案A 全平台门控：含 Android）
# ============================================================

class AppleReceiptRequest(BaseModel):
    receipt_data: str
    device_id: str = ""


class AppleNotificationRequest(BaseModel):
    signedPayload: str


class InviteRedeemRequest(BaseModel):
    code: str


@app.get("/api/v2/me/entitlement")
def me_entitlement(request: Request,
                   platform: Optional[str] = Query(None, description="客户端平台: ios/android/web"),
                   device_id: Optional[str] = Query(None, description="设备标识（匿名购买权益查询用）")):
    """查询当前账号的会员权益与所在平台的门控策略（前端据此渲染 🔒 与引导）。

    App Store 5.1.1(v)：未登录用户也可直接购买，权益先挂设备（device_entitlements）。
    未登录且带 device_id 时，这里返回该设备的会员状态。
    """
    access = entitlement.resolve_access(request, platform, device_id=device_id)
    # 邀请码可用资格：仅在会员到期前 N 日内可用（付费订阅不受此限制）
    # 复用 resolve_access() 已查到的到期信息，避免重复查库
    invite = entitlement.get_invite_eligibility(
        access.get("user_id"),
        access.get("expires_at"),
        access.get("vip_permanent", False),
    )
    return {
        "status": "ok",
        "vip": access["vip"],
        "platform": access["platform"],
        "enforced": access["enforced"],
        "logged_in": access["logged_in"],
        "free_limits": access["free_limits"],
        # 会员到期时间（ISO）与是否永久会员；前端「我的」页据此渲染到期日期
        "expires_at": access.get("expires_at"),
        "vip_permanent": access.get("vip_permanent", False),
        # 门控权益来源：前端据此区分「试用体验中 / 正式会员」（trial 时倒计时提示升级）
        "vip_source": access.get("vip_source"),
        # 设备级权益（未登录直接购买）：前端据此判断是否需要提示「绑定账号以跨设备同步」
        "device_level": bool(access.get("device_level")),
        "invite_eligible": bool(invite.get("eligible")),
        "invite_reason": invite.get("reason"),
        "invite_message": invite.get("message") or "",
        "invite_window_days": entitlement.invite_window_days(),
        "vip_days_left": invite.get("days_left"),
    }


@app.post("/api/v2/me/entitlement/redeem-invite")
def redeem_invite(req: InviteRedeemRequest, request: Request):
    """用邀请码兑换免费 VIP（需登录，账号级真实发放）。

    服务端原子认领邀请码并写入 user_entitlements；返回与 /me/entitlement
    一致的权益结构，前端据此立即解锁 VIP。

    拒绝情形（均在认领邀请码**之前**判定，不会消耗该码额度）：
      未登录(401) / 永久会员 / 有效会员剩余时长超出「到期前 N 日」窗口 /
      该码当前用户已使用过 / 邀请码无效或已用完。
    付费订阅（Apple IAP、微信）不受窗口限制，随时可购买续费。
    """
    uid = get_user_id(request)  # 未登录抛 401
    result = entitlement.redeem_invite_code(uid, req.code, request)
    if not result.get("ok"):
        raise HTTPException(
            status_code=400,
            detail=result.get("message") or "兑换失败",
        )
    access = entitlement.resolve_access(request, None)
    return {
        "status": "ok",
        "vip": access["vip"],
        "platform": access["platform"],
        "enforced": access["enforced"],
        "logged_in": access["logged_in"],
        "free_limits": access["free_limits"],
        "expires_at": access.get("expires_at") or result.get("expires_at"),
        "vip_permanent": access.get("vip_permanent", False),
    }


# ============================================================
# 注销账号（App Store 5.1.1(v)：支持账号创建的应用必须允许账号内删除）
# ============================================================

@app.post("/api/v2/me/delete-account")
def me_delete_account(req: DeleteAccountConfirm, request: Request):
    """自助注销账号并删除关联个人数据（需登录 + confirm=DELETE 双确认）。

    删除范围：
      * users / user_tokens（账号与全部登录态）
      * user_history（收听历史）；listening_anon_log（该用户并入的匿名行为
        记录 + 该 device_id 的匿名记录）
      * user_favorites / user_fav_groups / user_fav_group_items（收藏与分组）
      * user_entitlements（会员权益，随账号一起删除；iAP 流水保留但剥离
        user_id 关联，用于财务对账不关联个人）
      * vip_orders / vip_payment_proofs（微信通道订单/凭证，随账号删除）
      * ai_daily_usage（AI 日配额，按 user:<id> 与 dev:<device_id> 两种键）
      * user_page_views / user_feature_events（产品埋点，该用户/该设备的行）
      * user_preferences（按 user_email 键的音频画像）
      * invite_codes.created_by = NULL（码本身保留，但解除与账号的关联）

    幂等：账号不存在（已删）返回 404 "already deleted"。
    事务：全部语句单事务执行，任一失败整体回滚，不出现半删状态。
    """  # noqa: E501
    uid = get_user_id(request)  # 未登录抛 401
    if (req.confirm or "").strip().upper() != "DELETE":
        raise HTTPException(400, "confirm 字段必须为 DELETE")

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT email, COALESCE(device_id,''), COALESCE(name,'') "
                        "FROM users WHERE id = %s", (uid,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "already deleted")
            email, device_id, _nickname = row[0], (row[1] or ""), (row[2] or "")

            # 产品埋点表（user_page_views / user_feature_events）personal 行
            for tbl in ("user_page_views", "user_feature_events"):
                try:
                    cur.execute(
                        f"DELETE FROM {tbl} WHERE user_id = %s OR (device_id <> '' AND device_id = %s)",
                        (str(uid), device_id),
                    )
                except Exception:
                    conn.rollback()
                    cur.execute(f"DELETE FROM {tbl} WHERE user_id = %s", (str(uid),))

            # 收藏 / 分组 / 历史
            cur.execute("DELETE FROM user_fav_group_items WHERE user_id = %s", (uid,))
            cur.execute("DELETE FROM user_fav_groups WHERE user_id = %s", (uid,))
            cur.execute("DELETE FROM user_favorites WHERE user_id = %s", (uid,))
            cur.execute("DELETE FROM user_history WHERE user_id = %s", (uid,))

            # 匿名收听日志：该账号并入的行 + 该 device_id 的行
            cur.execute(
                "SELECT 1 FROM information_schema.columns "
                "WHERE table_name='listening_anon_log' AND column_name='merged_user_id'")
            _has_merged = cur.fetchone() is not None
            if _has_merged:
                if device_id:
                    cur.execute(
                        "DELETE FROM listening_anon_log WHERE merged_user_id = %s "
                        "OR (device_id <> '' AND device_id = %s)",
                        (uid, device_id),
                    )
                else:
                    cur.execute("DELETE FROM listening_anon_log WHERE merged_user_id = %s", (uid,))
            elif device_id:
                cur.execute(
                    "DELETE FROM listening_anon_log WHERE device_id <> '' AND device_id = %s",
                    (device_id,),
                )

            # AI 日配额（user:<id> 与 dev:<device_id> 两种键，见 migrate_entitlement.sql）
            quota_keys = ["user:%s" % uid]
            if device_id:
                quota_keys.append("dev:%s" % device_id)
            try:
                cur.execute("DELETE FROM ai_daily_usage WHERE user_key = ANY(%s)", (quota_keys,))
            except Exception:
                conn.rollback()
                cur.execute("DELETE FROM ai_daily_usage WHERE user_key = %s", (quota_keys[0],))

            # 音频画像按 user_email 键
            cur.execute("DELETE FROM user_preferences WHERE user_email = %s", (email,))

            # 会员权益与订单
            cur.execute("DELETE FROM user_entitlements WHERE user_id = %s", (uid,))
            cur.execute("DELETE FROM vip_orders WHERE user_id = %s", (uid,))
            cur.execute("DELETE FROM vip_payment_proofs WHERE user_id = %s", (uid,))

            # iAP 流水保留作财务对账，但剥离与账号的关联（列可空）
            try:
                cur.execute("UPDATE iap_transactions SET user_id = NULL "
                            "WHERE user_id = %s", (uid,))
            except Exception:
                conn.rollback()

            # 邀请码：解除创建者关联（码本身保留）
            try:
                cur.execute("UPDATE invite_codes SET created_by = NULL WHERE created_by = %s", (uid,))
            except Exception:
                conn.rollback()

            # 多设备 token + 账号本体（最后删）
            try:
                cur.execute("DELETE FROM user_tokens WHERE user_id = %s", (uid,))
            except Exception:
                conn.rollback()
            cur.execute("DELETE FROM users WHERE id = %s", (uid,))
        conn.commit()
    except HTTPException:
        conn.rollback()
        raise
    except Exception:
        conn.rollback()
        logger.exception("[delete-account] uid=%s 删除失败，已整体回滚", uid)
        raise HTTPException(500, "删除失败，请稍后重试或联系客服")
    finally:
        conn.close()

    logging.getLogger(__name__).warning(
        "[delete-account] uid=%s 账号已自助注销并清除关联数据", uid)
    return {"status": "deleted"}


@app.post("/api/v2/iap/apple/ui-log")
def iap_ui_log(req: dict, request: Request):
    """前端内购弹窗结构诊断上报（商品/offer/价格阶段）。

    用途：定位「订阅按钮价格显示为 ¥0」一类展示 bug——真实设备上的
    pricingPhases 形状直接落到应用日志，避免盲猜插件行为。
    """
    uid = get_user_id(request)
    try:
        payload = json.dumps(req, ensure_ascii=False)[:2000]
    except Exception:
        payload = str(req)[:2000]
    logging.getLogger(__name__).info("[iap-ui] uid=%s payload=%s", uid, payload)
    return {"status": "ok"}


@app.post("/api/v2/iap/apple/verify")
def apple_verify(req: AppleReceiptRequest, request: Request):
    """校验 Apple 收据并发放会员权益。

    App Store 5.1.1(v)：购买不得强制先注册。
      * 已登录 → 发放**账号级**权益（多设备同步）
      * 未登录 → 发放**设备级**权益（device_entitlements），
        客户端随后可提示用户「绑定账号以跨设备同步」（/iap/apple/attach）
    """
    # 可选登录：未登录不报 401，走设备级发放
    uid = entitlement.get_user_id_from_request(request)
    secret = os.getenv("BR_APPLE_SHARED_SECRET", "")
    logger = logging.getLogger(__name__)
    logger.info(
        "Apple verify 请求: uid=%s device=%s receipt_len=%s secret_len=%s",
        uid, (req.device_id or "")[:12], len(req.receipt_data or ""), len(secret),
    )
    try:
        result, env = entitlement.verify_apple_receipt(req.receipt_data, secret)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).warning("Apple 收据校验请求失败: %s", exc)
        raise HTTPException(502, f"Apple 校验服务请求失败: {exc}")

    if uid:
        granted = entitlement.grant_from_apple(uid, result, env, device_id=req.device_id or "")
        if not granted.get("ok"):
            raise HTTPException(400, granted.get("message", "收据校验失败"))
        return {
            "status": "ok",
            "vip": True,
            "scope": "account",
            "product_id": granted.get("product_id"),
            "expires_at": granted.get("expires_at"),
            "environment": granted.get("environment"),
        }

    # 未登录：必须有 device_id 才能发放（否则权益无处挂靠）
    device_id = (req.device_id or "").strip()
    if not device_id:
        raise HTTPException(400, "缺少 device_id：未登录购买需提供设备标识")
    granted = entitlement.grant_device_from_apple(device_id, result, env)
    if not granted.get("ok"):
        raise HTTPException(400, granted.get("message", "收据校验失败"))
    return {
        "status": "ok",
        "vip": True,
        "scope": "device",
        "product_id": granted.get("product_id"),
        "expires_at": granted.get("expires_at"),
        "environment": granted.get("environment"),
    }


# ============================================================
# Google Play 订阅（L1）：校验 purchaseToken → 服务端发放权益
# 客户端上报的 receipt / signature / order_id 一律不作为判定依据，
# 仅凭 Google Play Developer API 返回的权威状态发放。
# ============================================================

class GooglePurchaseRequest(BaseModel):
    purchase_token: str
    product_id: str = ""
    device_id: str = ""
    # 以下字段只用于排查问题，不参与权益判定
    receipt: str = ""
    signature: str = ""
    order_id: str = ""


@app.post("/api/v2/iap/google/verify")
def google_verify(req: GooglePurchaseRequest, request: Request):
    """校验 Google Play 订阅并发放会员权益。

    Google Play 政策同 Apple 5.1.1(v)：购买不得强制先注册。
      * 已登录 → 账号级权益（多设备同步）
      * 未登录 → 设备级权益（device_entitlements），需提供 device_id
    """
    # 延迟导入：模块/凭据异常只影响本接口，不牵连整个 API 服务启动
    import google_play_iap as gpi

    log = logging.getLogger(__name__)
    uid = entitlement.get_user_id_from_request(request)
    log.info(
        "Google verify 请求: uid=%s device=%s token_len=%s product=%s",
        uid, (req.device_id or "")[:12], len(req.purchase_token or ""),
        req.product_id or "",
    )
    result = gpi.verify_google_purchase(
        req.purchase_token, product_id=req.product_id or ""
    )
    if not result.get("ok"):
        reason = result.get("reason") or "订阅校验失败"
        # definitive=False 表示网络/凭据暂不可用，客户端应保留交易稍后重试
        code = 400 if result.get("definitive") else 503
        raise HTTPException(code, reason)

    if uid:
        granted = gpi.grant_from_google(
            uid, result, device_id=req.device_id or ""
        )
    else:
        device_id = (req.device_id or "").strip()
        if not device_id:
            raise HTTPException(400, "缺少 device_id：未登录购买需提供设备标识")
        granted = gpi.grant_device_from_google(device_id, result)

    if not granted.get("ok"):
        raise HTTPException(400, granted.get("message", "权益发放失败"))
    return {
        "status": "ok",
        "vip": True,
        "scope": granted.get("scope"),
        "product_id": granted.get("product_id"),
        "expires_at": granted.get("expires_at"),
        "subscription_state": result.get("subscription_state"),
    }


class IapAttachRequest(BaseModel):
    device_id: str = ""


@app.post("/api/v2/iap/apple/attach")
def apple_attach(req: IapAttachRequest, request: Request):
    """把设备级权益绑定到当前账号（可选注册的「绑定」动作，非购买前置条件）。

    App Store 5.1.1(v) 推荐做法：先允许购买/使用，之后再提示注册，
    注册可让用户在其它设备上也能访问已购内容。
    """
    uid = get_user_id(request)   # 本接口需要登录（绑定才有多设备意义）
    result = entitlement.attach_device_subscription_to_user(req.device_id, uid)
    if not result.get("ok"):
        raise HTTPException(400, result.get("message") or "绑定失败")
    # 返回绑定后的账号权益，前端可直接刷新 UI
    access = entitlement.resolve_access(request, None)
    return {
        "status": "ok",
        "migrated": result.get("migrated") or [],
        "message": result.get("message") or "",
        "vip": access["vip"],
        "expires_at": access.get("expires_at"),
    }


@app.post("/api/v2/iap/apple/notifications")
def apple_notifications(req: AppleNotificationRequest):
    """App Store Server Notifications V2 回调（续订 / 退款 / 撤销）。

    在 App Store Connect → App 信息 → App Store 服务器通知 中配置本地址。

    安全：必须先通过 entitlement.verify_and_decode_jws() 验签。
    不验签就信任 = 任何人都能 POST 一条 REFUND 撤销任意用户的会员，
    或伪造 DID_RENEW 给自己发会员。验签失败一律 400 且不改变任何权益。
    """
    try:
        payload = entitlement.verify_and_decode_jws(req.signedPayload)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).warning(
            "Apple 通知验签失败，已拒绝处理: %r", exc
        )
        # 注意：不要返回 200 给伪造请求，避免攻击者据此确认端点存在且行为正常
        raise HTTPException(400, "通知签名校验失败")

    try:
        result = entitlement.handle_apple_notification(payload)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).error("处理 Apple 通知失败: %s", exc)
        raise HTTPException(500, f"处理通知失败: {exc}")

    logging.getLogger(__name__).info(
        "Apple 通知已处理: type=%s action=%s",
        result.get("notification_type"), result.get("action"),
    )
    return {"status": "ok", **result}


@app.post("/api/v2/iap/apple/reconcile")
def apple_reconcile(request: Request, device_id: Optional[str] = Query(None)):
    """用 App Store Server API 校正当前会员状态（以 Apple 为准）。

    场景：已付款但权益没生效（通知丢失 / 收据上报失败 / 换设备）。
    不信任客户端，直接拿 .p8 密钥向 Apple 查询这笔订阅的真实状态。
    客户端「恢复已购」失败后可以调这个接口自助修复。

    支持匿名（5.1.1(v)）：未登录时用 device_id 查该设备的购买记录。
    """
    uid = entitlement.get_user_id_from_request(request)
    if not uid and not device_id:
        raise HTTPException(401, "请先登录，或提供 device_id")

    conn = get_conn()
    original_tx = ""
    try:
        with conn.cursor() as cur:
            if uid:
                cur.execute(
                    """
                    SELECT original_transaction_id FROM iap_transactions
                     WHERE user_id = %s AND platform = 'ios'
                       AND original_transaction_id IS NOT NULL
                     ORDER BY created_at DESC LIMIT 1
                    """,
                    (uid,),
                )
            else:
                cur.execute(
                    """
                    SELECT original_transaction_id FROM iap_transactions
                     WHERE device_id = %s AND platform = 'ios'
                       AND original_transaction_id IS NOT NULL
                     ORDER BY created_at DESC LIMIT 1
                    """,
                    (device_id,),
                )
            row = cur.fetchone()
            if row:
                original_tx = row[0]
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).warning("查询购买记录失败: %s", exc)
    finally:
        conn.close()

    if not original_tx:
        raise HTTPException(404, "未找到购买记录，请先在 App 内点「恢复已购」")

    if uid:
        try:
            result = entitlement.sync_entitlement_from_app_store(uid, original_tx)
        except Exception as exc:  # noqa: BLE001
            logging.getLogger(__name__).error("校正会员状态失败: %s", exc)
            raise HTTPException(502, f"向 Apple 查询失败: {exc}")
        return {"status": "ok", **result}

    # 匿名设备：查 Apple 权威状态后写回设备级权益
    try:
        res = entitlement.fetch_subscription_status(original_tx)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).error("查询设备订阅失败: %s", exc)
        raise HTTPException(502, f"向 Apple 查询失败: {exc}")
    if not res.get("found"):
        raise HTTPException(404, res.get("message") or "Apple 未返回订阅数据")

    status_code = res.get("status")
    if status_code in (entitlement.SUB_ACTIVE, entitlement.SUB_GRACE_PERIOD):
        exp = res.get("expires_at")
        fake = {
            "status": 0,
            "latest_receipt_info": [{
                "product_id": res.get("product_id"),
                "transaction_id": original_tx,
                "original_transaction_id": original_tx,
                "expires_date_ms": str(int(exp.timestamp() * 1000)) if exp else "",
            }],
        }
        granted = entitlement.grant_device_from_apple(device_id, fake, "app_store_api")
        return {"status": "ok", "vip": bool(granted.get("ok")),
                "scope": "device", "expires_at": granted.get("expires_at")}

    n = entitlement.revoke_device_by_original_tx(original_tx, "app_store_api_status")
    return {"status": "ok", "vip": False, "scope": "device", "revoked": n}


# ============================================================
# ============================================================
# 启动入口
# ============================================================


# ============================================================
# 启动入口
# ============================================================

# ============================================================
# VIP — 微信支付凭证（安卓专属；iOS 走 Apple IAP）
# ============================================================

def _vip_wx_plans():
    """微信付款双套餐（经营收款码无固定金额，用户扫码后自行输入）。

    annual  = ¥28 / 365 天（env BR_VIP_WX_AMOUNT / BR_VIP_WX_DAYS）
    lifetime= ¥99 / 永久（env BR_VIP_WX_LIFETIME_AMOUNT，expires_at=NULL）

    安全口径：**权益一律以 OCR 识别到的实际付款金额反推**，客户端自报的
    plan_id 只作对账线索，绝不参与权益判定 —— 否则改个参数就能用 28 元买永久。
    """
    return [
        {
            "id": "annual",
            "amount": float(os.getenv("BR_VIP_WX_AMOUNT", "28.00")),
            "days": int(os.getenv("BR_VIP_WX_DAYS", "365")),
        },
        {
            "id": "lifetime",
            "amount": float(os.getenv("BR_VIP_WX_LIFETIME_AMOUNT", "99.00")),
            "days": None,   # 永久会员：expires_at IS NULL
        },
        # 字幕 SVIP：¥10/月。type=subtitle 用于前端路由到 /subtitle/submit
        # （该接口做 OCR 核验 + 写字幕订单 + 同步 VIP 权益）。
        # 权益以 OCR 金额反推，客户端自报 type 只作路由与对账线索。
        {
            "id": "subtitle",
            "type": "subtitle",
            "amount": float(os.getenv("BR_SUBTITLE_PRICE", "10")),
            "days": int(os.getenv("BR_SUBTITLE_DAYS", "30")),
            "includes_vip": True,   # 字幕套餐含同期 VIP 权益
        },
    ]


def _vip_wx_plan_by_amount(amount):
    """按 OCR 实际付款金额反推 **VIP** 套餐（容差 0.01）；无匹配返回 None。

    注意：必须排除字幕套餐（type='subtitle'）。字幕 ¥10 有独立的核验通道
    /subtitle/submit，若在这里被匹配到，用户付 ¥10 会被当成 VIP 发放
    （拿到 VIP 却没有字幕），且金额校验也会放行错误的凭证。
    """
    if amount is None:
        return None
    try:
        a = float(amount)
    except (TypeError, ValueError):
        return None
    for p in _vip_wx_plans():
        if p.get("type") == "subtitle":
            continue                      # 字幕套餐走 /subtitle/submit，不参与 VIP 反推
        if abs(a - p["amount"]) <= 0.011:   # 0.01 + 浮点误差余量
            return p
    return None


@app.get("/api/v2/vip/wechat/plans")
def vip_wechat_plans():
    """返回微信开通套餐；旧字段 amount/days 保留兼容老客户端。

    2026-11-24 起套餐含三档（用户要求「字幕 ¥10/月 纳入扫码页面」）：
      annual   ¥28  / 365 天  VIP 年费
      lifetime ¥99  / 永久    VIP 永久
      subtitle ¥10  / 30 天   字幕 SVIP（含同期 VIP 全部权益）
    """
    plans = _vip_wx_plans()
    return {
        "status": "ok",
        "plans": plans,
        # 旧字段：仍指向年度套餐，老客户端行为不变
        "amount": plans[0]["amount"],
        "days": plans[0]["days"],
        "payee": os.getenv("BR_VIP_WX_PAYEE", "果换米"),
        "currency": "CNY",
        "qr_url": os.getenv("BR_VIP_WX_QR_URL", "/assets/vip/wechat-qr.jpg"),
    }


@app.get("/api/v2/vip/wechat/status")
def vip_wechat_status(request: Request, device_id: Optional[str] = Query(None)):
    """当前用户（或当前设备，5.1.1(v) 匿名购买）最近一笔付款凭证的审核状态。"""
    uid = entitlement.get_user_id_from_request(request)
    if not uid and not device_id:
        return {"status": "ok", "has_proof": False}
    conn = get_conn()
    row = None
    try:
        with conn.cursor() as cur:
            if uid:
                cur.execute(
                    "SELECT status, transfer_no, amount, created_at FROM vip_payment_proofs "
                    "WHERE user_id=%s ORDER BY id DESC LIMIT 1", (uid,))
            else:
                cur.execute(
                    "SELECT status, transfer_no, amount, created_at FROM vip_payment_proofs "
                    "WHERE device_id=%s ORDER BY id DESC LIMIT 1", (device_id,))
            row = cur.fetchone()
    finally:
        conn.close()
    if not row:
        return {"status": "ok", "has_proof": False}
    return {
        "status": "ok", "has_proof": True,
        "review_status": row[0], "transfer_no": row[1],
        "amount": float(row[2]) if row[2] is not None else None,
    }


def _send_vip_confirm_mail(to_addr: str, amount, days: Optional[int], expires_at, transfer_no: str,
                           verified: bool, platform: str) -> bool:
    """微信付款提交成功后的自动确认邮件。

    复用服务器 /home/ubuntu/send_mail.py（与 hourly_health / admin 反馈同一机制）。
    任何异常都只记日志，不影响开通结果。
    """
    import subprocess as _sp
    try:
        exp_txt = expires_at.strftime("%Y-%m-%d") if expires_at else "永久 / Lifetime"
        duration_cn = (f"{days} 天" if days is not None else "永久")
        duration_en = (f"{days} days" if days is not None else "Lifetime")
        amount_cny = f"CNY {float(amount):.2f}" if amount is not None else "-"
        amount_rmb = f"¥{float(amount):.2f}" if amount is not None else "-"
        if verified:
            subject = "寰宇听风 VIP 已开通 · BreezeRadio VIP Activated"
            body = (
                "您好：\n\n"
                "您的微信付款已确认，寰宇听风 VIP 已开通。\n"
                f"- 转账单号：{transfer_no}\n"
                f"- 金额：{amount_rmb}\n"
                f"- 会员时长：{duration_cn}\n"
                f"- 有效期至：{exp_txt}\n\n"
                "祝收听愉快！如有疑问，请回复本邮件或联系 feedback@globalbreezeradio.com。\n\n"
                "----------------------------------------\n\n"
                "Hi,\n\n"
                "Your WeChat payment has been verified and your BreezeRadio VIP is now active.\n"
                f"- Transfer no: {transfer_no}\n"
                f"- Amount: {amount_cny}\n"
                f"- Duration: {duration_en}\n"
                f"- Valid until: {exp_txt}\n\n"
                "Enjoy the music! Questions? Reply to this email or contact feedback@globalbreezeradio.com.\n"
            )
        else:
            subject = "寰宇听风 已收到付款凭证 · BreezeRadio Payment Received"
            body = (
                "您好：\n\n"
                "我们已收到您的微信付款凭证，正在人工核对，通常 24 小时内完成开通，"
                "开通后会再发一封邮件通知您。\n"
                f"- 转账单号：{transfer_no}\n"
                f"- 金额：{amount_rmb}\n"
                f"- 会员时长：{days} 天\n\n"
                "如有疑问，请回复本邮件或联系 feedback@globalbreezeradio.com。\n\n"
                "----------------------------------------\n\n"
                "Hi,\n\n"
                "We have received your WeChat payment proof. Our team is reviewing it manually — "
                "activation is usually completed within 24 hours, and we will email you again once it is done.\n"
                f"- Transfer no: {transfer_no}\n"
                f"- Amount: {amount_cny}\n"
                f"- Duration: {days} days\n\n"
                "Questions? Reply to this email or contact feedback@globalbreezeradio.com.\n"
            )
        script = os.getenv("BR_SEND_MAIL_SCRIPT", "/home/ubuntu/send_mail.py")
        if not os.path.exists(script):
            logger.warning(f"[vip] 确认邮件脚本不存在: {script}")
            return False
        r = _sp.run(["python3", script, subject, body, "--to", to_addr],
                    capture_output=True, text=True, timeout=45)
        ok = r.returncode == 0
        if not ok:
            logger.warning(f"[vip] 确认邮件发送失败({r.returncode}): "
                           f"{((r.stdout or '') + (r.stderr or '')).strip()[:300]}")
        return ok
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[vip] 确认邮件发送异常: {e}")
        return False


@app.post("/api/v2/vip/wechat/submit")
async def vip_wechat_submit(image: UploadFile = File(...), email: Optional[str] = Form(None),
                            request: Request = None,
                            platform: Optional[str] = Query(None, description="客户端平台: ios/android/web"),
                            device_id: Optional[str] = Form(None),
                            plan_id: Optional[str] = Form(None)):
    """安卓/Web 用户上传微信支付成功截图 → OCR → 校验 → 自动/转人工发放 VIP。

    安全设计：
      - transfer_no 唯一索引防重放（同一张截图/单号只能成功提交一次）
      - 双套餐：¥28=年度 / ¥99=永久。**权益按 OCR 实际付款金额反推**，
        plan_id 仅作对账线索，客户端自报不可信（防 28 元买永久）
      - 状态必须含"成功"；收款人(果换米)做模糊包含校验：匹配则自动发放，否则转 pending 人工
      - 截图存私有目录（不暴露公网），含卡号后四位属隐私
      - 权益入库平台标签跟随客户端真实平台（android/web），不再固定 'android'
      - 必须填写联系邮箱：用于发送开通确认邮件（付款凭证之外的联系凭据）

    App Store 5.1.1(v)：**不要求登录**。邮箱仅作联系/通知用，不创建账号。
      * 已登录 → 账号级权益
      * 未登录 → 设备级权益（device_id，与 iOS IAP 一致），登录后可绑定
    """
    uid = entitlement.get_user_id_from_request(request)   # 可能为 None（允许匿名）
    # 登录账号快照（6.17.7）：服务端按 uid 查 users，不信任客户端自报（防伪造/错位开通）；
    # 匿名提交两列均为 NULL，后台用 device_id/contact_email 对账
    owner_name = None
    owner_email = None
    if uid:
        _conn0 = get_conn()
        try:
            with _conn0.cursor() as _cur0:
                _cur0.execute("SELECT name, email FROM users WHERE id=%s", (uid,))
                _row0 = _cur0.fetchone()
                if _row0:
                    owner_name = (_row0[0] or "")[:64] or None
                    owner_email = (_row0[1] or "").strip()[:254] or None
        finally:
            _conn0.close()
    device_id = (device_id or "").strip()
    if not uid and not device_id:
        raise HTTPException(400, "缺少设备标识，请重新打开 App 后重试")
    # 邮箱：必填 + 轻量格式校验（只做能发出邮件的合理性判断，不做严格 RFC 校验）
    email = (email or "").strip()
    if not email:
        raise HTTPException(400, "请填写邮箱地址，用于接收开通确认邮件")
    if len(email) > 254 or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$", email):
        raise HTTPException(400, "邮箱格式不正确，请检查后重试")
    # 入库平台标签跟随客户端真实平台（前端 submit 会带 &platform=）
    p = entitlement.get_client_platform(request, platform)
    plat_tag = p if p in ("android", "web", "ios") else "android"
    data = await image.read()
    if not data or len(data) > 10 * 1024 * 1024:
        raise HTTPException(400, "截图无效或过大（上限 10MB）")

    from ai_service import extract_payment_proof
    proof = extract_payment_proof(data)
    if not proof:
        raise HTTPException(400, "无法识别截图，请确认上传的是微信支付成功截图")

    amount = proof.get("amount")
    status_txt = proof.get("status", "")
    transfer_no = (proof.get("transfer_no") or "").strip()
    payee = proof.get("payee", "")
    # 双套餐：按 OCR 实际金额反推，绝不信客户端自报 plan_id
    plan = _vip_wx_plan_by_amount(amount)
    expect_payee = os.getenv("BR_VIP_WX_PAYEE", "果换米")

    if not transfer_no or len(transfer_no) < 8:
        raise HTTPException(400, "未识别到转账单号，请上传清晰的支付成功截图")

    proof_dir = os.getenv("BR_VIP_WX_PROOF_DIR", "/var/www/breezeradio/vip-proofs")
    os.makedirs(proof_dir, exist_ok=True)
    safe_no = re.sub(r"[^0-9a-zA-Z]", "_", transfer_no)
    owner_tag = str(uid) if uid else ("dev_" + re.sub(r"[^0-9a-zA-Z]", "_", device_id))[:32]
    fpath = os.path.join(proof_dir, f"{owner_tag}_{safe_no}.jpg")
    with open(fpath, "wb") as f:
        f.write(data)

    payee_ok = (expect_payee in payee) or (payee in expect_payee)
    review_note = "" if payee_ok else "payee_mismatch"
    # 客户端自报套餐与实际付款金额不符 → 记线索给后台对账，但不改变权益判定
    if plan_id and plan and str(plan_id).strip() != plan["id"]:
        review_note = (review_note + ";" if review_note else "") + "plan_mismatch:" + str(plan_id)[:32]

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM vip_payment_proofs WHERE transfer_no=%s", (transfer_no,))
            if cur.fetchone():
                raise HTTPException(400, "该转账单号已提交过，请勿重复提交")
            if "成功" not in status_txt:
                raise HTTPException(400, "截图显示支付未成功，请上传『支付成功』截图")
            if not plan:
                _amounts = "/".join(f"¥{p['amount']:.0f}" for p in _vip_wx_plans())
                raise HTTPException(400, f"金额不符：截图 {amount}，应付 {_amounts}（年度/永久）")
            days = plan["days"]          # 永久套餐为 None
            is_lifetime = (days is None)
            product_id = ("wechat:lifetime" if is_lifetime else f"wechat:{days}d")

            # 累加会员时长（与邀请码逻辑一致）：在已有有效会员到期日基础上顺延 days 天，不缩短；
            # 永久套餐（¥99）直接写 expires_at=NULL；已是永久会员则任何套餐都保持永久。
            # 5.1.1(v)：未登录 → 在设备级权益上累加（device_entitlements）
            _ent_tbl = "user_entitlements" if uid else "device_entitlements"
            _owner_col = "user_id" if uid else "device_id"
            _owner_val = uid if uid else device_id
            cur.execute(
                f"SELECT BOOL_OR(expires_at IS NULL) FROM {_ent_tbl} "
                f"WHERE {_owner_col}=%s AND is_active=TRUE "
                f"AND (expires_at IS NULL OR expires_at > NOW())",
                (_owner_val,))
            _perm = cur.fetchone()
            _perm = bool(_perm and _perm[0])
            if is_lifetime or _perm:
                expires_at = None
            else:
                cur.execute(
                    f"SELECT MAX(expires_at) FROM {_ent_tbl} "
                    f"WHERE {_owner_col}=%s AND is_active=TRUE AND expires_at > NOW()",
                    (_owner_val,))
                _latest = cur.fetchone()
                _latest = _latest[0] if _latest and _latest[0] else None
                now = datetime.now(timezone.utc)
                base = _latest if _latest and _latest > now else now
                expires_at = base + timedelta(days=days)

            # 收款码固定为"果换米"，付款成功即视为有效；收款人仅作弱信号记录，不阻断开通
            # （OCR 偶发误识不应影响真实付款用户，伪造截图只能靠每日对账发现）
            if uid:
                cur.execute(
                    """INSERT INTO user_entitlements
                       (user_id,platform,source,product_id,original_transaction_id,
                        expires_at,is_active,created_at,updated_at)
                       VALUES (%s,%s,'wechat_pay',%s,%s,%s,TRUE,NOW(),NOW())
                       ON CONFLICT (user_id,platform,source,original_transaction_id)
                       DO UPDATE SET expires_at=EXCLUDED.expires_at,
                                     is_active=TRUE, updated_at=NOW()""",
                    (uid, plat_tag, product_id, "wechat:" + transfer_no, expires_at))
                entitlement.invalidate_vip_cache(uid)
            else:
                cur.execute(
                    """INSERT INTO device_entitlements
                       (device_id,platform,source,product_id,original_transaction_id,
                        expires_at,is_active,created_at,updated_at)
                       VALUES (%s,%s,'wechat_pay',%s,%s,%s,TRUE,NOW(),NOW())
                       ON CONFLICT (device_id,platform,source,original_transaction_id)
                       DO UPDATE SET expires_at=EXCLUDED.expires_at,
                                     is_active=TRUE, updated_at=NOW()""",
                    (device_id, plat_tag, product_id, "wechat:" + transfer_no, expires_at))
                entitlement.invalidate_device_cache(device_id)
            review_status = "verified"

            cur.execute(
                """INSERT INTO vip_payment_proofs
                   (user_id,platform,transfer_no,amount,payee,method,raw_json,
                    screenshot_path,status,vip_expires_at,review_note,contact_email,device_id,
                    owner_name,owner_email,created_at,updated_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,NOW(),NOW())""",
                (uid, plat_tag, transfer_no, amount, payee, proof.get("method"),
                 json.dumps(proof, ensure_ascii=False), fpath, review_status,
                 expires_at, review_note, email, (device_id or None),
                 owner_name, owner_email))
        conn.commit()
    finally:
        conn.close()

    # 提交成功（自动开通或转人工）都发确认邮件；邮件失败不影响开通结果
    # 永久套餐 days=None → 邮件文案显示"永久"而非"None 天"
    mail_sent = await asyncio.to_thread(
        _send_vip_confirm_mail, email, amount, days, expires_at,
        transfer_no, review_status == "verified", plat_tag)

    if review_status == "verified":
        return {"status": "ok", "vip": True, "review": "auto",
                "plan": plan["id"],
                "permanent": is_lifetime,
                "expires_at": expires_at.isoformat() if expires_at else None,
                "mail_sent": bool(mail_sent)}
    return {"status": "ok", "vip": False, "review": "pending",
            "plan": plan["id"] if plan else None,
            "message": "已提交，客服核对后开通",
            "mail_sent": bool(mail_sent)}


# ============ 字幕 SVIP（¥10/月，手动续费；仅网站/Android App，不走商店内购） ============
SUBTITLE_PRICE = float(os.getenv("BR_SUBTITLE_PRICE", "10"))
SUBTITLE_DAYS = int(os.getenv("BR_SUBTITLE_DAYS", "30"))


def _subtitle_expires(uid: int):
    """当前字幕 SVIP 到期时间（无则 None）。与 VIP 完全独立：
    只认 vip_orders 里 product_id LIKE 'subtitle%' 的成功订单，
    绝不写 user_entitlements（那会把 VIP 一起开出来）。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT MAX(vip_expires_at) FROM vip_orders
                   WHERE user_id = %s AND status = 'success'
                     AND product_id LIKE 'subtitle%%'
                     AND vip_expires_at > NOW()""",
                (uid,),
            )
            row = cur.fetchone()
            return row[0] if row and row[0] else None
    finally:
        conn.close()


@app.get("/api/v2/subtitle/plan")
def subtitle_plan():
    """字幕 SVIP 套餐（公开）：¥10 / 30 天，手动续费。"""
    return {
        "status": "ok",
        "plan": {
            "id": "subtitle_monthly",
            "price": SUBTITLE_PRICE,
            "days": SUBTITLE_DAYS,
            "currency": "CNY",
        },
        "payee": os.getenv("BR_VIP_WX_PAYEE", "果换米"),
        "qr_url": os.getenv("BR_SUBTITLE_WX_QR_URL",
                            os.getenv("BR_VIP_WX_QR_URL", "/assets/vip/wechat-qr.jpg")),
    }


_SUBTITLE_WHITELIST = {"at": 0.0, "ids": []}

# 方案 B（v0.3）：新闻/访谈类标签（与 explore category=news/talk 同一口径，
# 见 _CAT_PATTERNS）。白名单扩到「这类台的 TOP 播放」，不限流类型——
# MP3/AAC 直连流由 Worker live 模式（墙钟窗口）支持，无需 HLS。
_SUBTITLE_NEWS_TALK_TAG_RE = r"(news|talk|information|current|discussion|interview)"

# 手动放行的台（用户点名要字幕、但还没进「收藏 ∪ 30 天 TOP200 ∪ 新闻访谈 TOP200」）。
# 加台只需追加 stations.id 字符串；白名单缓存 1 小时，过期后自动生效。
_SUBTITLE_ALWAYS = ("32220", "303981", "32203")  # NPR 24h / NBC News Radio / Fox News Radio


@app.get("/api/v2/subtitle/stations")
def subtitle_stations():
    """字幕开放台白名单（v0.3 方案 B）：
      = 收藏台
      ∪ 近 30 天播放 TOP 200（全类目，不限流类型）
      ∪ 近 30 天新闻/访谈类播放 TOP 200（不限流类型）

    目的：把转写费用收敛到「用户真正在听的台 + 新闻访谈热门」，覆盖 MP3 直连
    流（Worker live 模式墙钟窗口对齐）。结果缓存 1 小时，查询很轻。
    """
    import time as _t
    now = _t.time()
    if now - _SUBTITLE_WHITELIST["at"] < 3600 and _SUBTITLE_WHITELIST["ids"]:
        ids = _SUBTITLE_WHITELIST["ids"]
        return {"status": "ok", "count": len(ids), "ids": ids, "cached": True}
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                WITH top_all AS (
                    SELECT station_id, COUNT(*) AS c
                      FROM user_history
                     WHERE played_at > NOW() - INTERVAL '30 days'
                     GROUP BY station_id
                     ORDER BY c DESC
                     LIMIT 200
                ), top_news AS (
                    SELECT h.station_id, COUNT(*) AS c
                      FROM user_history h
                      JOIN stations s ON s.id = h.station_id
                     WHERE h.played_at > NOW() - INTERVAL '30 days'
                       AND s.is_active = TRUE
                       AND COALESCE(NULLIF(s.tags_enriched, ''), s.tags) ~* %s
                     GROUP BY h.station_id
                     ORDER BY c DESC
                     LIMIT 200
                ), fav AS (
                    SELECT DISTINCT station_id FROM user_favorites
                     WHERE station_id IS NOT NULL
                ), ids AS (
                    SELECT station_id FROM top_all
                    UNION
                    SELECT station_id FROM top_news
                    UNION
                    SELECT station_id FROM fav
                )
                SELECT s.id::text
                  FROM stations s
                  JOIN ids i ON i.station_id = s.id
                 WHERE s.is_active = TRUE
                """,
                ("\\m" + _SUBTITLE_NEWS_TALK_TAG_RE + "\\M",),
            )
            ids = [r[0] for r in cur.fetchall()]
            for sid in _SUBTITLE_ALWAYS:
                if sid not in ids:
                    ids.append(sid)
    finally:
        conn.close()
    _SUBTITLE_WHITELIST["at"] = now
    _SUBTITLE_WHITELIST["ids"] = ids
    return {"status": "ok", "count": len(ids), "ids": ids}


@app.get("/api/v2/subtitle/status")
def subtitle_status(request: Request):
    """字幕 SVIP 状态：账号级。未登录返回 active=False。"""
    uid = entitlement.get_user_id_from_request(request)
    if not uid:
        return {"status": "ok", "active": False, "logged_in": False}
    exp = _subtitle_expires(uid)
    return {
        "status": "ok",
        "active": bool(exp),
        "logged_in": True,
        "expires_at": exp.isoformat() if exp else None,
        "price": SUBTITLE_PRICE,
        "days": SUBTITLE_DAYS,
    }


@app.post("/api/v2/subtitle/submit")
async def subtitle_submit(request: Request, image: UploadFile = File(...),
                          email: Optional[str] = Form(None)):
    """上传微信付款截图 → OCR 自动核验 → 开通/顺延 30 天字幕 SVIP。

    只写 vip_orders（product_id='subtitle_monthly'），不碰 user_entitlements，
    所以不会顺带开通 VIP。审不过（金额不符/非成功/收款人异常）一律不入权益。
    """
    uid = entitlement.get_user_id_from_request(request)
    if not uid:
        raise HTTPException(401, "请先登录后开通字幕 SVIP")
    data = await image.read()
    if not data or len(data) > 10 * 1024 * 1024:
        raise HTTPException(400, "截图无效或过大（上限 10MB）")

    from ai_service import extract_payment_proof
    proof = extract_payment_proof(data)
    if not proof:
        raise HTTPException(400, "无法识别截图，请上传微信「支付成功」截图")

    amount = proof.get("amount")
    status_txt = proof.get("status", "") or ""
    transfer_no = (proof.get("transfer_no") or "").strip()
    payee = proof.get("payee", "") or ""
    if not transfer_no or len(transfer_no) < 8:
        raise HTTPException(400, "未识别到转账单号，请上传清晰截图")
    if "成功" not in status_txt:
        raise HTTPException(400, "截图显示支付未成功")
    try:
        paid = float(amount)
    except (TypeError, ValueError):
        raise HTTPException(400, "未识别到付款金额")
    if abs(paid - SUBTITLE_PRICE) > 0.5:
        raise HTTPException(400, f"金额不符：截图 ¥{paid:g}，字幕 SVIP 为 ¥{SUBTITLE_PRICE:g}/月")

    expect_payee = os.getenv("BR_VIP_WX_PAYEE", "果换米")
    payee_ok = (expect_payee in payee) or (payee in expect_payee)
    if not payee_ok:
        raise HTTPException(400, "收款人不符，请确认付款到官方收款码")

    proof_dir = os.getenv("BR_VIP_WX_PROOF_DIR", "/var/www/breezeradio/vip-proofs")
    os.makedirs(proof_dir, exist_ok=True)
    safe_no = re.sub(r"[^0-9a-zA-Z]", "_", transfer_no)
    fpath = os.path.join(proof_dir, f"sub_{uid}_{safe_no}.jpg")
    with open(fpath, "wb") as f:
        f.write(data)

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM vip_payment_proofs WHERE transfer_no=%s", (transfer_no,))
            if cur.fetchone():
                raise HTTPException(400, "该转账单号已提交过，请勿重复提交")

            # 顺延：在「当前字幕到期日」与现在中取较晚者 + 30 天
            cur.execute(
                """SELECT MAX(vip_expires_at) FROM vip_orders
                   WHERE user_id=%s AND status='success'
                     AND product_id LIKE 'subtitle%%' AND vip_expires_at > NOW()""",
                (uid,),
            )
            _r = cur.fetchone()
            now = datetime.now(timezone.utc)
            base = _r[0] if _r and _r[0] and _r[0] > now else now
            expires_at = base + timedelta(days=SUBTITLE_DAYS)

            cur.execute(
                """INSERT INTO vip_orders
                   (user_id, channel, platform, order_no, product_id, amount, currency,
                    vip_days, vip_expires_at, status, operator, raw_json)
                   VALUES (%s,'wechat','web',%s,'subtitle_monthly',%s,'CNY',%s,%s,'success',
                           'ocr',%s)""",
                (uid, "subtitle:" + transfer_no, SUBTITLE_PRICE, SUBTITLE_DAYS, expires_at,
                 json.dumps(proof, ensure_ascii=False)),
            )
            plat_tag = entitlement.get_client_platform(request, None)
            cur.execute(
                """INSERT INTO vip_payment_proofs
                   (user_id,platform,transfer_no,amount,payee,method,raw_json,
                    screenshot_path,status,vip_expires_at,review_note,contact_email,device_id,
                    owner_name,owner_email,created_at,updated_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'verified',%s,'subtitle',%s,NULL,
                           NULL,NULL,NOW(),NOW())""",
                (uid, plat_tag if plat_tag in ("android", "web", "ios") else "web",
                 transfer_no, paid, payee, proof.get("method"),
                 json.dumps(proof, ensure_ascii=False), fpath, expires_at,
                 (email or "").strip()[:254] or None),
            )
        conn.commit()
    finally:
        conn.close()

    # ===== SVIP 自然享受 VIP 权益（用户 2026-11-24 定）=====
    # 字幕 SVIP 是比 VIP 更高一档的权益，买了字幕当然应该享有 VIP 全部权益。
    # 实现要点（避免把自己坑了）：
    #   · 到期时间与**字幕到期日同步**，绝不是 +365 天 ——
    #     ¥10 买 1 个月字幕，对应的 VIP 也只有 1 个月，不会白送一年；
    #   · 只延长、不缩短：用户若本身有更晚的 VIP（如年费到 2027），保持不动；
    #   · 永久会员（expires_at IS NULL）一律跳过。
    try:
        _grant_vip_with_subtitle(uid, SUBTITLE_DAYS)
    except Exception as exc:  # noqa: BLE001
        # 补发 VIP 失败不应让用户拿不到字幕权益：字幕已在事务里提交成功。
        logger.error(f"[subtitle] 同步 VIP 权益失败 uid={uid}: {exc}")

    exp = _subtitle_expires(uid)
    return {"status": "ok", "active": True,
            "expires_at": exp.isoformat() if exp else None, "days": SUBTITLE_DAYS,
            "vip_included": True}


def _grant_vip_with_subtitle(uid: int, days: int = None):
    """买字幕 SVIP → **VIP 时长顺延同样天**（用户 2026-11-24 明确要求）。

    定价口径：VIP 是 ¥28/**年**，字幕 SVIP 是 ¥10/**月**。
    买 1 个月 SVIP，VIP 就**延期 1 个月**（在原到期日基础上累加，不是覆盖、不是对齐）。

    举例：
      原 VIP 到 2027-06-01，买 1 个月 SVIP  →  VIP 延期到 2027-07-01
      原无 VIP，买 1 个月 SVIP               →  VIP 到「今天 + 30 天」
      已是永久会员                            →  跳过（永久无需顺延）

    为什么按「累加」而不是「对齐字幕到期日」：
      用户年费 VIP 还剩半年时买 SVIP，若把 VIP 改成字幕的 30 天后，
      等于**吃掉用户已付费的半年 VIP** —— 这是严重事故。
    """
    days = int(days or SUBTITLE_DAYS)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT BOOL_OR(expires_at IS NULL) AS perm, MAX(expires_at) AS latest
                   FROM user_entitlements
                   WHERE user_id=%s AND is_active=TRUE
                     AND (expires_at IS NULL OR expires_at > NOW())""",
                (uid,),
            )
            row = cur.fetchone() or (None, None)
            if row[0]:            # 已是永久会员，永久权益无需顺延
                logger.info(f"[subtitle] uid={uid} 已是永久 VIP，跳过顺延")
                return False
            latest = row[1]
            now = datetime.now(timezone.utc)
            # 基准 = 现有 VIP 到期日与现在的**较晚者**（绝不吃掉剩余时长）
            base = latest if (latest is not None and latest > now) else now
            new_expires = base + timedelta(days=days)
            cur.execute(
                """INSERT INTO user_entitlements
                   (user_id, platform, source, product_id, expires_at, is_active)
                   VALUES (%s, 'web', 'subtitle_svip', 'subtitle_monthly', %s, TRUE)""",
                (uid, new_expires),
            )
        conn.commit()
        logger.info(f"[subtitle] uid={uid} 买 SVIP {days} 天 → VIP 顺延至 {new_expires}")
        return True
    finally:
        conn.close()
        try:
            entitlement.invalidate_vip_cache(uid)   # 清 VIP 状态缓存，前端立即可见
        except Exception:
            pass


@app.post("/api/v2/admin/vip/wechat/review")
async def vip_wechat_review(request: Request):
    """admin 人工审核付款凭证：verify 发放 / reject 驳回。"""
    admin_token = request.headers.get("X-Admin-Token", "")
    if admin_token != os.getenv("BR_ADMIN_TOKEN", ""):
        raise HTTPException(403, "forbidden")
    body = await request.json()
    proof_id = body.get("proof_id")
    action = body.get("action")
    note = body.get("note", "")
    if action not in ("verify", "reject"):
        raise HTTPException(400, "action must be verify or reject")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT user_id, transfer_no, amount, COALESCE(device_id,'') "
                "FROM vip_payment_proofs WHERE id=%s", (proof_id,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "凭证不存在")
            uid, transfer_no, proof_amount, proof_device = row
            if action == "verify":
                # 套餐优先按凭证实际金额反推；管理员可显式 permanent=True 改判永久
                plan = _vip_wx_plan_by_amount(proof_amount)
                permanent = (body.get("permanent") is True) or (plan is not None and plan["days"] is None)
                days = (plan["days"] if plan and plan["days"] is not None
                        else int(os.getenv("BR_VIP_WX_DAYS", "365")))
                product_id = "wechat:lifetime" if permanent else f"wechat:{days}d"
                # 5.1.1(v)：匿名凭证（无 user_id）→ 发放到设备级权益
                _tbl = "user_entitlements" if uid else "device_entitlements"
                _ocol = "user_id" if uid else "device_id"
                _oval = uid if uid else proof_device
                if not _oval:
                    raise HTTPException(400, "匿名凭证缺少 device_id，无法发放")
                # 累加会员时长（与邀请码逻辑一致）：顺延已有有效会员到期日，不缩短；永久会员保持永久
                cur.execute(
                    f"SELECT BOOL_OR(expires_at IS NULL) FROM {_tbl} "
                    f"WHERE {_ocol}=%s AND is_active=TRUE "
                    f"AND (expires_at IS NULL OR expires_at > NOW())",
                    (_oval,))
                _perm = cur.fetchone()
                _perm = bool(_perm and _perm[0])
                if permanent or _perm:
                    expires_at = None
                else:
                    cur.execute(
                        f"SELECT MAX(expires_at) FROM {_tbl} "
                        f"WHERE {_ocol}=%s AND is_active=TRUE AND expires_at > NOW()",
                        (_oval,))
                    _latest = cur.fetchone()
                    _latest = _latest[0] if _latest and _latest[0] else None
                    now = datetime.now(timezone.utc)
                    base = _latest if _latest and _latest > now else now
                    expires_at = base + timedelta(days=days)
                if uid:
                    cur.execute(
                        """INSERT INTO user_entitlements
                           (user_id,platform,source,product_id,original_transaction_id,
                            expires_at,is_active,created_at,updated_at)
                           VALUES (%s,'android','wechat_pay',%s,%s,%s,TRUE,NOW(),NOW())
                           ON CONFLICT (user_id,platform,source,original_transaction_id)
                           DO UPDATE SET expires_at=EXCLUDED.expires_at,
                                         is_active=TRUE, updated_at=NOW()""",
                        (uid, product_id, "wechat:" + transfer_no, expires_at))
                    entitlement.invalidate_vip_cache(uid)
                else:
                    cur.execute(
                        """INSERT INTO device_entitlements
                           (device_id,platform,source,product_id,original_transaction_id,
                            expires_at,is_active,created_at,updated_at)
                           VALUES (%s,'android','wechat_pay',%s,%s,%s,TRUE,NOW(),NOW())
                           ON CONFLICT (device_id,platform,source,original_transaction_id)
                           DO UPDATE SET expires_at=EXCLUDED.expires_at,
                                         is_active=TRUE, updated_at=NOW()""",
                        (proof_device, product_id, "wechat:" + transfer_no, expires_at))
                    entitlement.invalidate_device_cache(proof_device)
                new_status = "verified"
                vip_exp = expires_at
            else:
                new_status = "rejected"
                vip_exp = None
            cur.execute(
                """UPDATE vip_payment_proofs
                   SET status=%s, review_note=%s, reviewed_by=%s, reviewed_at=NOW(),
                       vip_expires_at=%s, updated_at=NOW()
                   WHERE id=%s""",
                (new_status, note, "admin", vip_exp, proof_id))
        conn.commit()
    finally:
        conn.close()
    return {"status": "ok", "action": action, "proof_id": proof_id}


# ============ 电台库购买（C 端一次性买断，个人收款码 + 凭证放权） ============
# 独立于 VIP 会员：买电台库 ≠ 开会员。落点是 library_purchases 表（命中即视为已购全库），
# 前端据此放行「本地库全量下载」。个人收款码无支付回调，自动放权 = OCR 确认金额≈价 +
# 状态含"成功" + 收款人匹配，任一不满足转人工 review。
LIBRARY_PRICE = float(os.getenv("BR_LIBRARY_PURCHASE_PRICE", "99"))
LIBRARY_PAYEE = os.getenv("BR_LIBRARY_PAY_PAYEE", "老非")


def _library_owner_snapshot(uid: Optional[int]):
    """按 uid 取账号快照（防客户端自报）。返回 (owner_name, owner_email)。"""
    if not uid:
        return None, None
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT name, email FROM users WHERE id=%s", (uid,))
            row = cur.fetchone()
            if row:
                return ((row[0] or "")[:64] or None), ((row[1] or "").strip()[:254] or None)
    finally:
        conn.close()
    return None, None


def _library_grant(cur, uid, device_id, transfer_no, granted_by):
    """放权：写 library_purchases（命中 user_id 或 device_id 即已购）。"""
    if uid:
        cur.execute(
            """INSERT INTO library_purchases (user_id, device_id, transfer_no, purchase_type, granted_by)
               VALUES (%s,%s,%s,'library',%s)
               ON CONFLICT (user_id, device_id, purchase_type) DO NOTHING""",
            (uid, device_id, transfer_no, granted_by))
    elif device_id:
        cur.execute(
            """INSERT INTO library_purchases (user_id, device_id, transfer_no, purchase_type, granted_by)
               VALUES (%s,%s,%s,'library',%s)
               ON CONFLICT (user_id, device_id, purchase_type) DO NOTHING""",
            (None, device_id, transfer_no, granted_by))


@app.get("/api/v2/library/purchase/status")
def library_purchase_status(request: Request, device_id: Optional[str] = Query(None)):
    """当前用户/设备是否已购全库。前端轮询此端点决定放行本地全量下载。"""
    uid = entitlement.get_user_id_from_request(request)
    if not uid and not device_id:
        return {"status": "ok", "purchased": False}
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            if uid:
                cur.execute(
                    "SELECT 1 FROM library_purchases WHERE user_id=%s AND purchase_type='library' LIMIT 1",
                    (uid,))
                purchased = bool(cur.fetchone())
            else:
                cur.execute(
                    "SELECT 1 FROM library_purchases WHERE device_id=%s AND purchase_type='library' LIMIT 1",
                    (device_id,))
                purchased = bool(cur.fetchone())
    finally:
        conn.close()
    return {"status": "ok", "purchased": purchased}


@app.post("/api/v2/library/purchase/submit")
async def library_purchase_submit(image: UploadFile = File(...),
                                  email: Optional[str] = Form(None),
                                  request: Request = None,
                                  platform: Optional[str] = Query(None),
                                  device_id: Optional[str] = Form(None)):
    """上传「老非」个人收款码的付款成功截图 → OCR → 金额≈价 + 成功 + 收款人匹配则自动放权。"""
    uid = entitlement.get_user_id_from_request(request)
    owner_name, owner_email = _library_owner_snapshot(uid)
    device_id = (device_id or "").strip()
    if not uid and not device_id:
        raise HTTPException(400, "缺少设备标识，请重新打开 App 后重试")
    email = (email or "").strip()
    if not email:
        raise HTTPException(400, "请填写邮箱，用于付款核对与开通通知")
    if len(email) > 254 or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$", email):
        raise HTTPException(400, "邮箱格式不正确")

    p = entitlement.get_client_platform(request, platform)
    plat_tag = p if p in ("android", "web", "ios") else "android"

    data = await image.read()
    if not data or len(data) > 10 * 1024 * 1024:
        raise HTTPException(400, "截图无效或过大（上限 10MB）")

    from ai_service import extract_payment_proof
    proof = extract_payment_proof(data)
    if not proof:
        raise HTTPException(400, "无法识别截图，请上传清晰的支付成功截图")

    amount = proof.get("amount")
    status_txt = proof.get("status", "")
    transfer_no = (proof.get("transfer_no") or "").strip()
    payee = proof.get("payee", "")
    if not transfer_no or len(transfer_no) < 8:
        raise HTTPException(400, "未识别到转账单号，请上传清晰的支付成功截图")

    # 截图存私有目录（防公网暴露）
    proof_dir = os.getenv("BR_LIBRARY_PROOF_DIR", "/var/www/breezeradio/library-proofs")
    os.makedirs(proof_dir, exist_ok=True)
    safe_no = re.sub(r"[^0-9a-zA-Z]", "_", transfer_no)
    owner_tag = str(uid) if uid else ("dev_" + re.sub(r"[^0-9a-zA-Z]", "_", device_id))[:32]
    fpath = os.path.join(proof_dir, f"{owner_tag}_{safe_no}.jpg")
    with open(fpath, "wb") as f:
        f.write(data)

    # 自动放权判定：金额≈价 + 状态成功 + 收款人匹配（收款人弱信号，模糊包含）
    amount_ok = (amount is not None) and (abs(float(amount) - LIBRARY_PRICE) < 1.0)
    success_ok = "成功" in status_txt
    payee_ok = (LIBRARY_PAYEE in payee) or (payee in LIBRARY_PAYEE) if payee else False
    auto_grant = amount_ok and success_ok and payee_ok
    review_note = []
    if not amount_ok:
        review_note.append("amount_mismatch:%s" % amount)
    if not payee_ok:
        review_note.append("payee_mismatch")

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM library_purchase_proofs WHERE transfer_no=%s", (transfer_no,))
            if cur.fetchone():
                raise HTTPException(400, "该转账单号已提交过，请勿重复提交")
            review_status = "verified" if auto_grant else "pending"
            if auto_grant:
                _library_grant(cur, uid, (device_id or None), transfer_no, "auto")
            cur.execute(
                """INSERT INTO library_purchase_proofs
                   (user_id, device_id, platform, transfer_no, amount, payee, raw_json,
                    screenshot_path, status, review_note, contact_email, owner_name, owner_email,
                    purchase_type, created_at, updated_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'library',NOW(),NOW())""",
                (uid, (device_id or None), plat_tag, transfer_no, amount, payee,
                 json.dumps(proof, ensure_ascii=False), fpath, review_status,
                 (";".join(review_note)) or None, email, owner_name, owner_email))
            proof_id = None
            cur.execute("SELECT lastval FROM setval(pg_get_serial_sequence('library_purchase_proofs','id'))")
            proof_id = cur.fetchone()[0]
        conn.commit()
    finally:
        conn.close()

    return {
        "status": "ok",
        "purchased": auto_grant,
        "review": "auto" if auto_grant else "pending",
        "amount": float(amount) if amount is not None else None,
        "message": "已开通全库" if auto_grant else "已提交，客服核对后开通",
    }


@app.post("/api/v1/ocr/payment-proof")
async def ocr_payment_proof(request: Request):
    """纯 OCR：识别支付成功截图 → 结构化 JSON（{status,amount,payee,transfer_no,method}）。

    收原始图片 body（Content-Type: image/png|jpeg|...），不做 multipart，
    方便同机的其它服务（radiolist/官网商店）用内置 http 直接转发、零依赖。
    不写库、不碰 VIP / library 业务，只把「图 → 字段」暴露出来，
    让那些服务复用寰宇听风的视觉模型识别能力，避免各自配 LLM key。
    判定（金额/收款人/去重）由调用方做——本端点只负责「读得出来」。

    鉴权：配了 BR_OCR_SHARED_KEY 则要求请求头 X-OCR-Key 匹配，否则 403；
    未配置时放行（仅限内网部署场景，公网请配 key）。
    """
    expected = os.getenv("BR_OCR_SHARED_KEY", "").strip()
    provided = (request.headers.get("X-OCR-Key") or "").strip()
    if expected and provided != expected:
        raise HTTPException(403, "OCR key mismatch")
    data = await request.body()
    if not data or len(data) > 10 * 1024 * 1024:
        raise HTTPException(400, "截图无效或过大（上限 10MB）")
    from ai_service import extract_payment_proof
    proof = extract_payment_proof(data)
    if not proof:
        raise HTTPException(422, "无法识别截图，请上传清晰的支付成功截图")
    return {"status": "ok", "proof": proof}


@app.post("/api/v2/admin/library/purchase/review")
async def library_purchase_review(request: Request):
    """admin 人工审核电台库购买凭证：verify 放权 / reject 驳回。"""
    admin_token = request.headers.get("X-Admin-Token", "")
    if admin_token != os.getenv("BR_ADMIN_TOKEN", ""):
        raise HTTPException(403, "forbidden")
    body = await request.json()
    proof_id = body.get("proof_id")
    action = body.get("action")
    note = body.get("note", "")
    if action not in ("verify", "reject"):
        raise HTTPException(400, "action must be verify or reject")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT user_id, COALESCE(device_id,''), transfer_no FROM library_purchase_proofs
                   WHERE id=%s AND purchase_type='library'""", (proof_id,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "凭证不存在")
            uid, device, transfer_no = row
            if action == "verify":
                _library_grant(cur, uid, (device or None), transfer_no, "admin")
                new_status = "verified"
            else:
                new_status = "rejected"
            cur.execute(
                """UPDATE library_purchase_proofs
                   SET status=%s, review_note=COALESCE(%s, review_note), updated_at=NOW()
                   WHERE id=%s""",
                (new_status, (note or None), proof_id))
        conn.commit()
    finally:
        conn.close()
    return {"status": "ok", "action": action, "proof_id": proof_id}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api_server:app", host="0.0.0.0", port=8100, reload=False,
                workers=1,  # 单 worker：进程内 TTL 缓存 100% 命中（双 worker 轮询会拆散命中），
                # 且省 ~80MB 内存；sync 端点走线程池不阻塞事件循环，并发能力不受影响
                # 【修复 2026-09-19】此处原为 limit_max_requests=20000（每 2 万请求自我重启）。
                # 该机制在有 /proxy/audio 流式长连接时是致命的：uvicorn 进入优雅关闭后
                # 永远等不到全部连接关闭，进程卡死在 "Waiting for connections to close"，
                # 端口 8100 不再监听但进程不退出 → systemd 认定 active 不重启 → 全站 502。
                # 内存管控改由 systemd 的 MemoryMax=1536M 兜底。
                timeout_graceful_shutdown=10,  # 优雅关闭最多等 10s，超时强制退出（防僵死）
                timeout_keep_alive=300,  # HTTP 连接保持 5 分钟
                limit_concurrency=300)  # 最大并发连接数
