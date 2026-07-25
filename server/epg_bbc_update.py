"""
BBC EPG 更新脚本 — 集成到 epg_update.py
"""
import asyncio
import json
import logging
import os
import sys

logger = logging.getLogger("epg_bbc_update")

sys.path.insert(0, os.path.dirname(__file__))
from epg_bbc import fetch_all_bbc_schedules, BBC_STATION_MAP
from db_config import get_conn


def _find_station_uuid(station_name: str) -> str:
    """在 stations 表中查找 BBC 电台的 UUID"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 精确匹配
            cur.execute("SELECT station_uuid FROM stations WHERE LOWER(name) = %s LIMIT 1",
                        (station_name.lower(),))
            row = cur.fetchone()
            if row:
                return row[0]
            # 模糊匹配：要求 BBC 电台名必须以 "BBC" 开头
            keywords = station_name.lower().replace("bbc ", "").strip()
            cur.execute("SELECT station_uuid FROM stations WHERE LOWER(name) LIKE 'bbc%%' AND LOWER(name) LIKE %s LIMIT 1",
                        (f"%{keywords}%",))
            row = cur.fetchone()
            if row:
                return row[0]
            logger.warning(f"[bbc] 未找到电台: {station_name}")
            return None
    finally:
        conn.close()


def _upsert_schedule(station_uuid: str, programs: list, tz: str, source: str):
    """写入 station_schedules"""
    conn = get_conn()
    try:
        import psycopg2.extras
        with conn.cursor() as cur:
            cur.execute("""
                INSERT INTO station_schedules (station_uuid, programs, timezone, source, created_at, updated_at)
                VALUES (%s, %s::jsonb, %s, %s, NOW(), NOW())
                ON CONFLICT (station_uuid)
                DO UPDATE SET programs = %s::jsonb, timezone = %s, source = %s, updated_at = NOW()
            """, (
                station_uuid,
                json.dumps(programs, ensure_ascii=False),
                tz, source,
                json.dumps(programs, ensure_ascii=False),
                tz, source,
            ))
            conn.commit()
            logger.info(f"[bbc] ✅ 已写入 {len(programs)} 个节目 → {station_uuid}")
    except Exception as e:
        logger.error(f"[bbc] 写入失败 {station_uuid}: {e}")
    finally:
        conn.close()


def _copy_to_variants(base_uuid: str, base_name: str, programs: list, tz: str, source: str):
    """找同源电台变体（同 base name，不同码率后缀）并复制 EPG"""
    # 从 base_name 生成前缀匹配模式
    # "BBC Radio 1" → 匹配 "BBC Radio 1 (128k)", "BBC Radio 1 (320kbps)"
    # 但不匹配 "BBC Radio 1 Anthems", "BBC Radio 1Xtra"
    import re
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 找名称以 base_name 开头且后面紧接 ' (' 的电台
            cur.execute("""SELECT station_uuid, name FROM stations 
                WHERE station_uuid::text != %s 
                AND LOWER(name) LIKE LOWER(%s)
                AND LOWER(name) LIKE 'bbc%%'
                LIMIT 10""",
                (base_uuid, f"{base_name} (%%"))
            rows = cur.fetchall()
            for uuid, name in rows:
                _upsert_schedule_fast(conn, uuid, programs, tz, source)
                logger.info(f"[bbc] 📋 复制 EPG 到变体: {name}")
    finally:
        conn.close()


def _upsert_schedule_fast(conn, station_uuid: str, programs: list, tz: str, source: str):
    """upsert schedule using existing connection"""
    import json
    with conn.cursor() as cur:
        cur.execute("""INSERT INTO station_schedules (station_uuid, programs, timezone, source, created_at, updated_at)
            VALUES (%s, %s::jsonb, %s, %s, NOW(), NOW())
            ON CONFLICT (station_uuid)
            DO UPDATE SET programs = %s::jsonb, timezone = %s, source = %s, updated_at = NOW()""",
            (station_uuid,
             json.dumps(programs, ensure_ascii=False),
             tz, source,
             json.dumps(programs, ensure_ascii=False),
             tz, source))
        conn.commit()

async def update_bbc_epg():
    """抓取所有 BBC 电台节目表并写入 DB"""
    schedules = await fetch_all_bbc_schedules()
    count = 0
    for sched in schedules:
        station_name = sched["station_name"]
        station_uuid = _find_station_uuid(station_name)
        if not station_uuid:
            continue
        # 把 start/end 转成 DB 通用格式
        programs = []
        for p in sched["programs"]:
            programs.append({
                "title": p["title"],
                "start": p["start"],
                "end": p["end"],
                "description": p.get("description", ""),
                "type": "bbc",
            })
        _upsert_schedule(station_uuid, programs, "Europe/London", "bbc_api")
        count += 1
        await asyncio.sleep(0.1)
    
        # 复制 EPG 到同源变体（不同后缀）
        _copy_to_variants(station_uuid, station_name, programs, sched.get("timezone", "UTC"), "bbc_api")
    logger.info(f"[bbc] ✅ BBC EPG 更新完成: {count} 个台")
    return count


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(update_bbc_epg())
