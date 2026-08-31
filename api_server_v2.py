#!/usr/bin/env python3
"""
BR API 服务 -- 寰宇听风电台数据接口
FastAPI + PostgreSQL + AI 语义搜索/推荐，部署在腾讯云服务器

启动: uvicorn api_server:app --host 0.0.0.0 --port 8100
"""

import hashlib
import json
import logging
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Optional

import httpx
import psycopg2
import psycopg2.extras
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

# AI 服务（无 API Key 时优雅降级）
from ai_service import ai_service

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn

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
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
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
        }
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"status": "error", "db_connected": False, "detail": str(e)},
        )


# ============================================================
# Auth API — 用户认证（从 auth_api.py 合并而来）
# ============================================================

TOKEN_DAYS = 365  # token 有效期


class LoginRequest(BaseModel):
    name: str = ""
    email: str
    device_id: str = ""


class TokenCheck(BaseModel):
    token: str


def make_token():
    return secrets.token_hex(32)


def hash_email(email):
    return hashlib.sha256(email.lower().strip().encode()).hexdigest()[:16]


@app.post("/api/v1/auth/login")
def auth_login(req: LoginRequest):
    email = req.email.lower().strip()
    name = req.name.strip() if req.name else ""
    if not email or "@" not in email:
        raise HTTPException(400, "请输入有效的邮箱地址")

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE email = %s", (email,))
            user = cur.fetchone()

            if user:
                token = make_token()
                if name:
                    cur.execute(
                        "UPDATE users SET token=%s, token_exp=%s, device_id=%s, name=%s, last_login=NOW() WHERE id=%s",
                        (token, datetime.now() + timedelta(days=TOKEN_DAYS), req.device_id, name, user["id"]),
                    )
                else:
                    cur.execute(
                        "UPDATE users SET token=%s, token_exp=%s, device_id=%s, last_login=NOW() WHERE id=%s",
                        (token, datetime.now() + timedelta(days=TOKEN_DAYS), req.device_id, user["id"]),
                    )
                user_id = user["id"]
                final_name = name or user.get("name", "")
            else:
                token = make_token()
                cur.execute(
                    "INSERT INTO users (name, email, device_id, token, token_exp, created_at, last_login) VALUES (%s,%s,%s,%s,%s,NOW(),NOW()) RETURNING id",
                    (name, email, req.device_id, token, datetime.now() + timedelta(days=TOKEN_DAYS)),
                )
                user_id = cur.fetchone()["id"]
                final_name = name

        conn.commit()

        # 查询 created_at 和 last_login（新用户 created_at 由数据库 DEFAULT 生成）
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur2:
            cur2.execute("SELECT created_at, last_login FROM users WHERE id=%s", (user_id,))
            dates = cur2.fetchone() or {}

        return {
            "status": "ok",
            "token": token,
            "user_id": user_id,
            "name": final_name,
            "is_new": not user,
            "created_at": dates.get("created_at").isoformat() if dates.get("created_at") else None,
            "last_login": dates.get("last_login").isoformat() if dates.get("last_login") else None,
        }
    finally:
        conn.close()


@app.post("/api/v1/auth/check")
def auth_check(req: TokenCheck):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, email, device_id, name, created_at, last_login FROM users WHERE token=%s AND token_exp > NOW()",
                (req.token,),
            )
            user = cur.fetchone()
            if not user:
                return {"status": "invalid"}
            return {
                "status": "ok",
                "user_id": user["id"],
                "email": user["email"],
                "name": user.get("name", ""),
                "created_at": user["created_at"].isoformat() if user.get("created_at") else None,
                "last_login": user["last_login"].isoformat() if user.get("last_login") else None,
            }
    finally:
        conn.close()


@app.post("/api/v1/auth/logout")
def auth_logout(req: TokenCheck):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET token=NULL, token_exp=NULL WHERE token=%s", (req.token,))
        conn.commit()
        return {"status": "ok"}
    finally:
        conn.close()


# ============================================================
# API v1 -- 播放上报
# ============================================================

class CheckIn(BaseModel):
    station_id: str
    delay_ms: int = 0
    success: bool = True


@app.post("/api/v1/checkin")
def checkin(data: CheckIn):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE stations SET lastcheckok = %s, delay_ms = %s, lastchecktime = NOW(), updated_at = NOW() WHERE station_uuid = %s",
                (data.success, data.delay_ms, data.station_id),
            )
            if cur.rowcount == 0:
                return {"status": "not_found", "id": data.station_id}
        conn.commit()
        return {"status": "ok", "id": data.station_id, "delay_ms": data.delay_ms}
    finally:
        conn.close()


# ============================================================
# API v2 -- 用户系统
# ============================================================

class ShareSettings(BaseModel):
    is_public: bool
    duration_type: str = "permanent"  # permanent, 1h, 1d, 7d


class ImportFavorites(BaseModel):
    station_ids: list[int]


@app.post("/api/v2/me/share-settings")
def update_share_settings(req: ShareSettings, request: Request):
    """设置收藏分享状态及有效期"""
    uid = get_user_id(request)
    
    # 计算过期时间
    expires_at = None
    now = datetime.now()
    if req.duration_type == "1h":
        expires_at = now + timedelta(hours=1)
    elif req.duration_type == "1d":
        expires_at = now + timedelta(days=1)
    elif req.duration_type == "7d":
        expires_at = now + timedelta(days=7)
    
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 检查是否已有配置
            cur.execute("SELECT share_token FROM user_share_configs WHERE user_id = %s", (uid,))
            row = cur.fetchone()
            if row:
                token = row[0]
            else:
                token = secrets.token_urlsafe(12)
            
            # 更新或插入配置
            cur.execute("""
                INSERT INTO user_share_configs (user_id, share_token, is_public, expires_at, updated_at)
                VALUES (%s, %s, %s, %s, NOW())
                ON CONFLICT (user_id) DO UPDATE 
                SET is_public = EXCLUDED.is_public, 
                    expires_at = EXCLUDED.expires_at, 
                    updated_at = NOW()
            """, (uid, token, req.is_public, expires_at))
            
        conn.commit()
        return {"status": "ok", "share_token": token, "expires_at": expires_at.isoformat() if expires_at else "permanent"}
    finally:
        conn.close()


@app.get("/api/v2/share/favorites/{token}")
def get_shared_favorites(token: str):
    """通过 Token 获取公开的收藏列表（含时限校验）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 1. 校验 Token 和时限
            cur.execute(
                "SELECT user_id FROM user_share_configs WHERE share_token = %s AND is_public = true", 
                (token,)
            )
            config = cur.fetchone()
            if not config:
                raise HTTPException(404, "分享链接不存在或已关闭")
            
            # 检查是否过期
            cur.execute("SELECT expires_at FROM user_share_configs WHERE user_id = %s", (config["user_id"],))
            exp = cur.fetchone()["expires_at"]
            if exp and exp < datetime.now():
                raise HTTPException(410, "该分享链接已过期")
            
            # 2. 获取该用户的收藏电台
            uid = config["user_id"]
            cur.execute(
                """SELECT s.id, s.station_uuid, s.name, s.favicon, s.country, s.language, s.tags
                   FROM stations s
                   JOIN user_favorites uf ON s.id = uf.station_id
                   WHERE uf.user_id = %s ORDER BY uf.added_at DESC""",
                (uid,),
            )
            rows = cur.fetchall()
            
        return {"status": "ok", "count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.post("/api/v2/me/import-favorites")
def import_favorites(req: ImportFavorites, request: Request):
    """将选中的电台导入个人收藏（去重）"""
    uid = get_user_id(request)
    if not req.station_ids:
        return {"status": "ok", "imported_count": 0}
    
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 批量插入，利用 ON CONFLICT DO NOTHING 实现去重
            for sid in req.station_ids:
                cur.execute(
                    "INSERT INTO user_favorites (user_id, station_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                    (uid, sid),
                )
            imported = cur.rowcount # 注意：psycopg2 的 rowcount 在循环中可能不准确，这里简单处理
        conn.commit()
        return {"status": "ok", "message": f"成功导入 {len(req.station_ids)} 个电台"}
    finally:
        conn.close()


def get_user_id(request):

    token = request.headers.get("Authorization", "").replace("Bearer ", "")
    if not token:
        raise HTTPException(401, "请先登录")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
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


class HistoryRecord(BaseModel):
    station_id: str
    duration: int = 0
    source: str = "click"


class SyncFavoritesBatch(BaseModel):
    favorites: list = []


class ProfileUpdate(BaseModel):
    name: str


@app.get("/api/v2/me/profile")
def get_my_profile(request: Request):
    """返回用户详细资料（含创建/最后登录日期）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, email, name, created_at, last_login FROM users WHERE id=%s",
                (uid,),
            )
            user = cur.fetchone()
            if not user:
                raise HTTPException(404, "用户不存在")
            return {
                "status": "ok",
                "data": {
                    "user_id": user["id"],
                    "email": user["email"],
                    "name": user.get("name", ""),
                    "created_at": user["created_at"].isoformat() if user.get("created_at") else None,
                    "last_login": user["last_login"].isoformat() if user.get("last_login") else None,
                }
            }
    finally:
        conn.close()


@app.put("/api/v2/me/profile")
def update_my_profile(req: ProfileUpdate, request: Request):
    """更新用户昵称"""
    uid = get_user_id(request)
    new_name = req.name.strip() if req.name else ""
    if not new_name:
        raise HTTPException(400, "昵称不能为空")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET name=%s WHERE id=%s", (new_name, uid))
        conn.commit()
        return {"status": "ok", "name": new_name}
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
def sync_favorites_batch(req: SyncFavoritesBatch, request: Request):
    """全量替换收藏：先清空该用户所有收藏，再批量插入客户端上传的列表"""
    uid = get_user_id(request)
    conn = get_conn()
    synced = 0
    not_found = []
    try:
        with conn.cursor() as cur:
            # 先清空该用户所有收藏（客户端是权威来源）
            cur.execute("DELETE FROM user_favorites WHERE user_id = %s", (uid,))
            for fav in req.favorites:
                station_id = (fav.get("station_id") or fav.get("id") or "").strip().replace('\u200b', '').replace('\u200c', '')
                name = fav.get("name", "")
                if not station_id and not name:
                    continue
                # 尝试匹配：1) 数字 id  2) station_uuid  3) 名称
                matched_id = None
                # 1) 尝试作为数字 id 匹配
                try:
                    sid_int = int(station_id)
                    cur.execute("SELECT id FROM stations WHERE id = %s", (sid_int,))
                    row = cur.fetchone()
                    if row:
                        matched_id = row[0]
                except (ValueError, TypeError):
                    pass
                # 2) 尝试作为 station_uuid 匹配
                if matched_id is None:
                    cur.execute("SELECT id FROM stations WHERE station_uuid = %s", (station_id,))
                    row = cur.fetchone()
                    if row:
                        matched_id = row[0]
                # 3) 尝试作为名称匹配
                if matched_id is None and name:
                    cur.execute("SELECT id FROM stations WHERE name = %s LIMIT 1", (name,))
                    row = cur.fetchone()
                    if row:
                        matched_id = row[0]
                if matched_id is not None:
                    # 已清空过，直接 INSERT 即可
                    cur.execute(
                        "INSERT INTO user_favorites (user_id, station_id) VALUES (%s,%s)",
                        (uid, matched_id),
                    )
                    synced += 1
                else:
                    not_found.append(station_id or name)
            conn.commit()
        return {"status": "ok", "synced_count": synced, "not_found_count": len(not_found)}
    finally:
        conn.close()


def _extract_client_ip(request: Request) -> str:
    """从请求中提取客户端真实 IP"""
    forwarded = request.headers.get("X-Forwarded-For", "")
    real_ip = request.headers.get("X-Real-IP", "")
    return (forwarded.split(",")[0].strip() or real_ip or request.client.host or "0.0.0.0")


@app.delete("/api/v2/me/history/{record_id}")
def delete_history_record(record_id: int, request: Request):
    """删除单条收听历史记录"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 只删除属于当前用户的记录
            cur.execute(
                "DELETE FROM user_history WHERE id=%s AND user_id=%s",
                (record_id, uid),
            )
            if cur.rowcount == 0:
                raise HTTPException(404, "记录不存在或没有权限")
        conn.commit()
        return {"status": "ok", "deleted_id": record_id}
    finally:
        conn.close()


@app.post("/api/v2/me/history")
def record_history(req: HistoryRecord, request: Request):
    uid = get_user_id(request)
    ip = _extract_client_ip(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO user_history (user_id, station_id, duration, source, ip_address) VALUES (%s,%s,%s,%s,%s)",
                (uid, req.station_id, req.duration, req.source, ip),
            )
        conn.commit()
        return {"status": "ok", "ip": ip}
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

            # 获取历史记录并关联电台信息（station_id 为 integer，直接 JOIN stations.id）
            cur.execute(
                """SELECT uh.id, uh.station_id, uh.duration, uh.source, uh.played_at,
                          s.name as station_name, s.favicon, s.country, s.url_resolved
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


@app.get("/api/v2/me/history/top-stations")
def get_top_stations(request: Request, limit: int = 5):
    """获取用户累计收听时间最多的电台（按收听时长降序）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT uh.station_id,
                          COALESCE(s.name, '未知电台') as station_name,
                          s.favicon, s.url_resolved,
                          SUM(uh.duration) as total_duration
                   FROM user_history uh
                   LEFT JOIN stations s ON uh.station_id = s.id
                   WHERE uh.user_id = %s AND uh.duration >= 30
                   GROUP BY uh.station_id, s.name, s.favicon, s.url_resolved
                   ORDER BY total_duration DESC
                   LIMIT %s""",
                (uid, limit),
            )
            rows = cur.fetchall()
        return {
            "count": len(rows),
            "limit": limit,
            "data": [dict(r) for r in rows],
        }
    except Exception as e:
        logger.error(f"[top-stations] error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@app.get("/api/v2/me/stats")
def get_my_stats(request: Request):
    """获取用户统计信息（从 user_stats 表）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM user_stats WHERE user_id = %s", (uid,))
            row = cur.fetchone()
        if not row:
            return {"found": False}
        data = dict(row)
        data["total_listen_hours"] = data["total_listen_duration"] // 3600
        data["total_listen_minutes"] = (data["total_listen_duration"] % 3600) // 60
        return {"found": True, "data": data}
    except Exception as e:
        logger.error(f"[stats] error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


# ============================================================
# 电台列表 & 推荐（原有）
# ============================================================

@app.get("/api/v2/recommendations")
def get_recommendations(request: Request, limit: int = 10):
    """基于标签的传统推荐（LIKE 查询）"""
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT DISTINCT trim(UNNEST(string_to_array(s.tags, ','))) as tag
                   FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                   WHERE uf.user_id = %s AND s.tags != ''
                   UNION
                   SELECT DISTINCT trim(UNNEST(string_to_array(s.tags, ',')))
                   FROM stations s JOIN user_history uh ON s.id = uh.station_id
                   WHERE uh.user_id = %s AND s.tags != ''
                   LIMIT 20""",
                (uid, uid),
            )
            tags = [r["tag"] for r in cur.fetchall() if r["tag"]]

            if not tags:
                cur.execute(
                    "SELECT * FROM stations WHERE delay_ms > 0 ORDER BY clickcount DESC, delay_ms ASC LIMIT %s",
                    (limit,),
                )
            else:
                like_clauses = " OR ".join(["s.tags ILIKE %s" for _ in tags[:5]])
                params = [f"%{t}%" for t in tags[:5]] + [uid, limit]
                cur.execute(
                    f"""SELECT DISTINCT s.* FROM stations s
                        WHERE ({like_clauses})
                        AND s.id NOT IN (SELECT station_id FROM user_favorites WHERE user_id=%s)
                        AND delay_ms > 0
                        ORDER BY clickcount DESC, delay_ms ASC LIMIT %s""",
                    params,
                )
            rows = cur.fetchall()
        return {"count": len(rows), "tags": tags, "data": [dict(r) for r in rows], "source": "sql"}
    finally:
        conn.close()


@app.get("/api/v1/stations")
def list_stations(
    country: Optional[str] = Query(None, description="国家代码，如 CN, JP"),
    language: Optional[str] = Query(None, description="语言，如 chinese, english"),
    tag: Optional[str] = Query(None, description="标签关键词"),
    keyword: Optional[str] = Query(None, description="名称关键词搜索"),
    codec: Optional[str] = Query(None, description="编码格式，如 MP3, AAC"),
    limit: int = Query(50, ge=1, le=200, description="每页条数"),
    offset: int = Query(0, ge=0, description="偏移量"),
    sort: str = Query("clickcount", description="排序字段: clickcount, bitrate, votes"),
    order: str = Query("desc", description="排序方向: asc, desc"),
):
    allowed_sort = {"clickcount", "bitrate", "votes", "name", "created_at"}
    if sort not in allowed_sort:
        raise HTTPException(400, f"不支持的排序字段: {sort}")
    if order not in ("asc", "desc"):
        raise HTTPException(400, "order 只能是 asc 或 desc")

    conditions = []
    params = []

    if country:
        conditions.append("countrycode = %s")
        params.append(country.upper())
    if language:
        conditions.append("language = %s")
        params.append(language.lower())
    if tag:
        conditions.append("tags ILIKE %s")
        params.append(f"%{tag}%")
    if keyword:
        conditions.append(
            "(name ILIKE %s OR country ILIKE %s OR language ILIKE %s "
            "OR tags ILIKE %s OR codec ILIKE %s OR homepage ILIKE %s)"
        )
        k = f"%{keyword}%"
        params.extend([k, k, k, k, k, k])
    if codec:
        conditions.append("codec = %s")
        params.append(codec.upper())

    where_clause = "WHERE " + " AND ".join(conditions) if conditions else ""
    order_clause = "clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC"
    if sort != "clickcount":
        order_clause = f"{sort} {'DESC' if order == 'desc' else 'ASC'}"

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            count_sql = f"SELECT count(*) as total FROM stations {where_clause}"
            cur.execute(count_sql, params)
            total = cur.fetchone()["total"]

            query_sql = f"""
                SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
                       country, countrycode, state, language, languagecodes,
                       tags, codec, bitrate, hls, votes, delay_ms,
                       clickcount, clicktrend, stream_type,
                       lastcheckok, lastchecktime,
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
            "data": [dict(r) for r in rows],
        }
    finally:
        conn.close()


@app.get("/api/v1/stations/top")
def top_stations(
    country: Optional[str] = Query(None),
    limit: int = Query(20, ge=1, le=100),
):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if country:
                cur.execute(
                    "SELECT * FROM stations WHERE countrycode = %s ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC LIMIT %s",
                    (country.upper(), limit),
                )
            else:
                cur.execute(
                    "SELECT * FROM stations ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC LIMIT %s",
                    (limit,),
                )
            rows = cur.fetchall()
        return {"count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.get("/api/v1/stations/top100")
def top100():
    from pathlib import Path
    fp = Path(__file__).parent / "static" / "top100.json"
    if fp.exists():
        return json.loads(fp.read_text(encoding="utf-8"))
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM stations ORDER BY clickcount DESC, "
                "CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC "
                "LIMIT 100"
            )
            rows = cur.fetchall()
        return {"count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.get("/api/v1/stations/new")
def new_stations(limit: int = Query(20, ge=1, le=50, description="返回条数")):
    """获取最新入库的电台（按 created_at 降序）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
                          country, countrycode, state, language, languagecodes,
                          tags, codec, bitrate, hls, votes, delay_ms,
                          clickcount, clicktrend, stream_type,
                          lastcheckok, lastchecktime,
                          created_at, updated_at
                   FROM stations
                   WHERE created_at IS NOT NULL
                   ORDER BY created_at DESC
                   LIMIT %s""",
                (limit,),
            )
            rows = cur.fetchall()
        return {"count": len(rows), "limit": limit, "data": [dict(r) for r in rows]}
    finally:
        conn.close()


# ============================================================
# 电台登记 — 用户提交新电台（必须在 /{station_id} 之前）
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
    broadcast_start: str = ""  # HH:MM 格式，UTC 时间
    broadcast_end: str = ""    # HH:MM 格式，UTC 时间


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


@app.post("/api/v1/stations/register")
def register_station(sub: StationSubmission):
    """用户提交新电台登记 - 自动审核"""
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
                    "CN": "China", "TW": "Taiwan", "HK": "Hong Kong", "JP": "Japan",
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

            # 4. 审核通过，直接插入 stations 表
            country_names = {
                "CN": "China", "TW": "Taiwan", "HK": "Hong Kong", "JP": "Japan",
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
            
            # 插入到 stations 表
            new_station_uuid = str(uuid.uuid4())
            cur.execute(
                """INSERT INTO stations
                   (station_uuid, name, url, homepage, favicon, country, countrycode, language, codec, bitrate, tags, is_active, lastcheckok, lastchecktime)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, true, true, NOW())
                   RETURNING id""",
                (new_station_uuid, name, url, sub.homepage, sub.favicon, country, sub.countrycode, sub.language, codec, bitrate, sub.tags),
            )
            station_id = cur.fetchone()[0]
            
            # 同时记录到 station_submissions 作为审核日志
            cur.execute(
                """INSERT INTO station_submissions
                   (name, url, homepage, favicon, country, countrycode, language, codec, bitrate, tags, description, submitter_name, submitter_email, timezone, broadcast_start, broadcast_end, status, station_id, reviewed_at, admin_notes)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'approved', %s, NOW(), '自动审核通过')
                   RETURNING id""",
                (name, url, sub.homepage, sub.favicon, country, sub.countrycode, sub.language, codec, bitrate, sub.tags, sub.description, sub.submitter_name, sub.submitter_email, sub.timezone, sub.broadcast_start or None, sub.broadcast_end or None, station_id),
            )
            submission_id = cur.fetchone()[0]
            
            conn.commit()

        logger.info(f"[station_register] 自动审核通过 #{submission_id}: {name} ({url}) -> station_id={station_id}")
        return {
            "status": "ok",
            "submission_id": submission_id,
            "station_id": station_id,
            "message": "提交成功，电台已自动加入数据库",
            "auto_approved": True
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
def check_station_url(url: str = Query(..., description="音频流 URL")):
    """检测音频流 URL 是否可访问，并尝试提取编码和码率"""
    if not url.startswith(("http://", "https://")):
        return {"ok": False, "detail": "无效的 URL"}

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
def stats():
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT count(*) as total_stations FROM stations")
            total = cur.fetchone()["total_stations"]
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
        return {
            "total_stations": total,
            "total_countries": countries,
            "total_languages": languages,
            "online_stations": online,
            "top_countries": top_countries,
            "ai_available": ai_service.available(),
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
                              tags, codec, bitrate, clickcount, delay_ms
                       FROM stations
                       WHERE language = %s AND delay_ms > 0
                       ORDER BY clickcount DESC, delay_ms ASC
                       LIMIT %s""",
                    (lang.lower(), limit),
                )
            else:
                cur.execute(
                    """SELECT id, station_uuid, name, country, countrycode, language,
                              tags, codec, bitrate, clickcount, delay_ms
                       FROM stations
                       WHERE delay_ms > 0
                       ORDER BY clickcount DESC, delay_ms ASC
                       LIMIT %s""",
                    (limit,),
                )
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


@app.get("/api/v1/ai/search")
def ai_search(q: str = Query(..., min_length=1, description="自然语言搜索词"), limit: int = Query(5, ge=1, le=10)):
    """
    AI 语义搜索 -- 用自然语言描述想听的电台类型
    例: /api/v1/ai/search?q=适合开车听的摇滚电台
    """
    if not ai_service.available():
        # 降级: 常规 LIKE 搜索
        conn = get_conn()
        try:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                k = f"%{q}%"
                cur.execute(
                    """SELECT id, station_uuid, name, country, language, tags, codec,
                              clickcount, delay_ms
                       FROM stations
                       WHERE (name ILIKE %s OR tags ILIKE %s OR language ILIKE %s)
                         AND delay_ms > 0
                       ORDER BY clickcount DESC LIMIT %s""",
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

    # AI 语义搜索
    candidates = _fetch_candidates(30)
    if not candidates:
        return {"query": q, "count": 0, "data": [], "source": "ai"}

    stations_json = json.dumps(candidates, ensure_ascii=False)
    result = ai_service.search_query(q, stations_json)

    # 解析 AI 返回的 JSON
    try:
        matched = json.loads(result or "[]")
    except (json.JSONDecodeError, TypeError):
        matched = []

    # 用搜索结果补全完整电台信息
    matched_ids = {m.get("station_id") for m in matched if m.get("station_id")}
    data = []
    reasons = {}
    for m in matched:
        reasons[m.get("station_id")] = m.get("reason", "")

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            for sid in list(matched_ids)[:limit]:
                sid_str = str(sid)
                # AI 可能返回整数 id 或 UUID；用 id 列匹配（整数），station_uuid 容错
                try:
                    int(sid_str)
                    cur.execute("SELECT * FROM stations WHERE id = %s", (int(sid_str),))
                except ValueError:
                    cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (sid_str,))
                row = cur.fetchone()
                if row:
                    d = dict(row)
                    d["ai_reason"] = reasons.get(sid, "")
                    data.append(d)
        return {"query": q, "count": len(data), "data": data, "source": "ai"}
    finally:
        conn.close()


@app.get("/api/v1/ai/describe")
def ai_describe(station_uuid: str = Query(..., description="电台 UUID"),
                lang: str = Query("zh", description="语言: zh=中文, en=English")):
    """AI 生成电台简介（支持多语言）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_uuid,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "电台不存在")
            station = dict(row)

        if not ai_service.available():
            if lang == "en":
                desc = f"{station['name']}, a {station.get('language','')} radio station from {station.get('country','unknown')}. Tags: {station.get('tags','')}"
            else:
                desc = f"{station['name']}，来自{station.get('country','未知')}的{station.get('language','')}电台，标签: {station.get('tags','')}"
            return {
                "station_uuid": station_uuid,
                "name": station["name"],
                "description": desc,
                "source": "fallback",
            }

        if lang == "en":
            info = f"Name: {station['name']}\nCountry: {station.get('country','')}\nLanguage: {station.get('language','')}\nTags: {station.get('tags','')}\nCodec: {station.get('codec','')} {station.get('bitrate','')}kbps"
        else:
            info = f"名称: {station['name']}\n国家: {station.get('country','')}\n语言: {station.get('language','')}\n标签: {station.get('tags','')}\n编码: {station.get('codec','')} {station.get('bitrate','')}kbps"
        raw = ai_service.describe(info, lang=lang)

        err_msg = "AI generation failed" if lang == "en" else "AI 生成失败"
        description = err_msg
        subtitle = ""
        if raw:
            parts = raw.split("---sep---", 1)
            if len(parts) == 2:
                subtitle = parts[0].strip()
                description = parts[1].strip()
            else:
                description = raw.strip()
        return {
            "station_uuid": station_uuid,
            "name": station["name"],
            "description": description,
            "subtitle": subtitle,
            "source": "ai",
        }
    finally:
        conn.close()


@app.get("/api/v2/ai/recommendations")
def ai_recommendations(request: Request, limit: int = Query(5, ge=1, le=10), lang: str = Query(None)):
    """AI 智能推荐 -- 基于用户行为自动推断偏好并推荐"""
    uid = None
    try:
        uid = get_user_id(request)
    except HTTPException:
        pass  # 未登录也可用，降级为热门推荐

    conn = get_conn()
    user_tags = []
    user_likes = ""

    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if uid:
                # 获取用户标签偏好
                cur.execute(
                    """SELECT DISTINCT trim(UNNEST(string_to_array(s.tags, ','))) as tag
                       FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                       WHERE uf.user_id = %s AND s.tags != ''
                       LIMIT 10""",
                    (uid,),
                )
                user_tags = [r["tag"] for r in cur.fetchall() if r["tag"]]

                # 记录用户最近在听的电台
                cur.execute(
                    """SELECT s.name FROM stations s JOIN user_history uh ON s.id = uh.station_id
                       WHERE uh.user_id = %s ORDER BY uh.played_at DESC LIMIT 3""",
                    (uid,),
                )
                user_likes = ", ".join([r["name"] for r in cur.fetchall()])

            # 获取候选电台（已有标签偏好就按标签查，否则查热门）
            if user_tags and uid:
                like_clauses = " OR ".join(["s.tags ILIKE %s" for _ in user_tags[:5]])
                params = [f"%{t}%" for t in user_tags[:5]] + [uid, limit * 6]
                cur.execute(
                    f"""SELECT DISTINCT s.id, s.station_uuid, s.name, s.country, s.language,
                              s.tags, s.codec, s.bitrate, s.clickcount, s.delay_ms
                       FROM stations s
                       WHERE ({like_clauses})
                         AND s.id NOT IN (SELECT station_id FROM user_favorites WHERE user_id=%s)
                         AND s.delay_ms > 0
                       ORDER BY s.clickcount DESC, s.delay_ms ASC
                       LIMIT %s""",
                    params,
                )
            else:
                cur.execute(
                    """SELECT id, station_uuid, name, country, language,
                              tags, codec, bitrate, clickcount, delay_ms
                       FROM stations WHERE delay_ms > 0
                       ORDER BY clickcount DESC, delay_ms ASC
                       LIMIT %s""",
                    (limit * 6,),
                )
            candidates = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    if not ai_service.available() or len(candidates) < 3:
        return {
            "count": min(len(candidates), limit),
            "data": candidates[:limit],
            "source": "sql",
            "tags": user_tags,
        }

    stations_json = json.dumps(candidates, ensure_ascii=False)
    result = ai_service.recommend(user_tags, stations_json, user_likes)

    try:
        matched = json.loads(result or "[]")
    except (json.JSONDecodeError, TypeError):
        matched = []

    matched_ids = {m.get("station_id") for m in matched if m.get("station_id")}
    reasons = {m.get("station_id"): m.get("reason", "") for m in matched}

    # 用 AI 结果从 candidates 中提取完整信息
    data = []
    for c in candidates:
        sid_uuid = c.get("station_uuid")
        sid_int = str(c.get("id", ""))
        if sid_uuid in matched_ids or sid_int in matched_ids:
            c["ai_reason"] = reasons.get(sid_uuid, "") or reasons.get(sid_int, "")
            data.append(c)

    # 不够数用热门补
    if len(data) < limit:
        for c in candidates:
            sid_uuid = c.get("station_uuid")
            sid_int = str(c.get("id", ""))
            if sid_uuid not in matched_ids and sid_int not in matched_ids and len(data) < limit:
                data.append(c)

    return {
        "count": len(data),
        "data": data[:limit],
        "source": "ai",
        "tags": user_tags,
    }


# ============================================================
# API v2 -- 音频特征推荐
# ============================================================

def get_user_audio_prefs(request):
    """从 token 获取 user_email → 查询 user_preferences"""
    token = request.headers.get("Authorization", "").replace("Bearer ", "")
    if not token:
        return None
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT email FROM users WHERE token=%s AND token_exp > NOW()",
                (token,),
            )
            user = cur.fetchone()
            if not user:
                return None
            cur.execute(
                "SELECT * FROM user_preferences WHERE user_email = %s",
                (user["email"],),
            )
            prefs = cur.fetchone()
            return dict(prefs) if prefs else None
    finally:
        conn.close()


def get_audio_similar_stations(email: str = None, audio_type: str = None,
                                energy: float = None, pitch: float = None,
                                speech_ratio: float = None,
                                exclude_ids: list = None, limit: int = 20):
    """根据音频特征找到相似电台（排除用户已收藏的）"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            conditions = [
                "s.audio_type IS NOT NULL",
                "s.audio_energy IS NOT NULL",
                "s.delay_ms > 0",
            ]
            params = []

            # 精确匹配音频类型
            if audio_type and audio_type != "silence":
                conditions.append("s.audio_type = %s")
                params.append(audio_type)

            # 能量范围 ±0.15
            if energy is not None:
                conditions.append("ABS(s.audio_energy - %s) < 0.15")
                params.append(energy)

            # 音调范围 ±800Hz
            if pitch is not None and pitch > 0:
                conditions.append("ABS(s.audio_pitch - %s) < 800")
                params.append(pitch)

            # 人声比例范围 ±0.15
            if speech_ratio is not None:
                conditions.append("ABS(s.audio_speech_ratio - %s) < 0.15")
                params.append(speech_ratio)

            # 排除已收藏
            if email:
                conditions.append(
                    "s.id NOT IN (SELECT station_id FROM user_favorites uf "
                    "JOIN users u ON u.id = uf.user_id WHERE u.email = %s)"
                )
                params.append(email)

            if exclude_ids:
                placeholders = ",".join("%s" for _ in exclude_ids)
                conditions.append(f"s.id NOT IN ({placeholders})")
                params.extend(exclude_ids)

            where = "WHERE " + " AND ".join(conditions)

            # 排序：能量越接近 + 点击量高 → 排在前面
            order_by = "ORDER BY s.clickcount DESC, s.delay_ms ASC"

            sql = f"""SELECT s.id, s.station_uuid, s.name, s.country, s.language,
                             s.tags, s.codec, s.bitrate, s.clickcount, s.delay_ms,
                             s.audio_type, s.audio_energy, s.audio_pitch,
                             s.audio_speech_ratio, s.audio_tempo
                      FROM stations s
                      {where}
                      {order_by}
                      LIMIT %s"""
            params.append(limit)
            cur.execute(sql, params)
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


@app.get("/api/v2/audio/recommendations")
def audio_recommendations(
    request: Request,
    limit: int = Query(5, ge=1, le=10),
    lang: str = Query(None),
):
    """
    音频特征推荐
    基于用户收听的电台的音频特征（语音/音乐/能量/音调），
    寻找音频特征相似的电台，结合 AI 生成推荐理由。
    """
    # 获取用户音频偏好
    prefs = get_user_audio_prefs(request)

    # 获取当前用户邮箱（用于排除已收藏）
    token = request.headers.get("Authorization", "").replace("Bearer ", "")
    user_email = None
    if token:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT email FROM users WHERE token=%s AND token_exp > NOW()",
                    (token,),
                )
                row = cur.fetchone()
                if row:
                    user_email = row[0]
        finally:
            conn.close()

    # 从 user_preferences 提取特征
    audio_type = prefs.get("preferred_audio_type") if prefs else None
    energy = prefs.get("preferred_energy") if prefs else None
    pitch = prefs.get("preferred_pitch") if prefs else None
    speech_ratio = prefs.get("preferred_speech_ratio") if prefs else None

    # 如果 user_preferences 没数据，回退到热门
    if not prefs or not any([audio_type, energy, pitch]):
        # 回退：使用现有 AI 推荐（已包含音频信息增强）
        return get_fallback_recommendations(request, limit, lang)

    # 查询音频特征相似的电台
    candidates = get_audio_similar_stations(
        email=user_email,
        audio_type=audio_type,
        energy=energy,
        pitch=pitch,
        speech_ratio=speech_ratio,
        limit=limit * 6,
    )

    if not candidates:
        return get_fallback_recommendations(request, limit, lang)

    # 用 AI 排序并生成推荐理由
    if ai_service.available() and len(candidates) >= 3:
        stations_json = json.dumps(candidates, ensure_ascii=False)

        # 构建音频特征描述
        audio_desc = _build_audio_pref_description(prefs)
        prompt = f"""你是电台推荐助手。

用户音频偏好: {audio_desc}

候选电台（JSON）：
{stations_json}

请从以上候选中推荐最多 {limit} 个用户可能喜欢的电台。
推荐标准：音频特征相似度 > 标签相似度 > 收听热度。
特别注意音频特征的匹配（audio_type、audio_energy、audio_pitch）。
只返回 JSON 数组，不要其他文字。每个元素：
- station_id: 电台的 id
- name: 电台名称
- reason: 推荐理由（中文，15字以内），必须提到音频特征匹配"""

        result, _ = ai_service.chat(
            [
                {"role": "system", "content": "你是一个精准的音频特征推荐引擎。只返回 JSON。"},
                {"role": "user", "content": prompt},
            ],
            temperature=0.3,
            max_tokens=600,
        )

        try:
            matched = json.loads(result or "[]")
        except (json.JSONDecodeError, TypeError):
            matched = []

        matched_ids = {m.get("station_id") for m in matched if m.get("station_id")}
        reasons = {m.get("station_id"): m.get("reason", "") for m in matched}

        data = []
        for c in candidates:
            sid = str(c.get("id", ""))
            if sid in matched_ids:
                c["ai_reason"] = reasons.get(sid, "")
                data.append(c)

        # 不足用候选补齐
        if len(data) < limit:
            for c in candidates:
                if c not in data and len(data) < limit:
                    data.append(c)

        return {
            "count": len(data),
            "data": data[:limit],
            "source": "ai",
            "audio_prefs": prefs,
        }

    # AI 不可用时的降级
    return {
        "count": min(len(candidates), limit),
        "data": candidates[:limit],
        "source": "sql_audio",
        "audio_prefs": prefs,
    }


def _build_audio_pref_description(prefs: dict) -> str:
    """构建用户音频偏好的自然语言描述"""
    if not prefs:
        return "无"

    parts = []
    at = prefs.get("preferred_audio_type", "")
    if at:
        type_zh = {"speech": "语音/谈话", "music": "音乐", "mixed": "混合", "silence": "静音"}
        parts.append(f"偏好内容类型: {type_zh.get(at, at)}")

    en = prefs.get("preferred_energy")
    if en is not None:
        parts.append(f"能量水平: {en:.2f}")

    pt = prefs.get("preferred_pitch")
    if pt is not None:
        pitch_label = "低" if pt < 1200 else ("高" if pt > 3500 else "中")
        parts.append(f"音调: {pitch_label} ({pt:.0f}Hz)")

    sr = prefs.get("preferred_speech_ratio")
    if sr is not None:
        parts.append(f"人声占比: {sr:.0%}")

    ch = prefs.get("preferred_character", "")
    if ch:
        char_zh = {"calm": "舒缓", "energetic": "激昂", "neutral": "平稳"}
        parts.append(f"风格: {char_zh.get(ch, ch)}")

    return "，".join(parts)


def get_fallback_recommendations(request: Request, limit: int, lang: str = None):
    """回退到现有的 AI 推荐（含音频特征增强）"""
    uid = None
    try:
        uid = get_user_id(request)
    except HTTPException:
        pass

    conn = get_conn()
    user_tags = []
    user_likes = ""

    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if uid:
                cur.execute(
                    """SELECT DISTINCT trim(UNNEST(string_to_array(s.tags, ','))) as tag
                       FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                       WHERE uf.user_id = %s AND s.tags != ''
                       LIMIT 10""",
                    (uid,),
                )
                user_tags = [r["tag"] for r in cur.fetchall() if r["tag"]]

                cur.execute(
                    """SELECT s.name FROM stations s
                       JOIN user_history uh ON s.id = uh.station_id
                       WHERE uh.user_id = %s ORDER BY uh.played_at DESC LIMIT 3""",
                    (uid,),
                )
                user_likes = ", ".join([r["name"] for r in cur.fetchall()])

            # 候选电台：带音频特征，且延迟正常的
            if user_tags and uid:
                like_clauses = " OR ".join(["s.tags ILIKE %s" for _ in user_tags[:5]])
                params = [f"%{t}%" for t in user_tags[:5]] + [uid, limit * 6]
                cur.execute(
                    f"""SELECT DISTINCT s.id, s.station_uuid, s.name, s.country, s.language,
                              s.tags, s.codec, s.bitrate, s.clickcount, s.delay_ms,
                              s.audio_type, s.audio_energy, s.audio_pitch,
                              s.audio_speech_ratio, s.audio_tempo
                       FROM stations s
                       WHERE ({like_clauses})
                         AND s.id NOT IN (SELECT station_id FROM user_favorites WHERE user_id=%s)
                         AND s.delay_ms > 0
                       ORDER BY s.clickcount DESC, s.delay_ms ASC
                       LIMIT %s""",
                    params,
                )
            else:
                cur.execute(
                    """SELECT id, station_uuid, name, country, language,
                              tags, codec, bitrate, clickcount, delay_ms,
                              audio_type, audio_energy, audio_pitch,
                              audio_speech_ratio, audio_tempo
                       FROM stations WHERE delay_ms > 0
                       ORDER BY clickcount DESC, delay_ms ASC
                       LIMIT %s""",
                    (limit * 6,),
                )
            candidates = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    if not ai_service.available() or len(candidates) < 3:
        return {
            "count": min(len(candidates), limit),
            "data": candidates[:limit],
            "source": "sql",
            "tags": user_tags,
        }

    stations_json = json.dumps(candidates, ensure_ascii=False)

    # 增强 Prompt：加入音频特征
    audio_feature_fields = []
    for c in candidates[:5]:
        fields = {
            "id": c.get("id"),
            "name": c.get("name"),
            "tags": c.get("tags", ""),
            "audio_type": c.get("audio_type", "?"),
            "audio_energy": c.get("audio_energy", "?"),
            "audio_pitch": c.get("audio_pitch", "?"),
        }
        audio_feature_fields.append(fields)

    tags_str = ", ".join(user_tags[:10]) if user_tags else "无"
    prompt = f"""你是一个电台推荐助手。

用户常听的电台标签: {tags_str}
用户最近在听的电台: {user_likes or "未知"}

候选电台包含音频特征（前5个示例）：
{json.dumps(audio_feature_fields, indent=2, ensure_ascii=False)}

请从中推荐最多 {limit} 个用户可能喜欢的电台。
推荐标准：标签相似度 > 音频特征相似度 > 收听热度。
推荐时尽量多样化音频类型（如果用户听多种类型的话）。

只返回 JSON 数组，不要其他文字。每个元素：
- station_id: 电台的 id
- name: 电台名称
- reason: 推荐理由（中文，15字以内）"""

    result, _ = ai_service.chat(
        [
            {"role": "system", "content": "你是一个精准的电台推荐引擎。只返回 JSON。"},
            {"role": "user", "content": prompt},
        ],
        temperature=0.3,
        max_tokens=600,
    )

    try:
        matched = json.loads(result or "[]")
    except (json.JSONDecodeError, TypeError):
        matched = []

    matched_ids = {m.get("station_id") for m in matched if m.get("station_id")}
    reasons = {m.get("station_id"): m.get("reason", "") for m in matched}

    data = []
    for c in candidates:
        sid = str(c.get("id", ""))
        if sid in matched_ids:
            c["ai_reason"] = reasons.get(sid, "")
            data.append(c)

    if len(data) < limit:
        for c in candidates:
            if c not in data and len(data) < limit:
                data.append(c)

    return {
        "count": len(data),
        "data": data[:limit],
        "source": "ai",
        "tags": user_tags,
    }


# ============================================================
# 启动入口
# ============================================================

if __name__ == "__main__":
    # 启动前自动初始化分享配置表
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS user_share_configs (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    share_token TEXT UNIQUE,
                    is_public BOOLEAN DEFAULT FALSE,
                    expires_at TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT NOW()
                )
            """)
        conn.commit()
        logger.info("✅ Database table 'user_share_configs' initialized.")
    except Exception as e:
        logger.error(f"❌ Database initialization failed: {e}")
    finally:
        conn.close()

    import uvicorn
    uvicorn.run("api_server:app", host="0.0.0.0", port=8100, reload=False)
