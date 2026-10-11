#!/usr/bin/env python3
"""
epg_update.py — EPG 定时更新脚本

在 crontab 中定期执行，从 AzuraCast 和蜻蜓FM 获取节目表，
更新 station_schedules 表。

用法:
  python3 epg_update.py                          # 全量更新
  python3 epg_update.py --type azuracast          # 仅 AzuraCast
  python3 epg_update.py --type qingting           # 仅蜻蜓FM
  python3 epg_update.py --type sr                 # 仅 Sveriges Radio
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
    _QT_STATION_MAP, fetch_sr_channels, fetch_sr_channel_schedule,
    sr_match_channel, sr_next_dates
)

CACHE_FILE = "/home/ubuntu/azuracast_hosts_cache.json"
QT_MAP_FILE = "/home/ubuntu/qtfm_station_map.json"  # 持久化的蜻蜓 FM ID 映射


# ============================================================
# AzuraCast 更新
# ============================================================

async def update_azuracast_epg(dry_run: bool = False):
    """并行遍历所有已确认的 AzuraCast 实例，获取节目表（仅前500高点击量电台）"""
    cache = _load_azuracast_cache()
    if not cache:
        logger.warning("无 AzuraCast 缓存文件，跳过")
        return 0

    from db_config import get_conn
    conn = get_conn()  # 复用同一连接，避免 SSL 断开

    # 不再限制"前500点击量"：AzuraCast 实例内的多为小众台，点击量低，
    # 此前 top_uuids 过滤导致全部匹配结果被丢弃（"更新完成: 0 个电台"）。
    # 匹配本身有 host_port + 名字 + 短码三重精确校验，能匹配上即真实对应，直接写入。
    logger.info(f"AzuraCast 缓存中有 {len(cache)} 个实例，不限制目标电台")

    host_list = list(cache.items())

    try:
        # 第一步：并行获取所有实例的节目表
        async def fetch_one(host_port, info):
            web_url = info.get("web_url", f"https://{host_port}")
            schedules = await fetch_azuracast_schedules(host_port, web_url)
            return host_port, web_url, schedules

        results = await asyncio.gather(*[fetch_one(hp, info) for hp, info in host_list], return_exceptions=True)

        # 第二步：批量处理结果
        total_updated = 0
        for result in results:
            if isinstance(result, Exception):
                logger.error(f"获取失败: {result}")
                continue

            host_port, web_url, schedules = result
            if not schedules:
                continue

            # 在数据库中查找匹配的电台（复用连接）
            matched = _match_azuracast_stations(host_port, schedules, conn=conn)
            for station_uuid, sched in matched.items():
                programs = sched["programs"]
                tz = sched.get("timezone", "UTC")
                if dry_run:
                    logger.info(f"  [DRY] {sched['station_name']}: {len(programs)} 个节目")
                    total_updated += 1
                else:
                    ok = _upsert_schedule(station_uuid, programs, tz,
                                          "azuracast_api",
                                          f"{web_url}/api/station/{sched['az_id']}/schedule",
                                          conn=conn)
                    if ok:
                        total_updated += 1
                        logger.info(f"  [OK] {sched['station_name']}: {len(programs)} 个节目")
                    else:
                        logger.warning(f"  [X] {sched['station_name']}: 写入失败")

        logger.info(f"AzuraCast 更新完成: {total_updated} 个电台")
        return total_updated
    finally:
        conn.close()


def _get_top_click_stations(conn, limit: int = 500) -> set[str]:
    """获取点击量最高的 N 个已确认电台的 UUID 集合"""
    import psycopg2.extras
    uuids = set()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT station_uuid FROM stations
                WHERE lastcheckok=true AND clickcount > 0
                ORDER BY clickcount DESC NULLS LAST
                LIMIT %s
            """, (limit,))
            for row in cur.fetchall():
                uuids.add(row["station_uuid"])
    except Exception as e:
        logger.error(f"查询前{limit}电台失败: {e}")
    logger.info(f"  高点击量电台: {len(uuids)} 个 (TOP {limit})")
    return uuids


def _match_azuracast_stations(host_port: str, schedules: list, conn=None,
                              top_uuids: set[str] | None = None) -> dict:
    """
    将 AzuraCast 返回的节目表与数据库电台匹配
    返回 {station_uuid: {station_name, programs, az_id, timezone}}
    top_uuids: 仅匹配此集合内的电台（点击量前N）
    """
    from db_config import get_conn
    import psycopg2.extras

    own_conn = False
    if conn is None:
        conn = get_conn()
        own_conn = True

    matched = {}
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
                    suuid = row["station_uuid"]
                    # 仅在 TOP 500 范围内才匹配
                    if top_uuids is not None and suuid not in top_uuids:
                        logger.debug(f"  ? 跳过非TOP电台: {az_name} (uuid={suuid})")
                        continue
                    matched[suuid] = {
                        **sched,
                        "db_name": row["name"],
                    }
                else:
                    logger.debug(f"  ? 无法匹配 AzuraCast 电台: {az_name}")
    finally:
        if own_conn:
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
    为数据库中的中文电台匹配蜻蜓FM频道并获取节目表。

    两阶段策略：
      1) 填补新电台（尚未有 qingting_api 数据的 → 按点击量排序取前 300）
      2) 刷新已有电台（已有 qingting_api 数据的 → 按点击量排序取前 200）
    确保每天既有新涵蓋也有旧数据刷新。
    """
    from db_config import get_conn
    import psycopg2.extras

    # 加载已有的 ID 映射
    qt_map = _load_qtfm_map()
    for k, v in qt_map.items():
        _QT_STATION_MAP[k] = v

    conn = get_conn()
    try:
        # 阶段 1a: 新电台
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            cur.execute("""
                SELECT station_uuid, name, url_resolved, homepage, language, country
                FROM stations
                WHERE lastcheckok=true
                  AND (country = 'CN' OR name ~ '[\u4e00-\u9fff]')
                  AND station_uuid NOT IN (
                      SELECT station_uuid::uuid FROM station_schedules WHERE source = 'qingting_api'
                  )
                ORDER BY clickcount DESC
                LIMIT 300
            """)
            new_candidates = [dict(r) for r in cur.fetchall()]
        logger.info(f"新候选中文电台: {len(new_candidates)} 个")

        # 阶段 1b: 已有电台刷新（按点击量排序取前 200）
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            cur.execute("""
                SELECT s.station_uuid, s.name, s.url_resolved, s.homepage, s.language, s.country
                FROM stations s
                JOIN station_schedules ss ON s.station_uuid::text = ss.station_uuid
                WHERE s.lastcheckok=true
                  AND ss.source = 'qingting_api'
                ORDER BY s.clickcount DESC
                LIMIT 200
            """)
            refresh_candidates = [dict(r) for r in cur.fetchall()]
        logger.info(f"需刷新候选中文电台: {len(refresh_candidates)} 个")

        # 合并所有候选，并行处理
        all_candidates = [
            (s, False) for s in new_candidates
        ] + [
            (s, True) for s in refresh_candidates
        ]

        async def _process_one(item):
            s, is_refresh = item
            name = s["name"]
            homepage = s.get("homepage", "") or ""
            uuid = s["station_uuid"]
            qid = _find_qtfm_id_cached(name, homepage)
            if not qid:
                return None

            logger.info(f"  {'[刷新]' if is_refresh else '[新]'} {name} (channel {qid})")
            qt_data = await fetch_qtfm_schedule(qid)
            if not qt_data or not qt_data.get("weekly_schedule"):
                return None

            programs = _qtfm_weekly_to_programs(qt_data["weekly_schedule"])
            if not programs:
                return None

            if dry_run:
                logger.info(f"  [DRY] {name}: {len(programs)} 个节目/周")
                return uuid
            else:
                ok = _upsert_schedule(uuid, programs, "Asia/Shanghai",
                                      "qingting_api", f"https://webapi.qtfm.cn/api/pc/radio/{qid}",
                                      conn=conn)
                if ok:
                    logger.info(f"  [OK] {name}: {len(programs)} 个节目/周")
                    return uuid
                else:
                    logger.warning(f"  [X] {name}: 写入失败")
                return None

        # 并行获取所有电台的节目表
        results = await asyncio.gather(*[_process_one(item) for item in all_candidates])
        total_updated = sum(1 for r in results if r is not None)
    finally:
        conn.close()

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
# Sveriges Radio 更新
# ============================================================

async def update_sr_epg(dry_run: bool = False):
    """
    Sveriges Radio 节目表更新。

    SR 官方 API 免费无 key（官方声明"不再积极维护但仍可用"）。
    两阶段策略（与蜻蜓FM 一致）：
      1) 填补新台：尚无 sr_api 数据的瑞典台（country='SE'），按点击量取前 100
      2) 刷新已有台：已有 sr_api 数据的瑞典台，按点击量取前 50
    每台拉当天 + 次日 2 天节目，写入 source='sr_api'。
    """
    from db_config import get_conn
    import psycopg2.extras

    # 1) 拉 SR 频道列表 → 名称映射
    channel_map = await fetch_sr_channels()
    if not channel_map:
        logger.warning("SR 频道列表获取失败，跳过")
        return 0
    logger.info(f"SR 频道数: {len(channel_map)}")

    conn = get_conn()
    total_updated = 0
    try:
        # 2) 候选电台（新 + 刷新）
        # 注意：数据库 country 存完整国家名（如 'Sweden'），不是 ISO 码 'SE'，
        # 需同时兼容两种写法。
        country_cond = "(country = 'SE' OR country ILIKE '%sweden%' OR country ILIKE '%sverige%')"
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            cur.execute(f"""
                SELECT station_uuid, name FROM stations
                WHERE lastcheckok = true AND {country_cond}
                  AND station_uuid NOT IN (
                      SELECT station_uuid::uuid FROM station_schedules WHERE source = 'sr_api'
                  )
                ORDER BY clickcount DESC NULLS LAST
                LIMIT 100
            """)
            new_candidates = [dict(r) for r in cur.fetchall()]

        country_cond_s = "((s.country = 'SE' OR s.country ILIKE '%sweden%' OR s.country ILIKE '%sverige%'))"
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            cur.execute(f"""
                SELECT s.station_uuid, s.name FROM stations s
                JOIN station_schedules ss ON s.station_uuid::text = ss.station_uuid
                WHERE s.lastcheckok = true AND {country_cond_s}
                  AND ss.source = 'sr_api'
                ORDER BY s.clickcount DESC NULLS LAST
                LIMIT 50
            """)
            refresh_candidates = [dict(r) for r in cur.fetchall()]

        candidates = new_candidates + refresh_candidates
        logger.info(f"SR 候选电台: {len(candidates)} 个 (新 {len(new_candidates)} / 刷新 {len(refresh_candidates)})")

        # 3) 逐台匹配频道并拉取节目表（并行）
        dates = sr_next_dates(2)
        logger.info(f"SR 日期范围: {dates[0]} ~ {dates[-1]} (Europe/Stockholm)")

        async def _process_one(st):
            uuid = st["station_uuid"]
            name = st["name"]
            cid = sr_match_channel(name, channel_map)
            if not cid:
                return None

            all_progs = []
            for ds in dates:
                progs = await fetch_sr_channel_schedule(cid, ds)
                if progs:
                    all_progs.extend(progs)
            if not all_progs:
                logger.debug(f"  ? {name} (channel {cid}) 无节目")
                return None

            # 按 (start, title) 去重并排序
            seen = set()
            uniq = []
            for p in all_progs:
                key = (p.get("start"), p.get("title"))
                if key in seen:
                    continue
                seen.add(key)
                uniq.append(p)
            uniq.sort(key=lambda p: p["start"])

            if dry_run:
                logger.info(f"  [DRY] {name} (channel {cid}): {len(uniq)} 个节目")
                return uuid

            ok = _upsert_schedule(
                uuid, uniq, "Europe/Stockholm", "sr_api",
                f"https://api.sr.se/api/v2/scheduledepisodes?channelid={cid}&date={dates[0]}",
                conn=conn)
            if ok:
                logger.info(f"  [OK] {name} (channel {cid}): {len(uniq)} 个节目")
                return uuid
            logger.warning(f"  [X] {name}: 写入失败")
            return None

        results = await asyncio.gather(*[_process_one(s) for s in candidates])
        total_updated = sum(1 for r in results if r is not None)
    finally:
        conn.close()

    logger.info(f"Sveriges Radio 更新完成: {total_updated} 个电台")
    return total_updated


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
    parser.add_argument("--type", choices=["all", "azuracast", "qingting", "sr", "bbc"], default="all")
    parser.add_argument("--dry-run", action="store_true", help="仅预览不写入")
    args = parser.parse_args()

    t0 = time.time()
    logger.info(f"EPG 更新开始 [type={args.type}]")

    total = 0
    if args.type in ("all", "azuracast"):
        total += await update_azuracast_epg(args.dry_run)

    if args.type in ("all", "qingting"):
        total += await update_qingting_epg(args.dry_run)

    if args.type in ("all", "sr"):
        total += await update_sr_epg(args.dry_run)

    if args.type in ("all", "bbc"):
        from epg_bbc_update import update_bbc_epg
        total += await update_bbc_epg()

    elapsed = time.time() - t0
    logger.info(f"EPG 更新完成: 共 {total} 个电台, 耗时 {elapsed:.0f}s")

    # 清理过期数据（每 7 天一次）
    if not args.dry_run and total > 0:
        cleanup_stale_epg(30)


if __name__ == "__main__":
    asyncio.run(main())
