#!/usr/bin/env python3
"""
BR 电台数据采集脚本
从 radio-browser.info API 拉取电台数据，UPSERT 入库到 PostgreSQL

用法:
  python3 fetch_stations.py                    # 采集所有国家
  python3 fetch_stations.py --country CN       # 采集单个国家
  python3 fetch_stations.py --country CN,JP,KR # 采集多个国家
  python3 fetch_stations.py --top 1000         # 获取最热门电台
  python3 fetch_stations.py --dry-run          # 仅打印不写库
"""

import argparse
import logging
import sys
import time
from datetime import datetime

import psycopg2
import requests

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn

# radio-browser API 服务器列表（自动轮询）
API_SERVERS = [
    "https://de1.api.radio-browser.info",
    "https://de2.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
]

REQUEST_TIMEOUT = 30
BATCH_SIZE = 200

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("fetch_stations")


# ============================================================
# API 采集
# ============================================================

def get_api_server():
    """轮询可用的 API 服务器"""
    for server in API_SERVERS:
        try:
            r = requests.get(f"{server}/json/stats", timeout=10)
            if r.status_code == 200:
                return server
        except Exception:
            continue
    raise RuntimeError("所有 API 服务器不可用")


def fetch_stations_by_country(server, country_code):
    """按国家代码拉取电台列表"""
    url = f"{server}/json/stations/bycountrycodeexact/{country_code}"
    params = {"hidebroken": "true", "order": "clickcount", "reverse": "true"}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def fetch_top_stations(server, limit=1000):
    """拉取全球热度最高的电台"""
    url = f"{server}/json/stations/topclick/{limit}"
    params = {"hidebroken": "true"}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def fetch_all_country_codes(server):
    """获取所有有电台的国家代码列表"""
    url = f"{server}/json/countrycodes"
    resp = requests.get(url, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return [c["name"] for c in resp.json() if c.get("stationcount", 0) > 0]


# ============================================================
# 数据库操作
# ============================================================

UPSERT_SQL = """
INSERT INTO stations (
    station_uuid, name, url, url_resolved, homepage, favicon,
    country, countrycode, state, language, languagecodes,
    tags, codec, bitrate, hls, votes,
    clickcount, clicktrend,
    lastcheckok, lastchecktime, lastlocalchecktime,
    geo_lat, geo_long,
    updated_at
) VALUES (
    %(station_uuid)s, %(name)s, %(url)s, %(url_resolved)s, %(homepage)s, %(favicon)s,
    %(country)s, %(countrycode)s, %(state)s, %(language)s, %(languagecodes)s,
    %(tags)s, %(codec)s, %(bitrate)s, %(hls)s, %(votes)s,
    %(clickcount)s, %(clicktrend)s,
    %(lastcheckok)s, %(lastchecktime)s, %(lastlocalchecktime)s,
    %(geo_lat)s, %(geo_long)s,
    NOW()
)
ON CONFLICT (station_uuid) DO UPDATE SET
    name = EXCLUDED.name,
    url = EXCLUDED.url,
    url_resolved = EXCLUDED.url_resolved,
    homepage = EXCLUDED.homepage,
    favicon = EXCLUDED.favicon,
    country = EXCLUDED.country,
    countrycode = EXCLUDED.countrycode,
    state = EXCLUDED.state,
    language = EXCLUDED.language,
    languagecodes = EXCLUDED.languagecodes,
    tags = EXCLUDED.tags,
    codec = EXCLUDED.codec,
    bitrate = EXCLUDED.bitrate,
    hls = EXCLUDED.hls,
    votes = EXCLUDED.votes,
    clickcount = EXCLUDED.clickcount,
    clicktrend = EXCLUDED.clicktrend,
    lastcheckok = EXCLUDED.lastcheckok,
    lastchecktime = EXCLUDED.lastchecktime,
    lastlocalchecktime = EXCLUDED.lastlocalchecktime,
    geo_lat = EXCLUDED.geo_lat,
    geo_long = EXCLUDED.geo_long,
    updated_at = NOW()
"""


def parse_api_datetime(value):
    """解析 API 返回的时间字符串为 datetime"""
    if not value:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%SZ"):
        try:
            return datetime.strptime(value, fmt)
        except (ValueError, TypeError):
            continue
    return None


def map_station(api_data):
    """将 API 返回的 JSON 映射为数据库行"""
    raw_lat = api_data.get("geo_lat")
    raw_lng = api_data.get("geo_long")
    return {
        "station_uuid": api_data.get("stationuuid", ""),
        "name": (api_data.get("name", "") or "").strip(),
        "url": api_data.get("url", ""),
        "url_resolved": api_data.get("url_resolved", ""),
        "homepage": api_data.get("homepage", ""),
        "favicon": api_data.get("favicon", ""),
        "country": api_data.get("country", ""),
        "countrycode": api_data.get("countrycode", ""),
        "state": api_data.get("state", ""),
        "language": api_data.get("language", ""),
        "languagecodes": api_data.get("languagecodes", ""),
        "tags": api_data.get("tags", ""),
        "codec": api_data.get("codec", ""),
        "bitrate": api_data.get("bitrate", 0) or 0,
        "hls": api_data.get("hls", 0) or 0,
        "votes": api_data.get("votes", 0) or 0,
        "clickcount": api_data.get("clickcount", 0) or 0,
        "clicktrend": api_data.get("clicktrend", 0) or 0,
        "lastcheckok": bool(api_data.get("lastcheckok", 0)),
        "lastchecktime": parse_api_datetime(api_data.get("lastchecktime_iso8601")),
        "lastlocalchecktime": parse_api_datetime(api_data.get("lastlocalchecktime_iso8601")),
        "geo_lat": float(raw_lat) if raw_lat is not None else None,
        "geo_long": float(raw_lng) if raw_lng is not None else None,
    }


def upsert_stations(conn, stations, dry_run=False):
    """批量 UPSERT 电台数据"""
    if dry_run:
        for s in stations[:5]:
            logger.info(f"  [DRY-RUN] {s['countrycode']} | {s['name'][:60]}")
        logger.info(f"  ... 共 {len(stations)} 条记录(未写入)")
        return len(stations)

    inserted = 0
    updated = 0

    with conn.cursor() as cur:
        num = 0
        for s in stations:
            try:
                cur.execute(UPSERT_SQL, s)
                # 判断是插入还是更新：如果 unique constraint 没冲突就是插入
                inserted += 1
            except Exception:
                conn.rollback()
                raise

    conn.commit()
    return len(stations)


# ============================================================
# 主流程
# ============================================================

def main():
    parser = argparse.ArgumentParser(description="BR 电台数据采集")
    parser.add_argument("--country", help="国家代码，逗号分隔。不传则采集所有国家")
    parser.add_argument("--top", type=int, default=0, help="获取全球热门电台 Top N")
    parser.add_argument("--dry-run", action="store_true", help="仅打印不写库")
    parser.add_argument("--delay", type=float, default=1.0, help="请求间隔(秒)")
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 电台采集启动")
    logger.info(f"  模式: {'DRY-RUN(不入库)' if args.dry_run else '正式采集'}")

    # 获取 API 服务器
    server = get_api_server()
    logger.info(f"  API:  {server}")

    # 连接数据库（dry-run 模式跳过）
    conn = None
    if not args.dry_run:
        conn = get_conn()
        cfg = get_db_config()
        logger.info(f"  DB:   {cfg['host']}:{cfg['port']}/{cfg['dbname']}")

    total_collected = 0

    try:
        if args.top > 0:
            # Top N 模式
            raw = fetch_top_stations(server, args.top)
            stations = [map_station(r) for r in raw if r.get("stationuuid")]
            n = upsert_stations(conn, stations, args.dry_run)
            logger.info(f"Top {args.top} 完成: {n} 条")

        elif args.country:
            # 指定国家模式
            countries = [c.strip().upper() for c in args.country.split(",")]
            for cc in countries:
                logger.info(f"采集国家: {cc}")
                raw = fetch_stations_by_country(server, cc)
                stations = [map_station(r) for r in raw if r.get("stationuuid")]
                n = upsert_stations(conn, stations, args.dry_run)
                logger.info(f"  {cc}: {n} 条入库")
                total_collected += n
                if len(countries) > 1:
                    time.sleep(args.delay)

        else:
            # 全量模式：遍历所有国家
            all_codes = fetch_all_country_codes(server)
            logger.info(f"全量采集: {len(all_codes)} 个国家/地区")

            for i, cc in enumerate(all_codes, 1):
                try:
                    raw = fetch_stations_by_country(server, cc)
                    stations = [map_station(r) for r in raw if r.get("stationuuid")]
                    n = upsert_stations(conn, stations, args.dry_run)
                    logger.info(f"  [{i}/{len(all_codes)}] {cc}: {n} 条")
                    total_collected += n
                    time.sleep(args.delay)
                except Exception as e:
                    logger.warning(f"  [{i}/{len(all_codes)}] {cc}: 失败 - {e}")
                    continue

    finally:
        if conn:
            conn.close()
            logger.info("数据库连接已关闭")

    logger.info(f"采集完成，共 {total_collected} 条")
    return 0


if __name__ == "__main__":
    sys.exit(main())
