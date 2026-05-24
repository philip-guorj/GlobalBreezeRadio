#!/usr/bin/env python3
"""
BR API 服务 -- 寰宇听风电台数据接口
FastAPI + PostgreSQL + AI 语义搜索/推荐，部署在腾讯云服务器

启动: uvicorn api_server:app --host 0.0.0.0 --port 8100
"""

import json
import logging
from datetime import datetime
from typing import Optional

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
def ai_describe(station_uuid: str = Query(..., description="电台 UUID")):
    """AI 生成电台中文简介"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM stations WHERE station_uuid = %s", (station_uuid,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(404, "电台不存在")
            station = dict(row)

        if not ai_service.available():
            return {
                "station_uuid": station_uuid,
                "name": station["name"],
                "description": f"{station['name']}，来自{station.get('country','未知')}的{station.get('language','')}电台，标签: {station.get('tags','')}",
                "source": "fallback",
            }

        info = f"名称: {station['name']}\n国家: {station.get('country','')}\n语言: {station.get('language','')}\n标签: {station.get('tags','')}\n编码: {station.get('codec','')} {station.get('bitrate','')}kbps"
        desc = ai_service.describe(info)

        return {
            "station_uuid": station_uuid,
            "name": station["name"],
            "description": desc or "AI 生成失败",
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
# 启动入口
# ============================================================

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api_server:app", host="0.0.0.0", port=8100, reload=False)
