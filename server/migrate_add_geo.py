#!/usr/bin/env python3
"""
BR 数据库迁移 — 为 stations 表添加 geo_lat / geo_long 字段

来源: radio-browser.info API 返回的 geo_lat / geo_long 数据
回填: 按国家从 API 拉取电台列表，匹配 station_uuid 后更新 geo 数据

用法:
  python3 migrate_add_geo.py             # 仅添加字段
  python3 migrate_add_geo.py --backfill  # 添加字段 + 按国家回填 geo
  python3 migrate_add_geo.py --dry-run   # 仅输出不执行
"""
import argparse
import logging
import time

import psycopg2
import requests
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("migrate_geo")

API_SERVER = "https://de1.api.radio-browser.info"
REQ_TIMEOUT = 30
SLEEP_SEC = 1.0


def column_exists(conn, table, column):
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name=%s AND column_name=%s",
            (table, column),
        )
        return cur.fetchone() is not None


def get_api_server():
    """轮询可用的 API 服务器"""
    servers = [
        "https://de1.api.radio-browser.info",
        "https://de2.api.radio-browser.info",
        "https://at1.api.radio-browser.info",
    ]
    for server in servers:
        try:
            r = requests.get(f"{server}/json/stats", timeout=10)
            if r.status_code == 200:
                return server
        except Exception:
            continue
    return API_SERVER


def do_migration(dry_run=False, backfill=False):
    conn = get_conn()
    try:
        # --- Step 1: 添加 geo_lat / geo_long 列 ---
        for col, col_type in [("geo_lat", "DOUBLE PRECISION"), ("geo_long", "DOUBLE PRECISION")]:
            if column_exists(conn, "stations", col):
                logger.info(f"✅ {col} 列已存在，跳过")
            else:
                logger.info(f"添加 {col} {col_type} 列...")
                if not dry_run:
                    with conn.cursor() as cur:
                        cur.execute(f"ALTER TABLE stations ADD COLUMN {col} {col_type}")
                    conn.commit()
                    logger.info(f"✅ {col} 列添加成功")
                else:
                    logger.info(f"[DRY-RUN] ALTER TABLE stations ADD COLUMN {col} {col_type}")

        # --- Step 2: 回填已有数据（按国家从 API 拉取） ---
        if not backfill:
            logger.info("跳过回填（使用 --backfill 开启）")
        else:
            # 获取数据库中有哪些国家代码
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT DISTINCT countrycode FROM stations WHERE countrycode != '' "
                    "AND (geo_lat IS NULL OR geo_long IS NULL) ORDER BY countrycode"
                )
                country_codes = [r[0] for r in cur.fetchall()]

            if not country_codes:
                logger.info("✅ 所有电台已有 geo 数据，无需回填")
            else:
                api = get_api_server()
                logger.info(f"按 {len(country_codes)} 个国家回填 geo 数据 (API: {api})...")

                total_filled = 0
                total_skipped = 0

                for idx, cc in enumerate(country_codes, 1):
                    try:
                        resp = requests.get(
                            f"{api}/json/stations/bycountrycodeexact/{cc}",
                            params={"hidebroken": "true", "order": "clickcount", "reverse": "true"},
                            timeout=REQ_TIMEOUT,
                        )
                        if resp.status_code != 200:
                            logger.warning(f"  [{idx}/{len(country_codes)}] {cc}: API {resp.status_code}")
                            continue

                        api_stations = resp.json()
                        if not api_stations:
                            continue

                        # 批量更新
                        updated = 0
                        with conn.cursor() as cur:
                            for s in api_stations:
                                lat = s.get("geo_lat")
                                lng = s.get("geo_long")
                                uuid = s.get("stationuuid", "")
                                if lat is not None and lng is not None and uuid:
                                    if not dry_run:
                                        cur.execute(
                                            "UPDATE stations SET geo_lat=%s, geo_long=%s, updated_at=NOW() WHERE station_uuid=%s",
                                            (float(lat), float(lng), uuid),
                                        )
                                        if cur.rowcount > 0:
                                            updated += 1
                                    else:
                                        updated += 1
                        if not dry_run:
                            conn.commit()

                        country_name = api_stations[0].get("country", cc)
                        total_filled += updated
                        total_skipped += len(api_stations) - updated
                        logger.info(
                            f"  [{idx}/{len(country_codes)}] {cc} ({country_name}): "
                            f"{len(api_stations)} 条 API, {updated} 条已更新 geo"
                        )

                    except Exception as e:
                        logger.warning(f"  [{idx}/{len(country_codes)}] {cc}: 失败 - {e}")

                    time.sleep(SLEEP_SEC)

                logger.info(f"✅ 回填完成: {total_filled} 已填充, {total_skipped} 无数据/未匹配")

        # --- Step 3: 统计 ---
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM stations WHERE geo_lat IS NOT NULL")
            has_geo = cur.fetchone()[0]
            cur.execute("SELECT count(*) FROM stations")
            total = cur.fetchone()[0]
        logger.info(f"📊 统计: {has_geo}/{total} 电台有 geo 数据 ({has_geo/total*100:.1f}%)")

    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description="BR 数据库迁移 — 添加 geo_lat/geo_long 字段")
    parser.add_argument("--dry-run", action="store_true", help="仅测试不写库")
    parser.add_argument("--backfill", action="store_true", help="从 API 按国家回填已有数据的 geo 信息")
    args = parser.parse_args()

    logger.info("=" * 50)
    logger.info("BR geo_lat/geo_long 字段迁移")
    if args.dry_run:
        logger.info("  [DRY-RUN 模式]")
    if args.backfill:
        logger.info("  [开启回填模式]")

    do_migration(dry_run=args.dry_run, backfill=args.backfill)
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
