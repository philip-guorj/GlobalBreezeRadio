#!/usr/bin/env python3
"""
BR 数据源 #4 — Radio Garden API 采集
从 Radio Garden 获取城市级电台元数据（名称/国家/城市/官网/GPS）

用法:
  python3 fetch_radiogarden.py              # 采集所有城市
  python3 fetch_radiogarden.py --limit 100  # 仅采集 100 个城市
  python3 fetch_radiogarden.py --country CN # 仅采集中国城市

注意: Radio Garden 提供电台元数据但不提供流地址，
      此脚本通过名称匹配更新已有电台的国家/城市/官网信息。
      需要在香港服务器运行（大陆无法访问 radio.garden）。
"""

import logging
import re
import sys
import time

import psycopg2
import requests

# ============================================================
# 配置
# ============================================================

DB_CONFIG = {
    "host": "127.0.0.1",
    "port": 5432,
    "dbname": "radiobreeze",
    "user": "br_admin",
    "password": "Br@dio2026!",
}

RG_BASE = "https://radio.garden"
RG_API = f"{RG_BASE}/api/ara/content"
REQUEST_TIMEOUT = 15
DELAY = 0.3  # 请求间隔

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("fetch_rg")


# ============================================================
# Radio Garden API
# ============================================================

class RadioGardenClient:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        })
        # 先访问主页获取 Cookie
        try:
            self.session.get(RG_BASE, timeout=10)
            logger.info(f"Radio Garden session initialized")
        except Exception:
            pass

    def get_places(self, country=None):
        """获取所有城市列表"""
        resp = self.session.get(f"{RG_API}/places", timeout=REQUEST_TIMEOUT)
        resp.raise_for_status()
        places = resp.json()["data"]["list"]
        if country:
            places = [p for p in places if p.get("country", "").lower() == country.lower()]
        return places

    def get_channels(self, place_id):
        """获取某个城市的电台列表"""
        resp = self.session.get(
            f"{RG_API}/page/{place_id}/channels", timeout=REQUEST_TIMEOUT
        )
        if resp.status_code != 200:
            return []
        data = resp.json()
        items = []
        for section in data.get("data", {}).get("content", []):
            items.extend(section.get("items", []))
        return items


# ============================================================
# 数据库操作
# ============================================================

def match_and_update(conn, station_info):
    """通过名称匹配更新已有电台的城市/国家/官网信息"""
    name = station_info["name"]
    if not name:
        return 0

    with conn.cursor() as cur:
        # 模糊匹配：名称包含关系
        cur.execute(
            """UPDATE stations 
               SET country = COALESCE(NULLIF(%(country)s, ''), country),
                   state = COALESCE(NULLIF(%(state)s, ''), state),
                   homepage = CASE WHEN homepage = '' THEN COALESCE(NULLIF(%(homepage)s, ''), homepage) ELSE homepage END,
                   updated_at = NOW()
               WHERE (country = '' OR country IS NULL OR countrycode = 'XX')
                 AND (name ILIKE %(name_like)s OR name ILIKE %(name_rev)s)""",
            {
                "country": station_info.get("country", ""),
                "state": station_info.get("state", ""),
                "homepage": station_info.get("homepage", ""),
                "name_like": f"%{name}%",
                "name_rev": f"%{' '.join(reversed(name.split()))}%",
            },
        )
        return cur.rowcount


# ============================================================
# 主流程
# ============================================================

def main():
    parser = argparse.ArgumentParser(description="BR Radio Garden 采集")
    parser.add_argument("--limit", type=int, default=0, help="采集城市数量")
    parser.add_argument("--country", help="仅采集某国家")
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("Radio Garden 采集启动")

    client = RadioGardenClient()

    # 获取城市
    places = client.get_places(args.country)
    if args.limit:
        places = places[: args.limit]
    logger.info(f"  城市: {len(places)}")

    conn = psycopg2.connect(**DB_CONFIG)

    total_stations = 0
    total_matched = 0

    try:
        for i, place in enumerate(places):
            pid = place["id"]
            title = place.get("title", "?")
            country = place.get("country", "")
            size = place.get("size", 0)

            if size == 0:
                continue

            logger.info(
                f"  [{i+1}/{len(places)}] {title} ({country}) size={size}"
            )

            channels = client.get_channels(pid)
            city_stations = 0
            city_matched = 0

            for ch in channels:
                pg = ch.get("page", {})
                sname = (pg.get("title") or "").strip()
                website = (pg.get("website") or "").strip()
                ch_country = pg.get("country") or country
                if not isinstance(ch_country, str):
                    ch_country = country if isinstance(country, str) else ""

                if not sname:
                    continue

                info = {
                    "name": sname,
                    "country": ch_country,
                    "state": title,
                    "homepage": website,
                }

                n = match_and_update(conn, info)
                city_stations += 1
                if n > 0:
                    city_matched += n

            conn.commit()
            total_stations += city_stations
            total_matched += city_matched
            logger.info(f"    电台: {city_stations}, 匹配更新: {city_matched}")

            time.sleep(DELAY)

    finally:
        conn.close()

    logger.info(f"完成: {total_stations} 电台, 匹配更新 {total_matched}")
    return 0


if __name__ == "__main__":
    import argparse
    sys.exit(main())
