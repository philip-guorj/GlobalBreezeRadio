#!/usr/bin/env python3
"""
epg_update.py — EPG 定时更新脚本

在 crontab 中定期执行，从 AzuraCast 和蜻蜓FM 获取节目表，
更新 station_schedules 表。

用法:
  python3 epg_update.py                          # 全量更新
  python3 epg_update.py --type azuracast          # 仅 AzuraCast
  python3 epg_update.py --type qingting           # 仅蜻蜓FM
  python3 epg_update.py --dry-run                 # 预览不写入
"""
import argparse
import asyncio
import json
import logging
import os
import sys
import time
from datetime import datetime, timezone

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("epg_update")

sys.path.insert(0, os.path.dirname(__file__))
from epg_fetcher import (
    fetch_azuracast_schedules, _upsert_schedule, _load_azuracast_cache,
    search_qtfm_channel, fetch_qtfm_schedule, _qtfm_weekly_to_programs,
    _QT_STATION_MAP
)

CACHE_FILE = "/home/ubuntu/azuracast_hosts_cache.json"
QT_MAP_FILE = "/home/ubuntu/qtfm_station_map.json"  # 持久化的蜻蜓 FM ID 映射


# ============================================================
# AzuraCast 更新
# ============================================================

async def update_azuracast_epg(dry_run: bool = False):
    """遍历所有已确认的 AzuraCast 实例，获取节目表"""
    cache = _load_azuracast_cache()
    if not cache:
        logger.warning("无 AzuraCast 缓存文件，跳过")
        return 0

    logger.info(f"AzuraCast 缓存中有 {len(cache)} 个实例")
    total_updated = 0
    host_list = list(cache.items())

    for i, (host_port, info) in enumerate(host_list, 1):
        web_url = info.get("web_url", f"https://{host_port}")
        logger.info(f"[{i}/{len(host_list)}] 处理 {host_port} ({web_url})")

        schedules = await fetch_azuracast_schedules(host_port, web_url)
        if not schedules:
            logger.info(f"  {host_port}: 无节目表")
            continue

        # 在数据库中查找匹配的电台
        matched = _match_azuracast_stations(host_port, schedules)
        for station_uuid, sched in matched.items():
            programs = sched["programs"]
            tz = sched.get("timezone", "UTC")
            if dry_run:
                logger.info(f"  [DRY] {sched['station_name']}: {len(programs)} 个节目")
                total_updated += 1
            else:
                ok = _upsert_schedule(station_uuid, programs, tz,
                                      "azuracast_api", f"{web_url}/api/station/{sched['az_id']}/schedule")
                if ok:
                    total_updated += 1
                    logger.info(f"  [OK] {sched['station_name']}: {len(programs)} 个节目")
                else:
                    logger.warning(f"  [X] {sched['station_name']}: 写入失败")

    logger.info(f"AzuraCast 更新完成: {total_updated} 个电台")
    return total_updated


def _match_azuracast_stations(host_port: str, schedules: list) -> dict:
    """
    将 AzuraCast 返回的节目表与数据库电台匹配
    返回 {station_uuid: {station_name, programs, az_id, timezone}}
    """
    from db_config import get_conn
    import psycopg2.extras

    matched = {}
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            for sched in schedules:
                az_name = sched["station_name"]
                if not az_name:
                    continue

                # 尝试精确匹配
                cur.execute("""
                    SELECT station_uuid, name FROM stations
                    WHERE lastcheckok=true AND LOWER(name) = LOWER(%s)
                    LIMIT 1
                """, (az_name,))
                row = cur.fetchone()

                # 尝试模糊匹配
                if not row:
                    cur.execute("""
                        SELECT station_uuid, name FROM stations
                        WHERE lastcheckok=true
                          AND url_resolved LIKE %s
                        LIMIT 1
                    """, (f"%{host_port}%",))
                    row = cur.fetchone()

                # 尝试短码匹配
                if not row and sched.get("shortcode"):
                    cur.execute("""
                        SELECT station_uuid, name FROM stations
                        WHERE lastcheckok=true
                          AND url_resolved ILIKE %s
                        LIMIT 1
                    """, (f"%{sched['shortcode']}%",))
                    row = cur.fetchone()

                if row:
                    matched[row["station_uuid"]] = {
                        **sched,
                        "db_name": row["name"],
                    }
                else:
                    logger.debug(f"  ? 无法匹配 AzuraCast 电台: {az_name}")
    finally:
        conn.close()

    logger.info(f"  匹配到 {len(matched)}/{len(schedules)} 个电台")
    return matched


# ============================================================
# 蜻蜓FM 更新
# ============================================================

def _load_qtfm_map() -> dict:
    """加载蜻蜓 FM 频道 ID 映射"""
    try:
        with open(QT_MAP_FILE) as f:
            return json.load(f)
    except:
        return {}


def _save_qtfm_map(mapping: dict):
    """保存蜻蜓 FM 频道 ID 映射"""
    with open(QT_MAP_FILE, "w") as f:
        json.dump(mapping, f, ensure_ascii=False, indent=2)


async def update_qingting_epg(dry_run: bool = False):
    """
    为数据库中的中文电台匹配蜻蜓FM频道并获取节目表
    """
    from db_config import get_conn
    import psycopg2.extras

    # 加载已有的 ID 映射
    qt_map = _load_qtfm_map()
    for k, v in qt_map.items():
        _QT_STATION_MAP[k] = v

    # 查找可能有蜻蜓FM数据的中国电台
    conn = get_conn()
    candidates = []
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            # 条件：中国电台 / 中文名称 / 有 homepage 或名字含中文
            cur.execute("""
                SELECT station_uuid, name, url_resolved, homepage, language, country
                FROM stations
                WHERE lastcheckok=true
                  AND (country = 'CN' OR name ~ '[\u4e00-\u9fff]')
                  AND station_uuid NOT IN (
                      SELECT station_uuid::uuid FROM station_schedules WHERE source = 'qingting_api'
                  )
                ORDER BY clickcount DESC
                LIMIT 500
            """)
            candidates = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    logger.info(f"待匹配的候选中文电台: {len(candidates)} 个")

    total_updated = 0
    for s in candidates:
        name = s["name"]
        homepage = s.get("homepage", "") or ""
        uuid = s["station_uuid"]

        # 查找蜻蜓FM ID
        qid = _find_qtfm_id_cached(name, homepage)

        if not qid:
            continue

        logger.info(f"  获取 {name} (channel {qid})")

        qt_data = await fetch_qtfm_schedule(qid)
        if not qt_data or not qt_data.get("weekly_schedule"):
            logger.debug(f"    {name}: 无节目表")
            continue

        programs = _qtfm_weekly_to_programs(qt_data["weekly_schedule"])
        if not programs:
            continue

        nowplaying = qt_data.get("nowplaying")
        if nowplaying and nowplaying.get("name"):
            # 加入当前节目作为第一条
            pass

        if dry_run:
            logger.info(f"  [DRY] {name}: {len(programs)} 个节目/周")
            total_updated += 1
        else:
            ok = _upsert_schedule(uuid, programs, "Asia/Shanghai",
                                  "qingting_api", f"https://webapi.qtfm.cn/api/pc/radio/{qid}")
            if ok:
                total_updated += 1
                logger.info(f"  [OK] {name}: {len(programs)} 个节目/周")
            else:
                logger.warning(f"  [X] {name}: 写入失败")

    # 保存更新后的映射
    for k, v in _QT_STATION_MAP.items():
        qt_map[k] = v
    _save_qtfm_map(qt_map)

    logger.info(f"蜻蜓FM 更新完成: {total_updated} 个电台")
    return total_updated


def _find_qtfm_id_cached(name: str, homepage: str) -> int | None:
    """缓存版查找蜻蜓FM频道 ID"""
    # 从 homepage 检查
    if homepage and "qtfm.cn" in homepage:
        import re
        m = re.search(r'/radio/(\d+)', homepage)
        if m:
            return int(m.group(1))

    # 从已缓存映射查找
    name_lower = name.lower().strip()
    if name_lower in _QT_STATION_MAP:
        return _QT_STATION_MAP[name_lower]

    return None


# ============================================================
# EPG 清理
# ============================================================

def cleanup_stale_epg(max_age_days: int = 30):
    """清理过期的 EPG 数据"""
    from db_config import get_conn
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                DELETE FROM station_schedules
                WHERE updated_at < NOW() - INTERVAL '%s days'
            """, (max_age_days,))
            deleted = cur.rowcount
        conn.commit()
        logger.info(f"清理了 {deleted} 条过期 EPG")
    except Exception as e:
        logger.error(f"清理失败: {e}")
        conn.rollback()
    finally:
        conn.close()


# ============================================================
# 主入口
# ============================================================

async def main():
    parser = argparse.ArgumentParser(description="EPG 定时更新")
    parser.add_argument("--type", choices=["all", "azuracast", "qingting"], default="all")
    parser.add_argument("--dry-run", action="store_true", help="仅预览不写入")
    args = parser.parse_args()

    t0 = time.time()
    logger.info(f"EPG 更新开始 [type={args.type}]")

    total = 0
    if args.type in ("all", "azuracast"):
        total += await update_azuracast_epg(args.dry_run)

    if args.type in ("all", "qingting"):
        total += await update_qingting_epg(args.dry_run)

    elapsed = time.time() - t0
    logger.info(f"EPG 更新完成: 共 {total} 个电台, 耗时 {elapsed:.0f}s")

    # 清理过期数据（每 7 天一次）
    if not args.dry_run and total > 0:
        cleanup_stale_epg(30)


if __name__ == "__main__":
    asyncio.run(main())
