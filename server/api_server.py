#!/usr/bin/env python3
"""
BR API 服务 — 寰宇听风电台数据接口
FastAPI + PostgreSQL，部署在腾讯云服务器

启动: uvicorn api_server:app --host 0.0.0.0 --port 8100
"""

import logging
from collections import Counter
from datetime import datetime
from typing import Optional

import psycopg2
import psycopg2.extras
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("api_server")

app = FastAPI(
    title="寰宇听风 BR API",
    description="全球电台数据查询接口",
    version="0.1.0",
)

# CORS — 允许所有来源（后续收紧）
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
    return {"service": "寰宇听风 BR API", "version": "0.1.0", "status": "running"}


@app.get("/health")
def health():
    try:
        conn = get_conn()
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM stations")
            total = cur.fetchone()[0]
        conn.close()
        return {"status": "ok", "db_connected": True, "station_count": total}
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"status": "error", "db_connected": False, "detail": str(e)},
        )


# ============================================================
# API v1 — 播放上报（实时延迟检测）
# ============================================================

class CheckIn(BaseModel):
    station_id: int
    delay_ms: int = 0
    success: bool = True

@app.post("/api/v1/checkin")
def checkin(data: CheckIn):
    """用户播放成功后上报延迟，实时更新连通状态"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE stations SET lastcheckok = %s, delay_ms = %s, lastchecktime = NOW(), updated_at = NOW() WHERE id = %s",
                (data.success, data.delay_ms, data.station_id),
            )
            if cur.rowcount == 0:
                return {"status": "not_found", "id": data.station_id}
        conn.commit()
        return {"status": "ok", "id": data.station_id, "delay_ms": data.delay_ms}
    finally:
        conn.close()

# ============================================================
# API v2 — 用户系统（收藏同步 + 播放历史 + 推荐）
# ============================================================

def get_user_id(request):
    """从 Header 中提取 token 并验证用户"""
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
    station_id: int
    action: str = "add"


class HistoryRecord(BaseModel):
    station_id: int
    duration: int = 0
    source: str = "click"


@app.get("/api/v2/me/favorites")
def get_my_favorites(request: Request):
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT s.* FROM stations s
                   JOIN user_favorites uf ON s.id = uf.station_id
                   WHERE uf.user_id = %s AND s.is_active = true
                   ORDER BY uf.added_at DESC""",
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


@app.post("/api/v2/me/history")
def record_history(req: HistoryRecord, request: Request):
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO user_history (user_id, station_id, duration, source) VALUES (%s,%s,%s,%s)",
                (uid, req.station_id, req.duration, req.source),
            )
        conn.commit()
        return {"status": "ok"}
    finally:
        conn.close()


@app.get("/api/v2/recommendations")
def get_recommendations(request: Request, limit: int = 10):
    uid = get_user_id(request)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT DISTINCT trim(unnest(string_to_array(s.tags, ','))) as tag
                   FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                   WHERE uf.user_id = %s AND s.tags != ''
                   UNION
                   SELECT DISTINCT trim(unnest(string_to_array(s.tags, ',')))
                   FROM stations s JOIN user_history uh ON s.id = uh.station_id
                   WHERE uh.user_id = %s AND s.tags != ''
                   LIMIT 20""",
                (uid, uid),
            )
            tags = [r["tag"] for r in cur.fetchall() if r["tag"]]

            if not tags:
                cur.execute(
                    "SELECT * FROM stations WHERE is_active = true AND delay_ms > 0 ORDER BY clickcount DESC, delay_ms ASC LIMIT %s",
                    (limit,),
                )
            else:
                like_clauses = " OR ".join(["s.tags ILIKE %s" for _ in tags[:5]])
                params = [f"%{t}%" for t in tags[:5]] + [uid, limit]
                cur.execute(
                    f"""SELECT DISTINCT s.* FROM stations s
                        WHERE ({like_clauses})
                        AND s.id NOT IN (SELECT station_id FROM user_favorites WHERE user_id=%s)
                        AND s.is_active = true
                        AND delay_ms > 0
                        ORDER BY clickcount DESC, delay_ms ASC LIMIT %s""",
                    params,
                )
            rows = cur.fetchall()
        return {"count": len(rows), "tags": tags, "data": [dict(r) for r in rows]}
    finally:
        conn.close()

# ============================================================
# API v1 — 电台列表
# ============================================================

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
    """电台列表接口，支持多维度筛选 + 分页 + 排序"""

    # 白名单校验排序字段
    allowed_sort = {"clickcount", "bitrate", "votes", "name", "created_at"}
    if sort not in allowed_sort:
        raise HTTPException(400, f"不支持的排序字段: {sort}")
    if order not in ("asc", "desc"):
        raise HTTPException(400, "order 只能是 asc 或 desc")

    conditions = ["is_active = true"]
    params = []

    if country:
        conditions.append("countrycode = %s")
        params.append(country.upper())

    if language:
        lang = language.lower()
        # Exact match: entire field, or element in comma-separated list
        conditions.append(
            "(language ILIKE %s OR language ILIKE %s OR language ILIKE %s OR language ILIKE %s)"
        )
        params.extend([lang, f"{lang},%", f"%,{lang}", f"%,{lang},%"])

    if tag:
        conditions.append("tags ILIKE %s")
        params.append(f"%{tag}%")

    if keyword:
        # 全字段模糊搜索：名称、国家、语言、标签、编码
        conditions.append(
            "(name ILIKE %s OR country ILIKE %s OR language ILIKE %s "
            "OR tags ILIKE %s OR codec ILIKE %s OR homepage ILIKE %s)"
        )
        k = f"%{keyword}%"
        params.extend([k, k, k, k, k, k])

    if codec:
        conditions.append("codec = %s")
        params.append(codec.upper())

    where_clause = ""
    if conditions:
        where_clause = "WHERE " + " AND ".join(conditions)

    sort_direction = "DESC" if order == "desc" else "ASC"
    
    # 默认按热度降序 + 延迟升序（复合排序）
    order_clause = f"{sort} {sort_direction}"
    if sort == "clickcount":
        order_clause = "clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC"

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
    country: Optional[str] = Query(None, description="国家代码"),
    limit: int = Query(20, ge=1, le=100),
):
    """热门电台排行"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if country:
                cur.execute(
                    "SELECT * FROM stations WHERE countrycode = %s AND is_active = true ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC LIMIT %s",
                    (country.upper(), limit),
                )
            else:
                cur.execute(
                    "SELECT * FROM stations WHERE is_active = true ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC LIMIT %s",
                    (limit,),
                )
            rows = cur.fetchall()
        return {"count": len(rows), "data": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.get("/api/v1/stations/top100")
def top100():
    """每日0点由 cron 更新，返回点击率前100电台（静态文件），含延迟统计"""
    from pathlib import Path
    import json
    fp = Path(__file__).parent / "static" / "top100.json"
    if fp.exists():
        return json.loads(fp.read_text(encoding="utf-8"))
    # 降级：直接查数据库
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM stations WHERE is_active = true ORDER BY clickcount DESC, "
                "CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC "
                "LIMIT 100"
            )
            rows = cur.fetchall()
        # 计算延迟统计
        delays = sorted([r['delay_ms'] for r in rows if r.get('delay_ms') and r['delay_ms'] > 0])
        dc = len(delays)
        delay_stats = {"p33": 300, "p66": 800, "mean": 0, "mode": 0, "count": 0}
        if dc > 0:
            delay_stats["mean"] = round(sum(delays) / dc)
            delay_stats["mode"] = Counter(delays).most_common(1)[0][0]
            delay_stats["p33"] = delays[int(dc * 0.33)]
            delay_stats["p66"] = delays[int(dc * 0.66)]
            delay_stats["count"] = dc
        return {"count": len(rows), "data": [dict(r) for r in rows], "delay_stats": delay_stats}
    finally:
        conn.close()


@app.get("/api/v1/stations/{station_id}")
def get_station(station_id: int):
    """电台详情"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM stations WHERE id = %s", (station_id,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "电台不存在")
            return dict(row)
    finally:
        conn.close()


# ============================================================
# 统计接口
# ============================================================

@app.get("/api/v1/stats")
def stats():
    """数据库统计概览"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT count(*) as total_stations FROM stations")
            total = cur.fetchone()["total_stations"]

            cur.execute("SELECT count(DISTINCT countrycode) as total_countries FROM stations")
            countries = cur.fetchone()["total_countries"]

            cur.execute("SELECT count(DISTINCT language) as total_languages FROM stations")
            languages = cur.fetchone()["total_languages"]

            cur.execute("SELECT count(*) as online FROM stations WHERE lastcheckok = true AND is_active = true")
            online = cur.fetchone()["online"]

            cur.execute("""
                SELECT countrycode, country, count(*) as cnt
                FROM stations WHERE is_active = true
                GROUP BY countrycode, country
                ORDER BY cnt DESC LIMIT 10
            """)
            top_countries = [dict(r) for r in cur.fetchall()]

        return {
            "total_stations": total,
            "total_countries": countries,
            "total_languages": languages,
            "online_stations": online,
            "top_countries": top_countries,
        }
    finally:
        conn.close()


# ============================================================
# 启动入口
# ============================================================

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api_server:app", host="0.0.0.0", port=8100, reload=False)
