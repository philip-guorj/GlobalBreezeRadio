#!/usr/bin/env python3
"""
BR 数据源 #2 — Icecast YP 目录采集
解析 https://dir.xiph.org/yp.xml，提取电台元数据 UPSERT 入库

用法:
  python3 fetch_icecast.py
"""

import logging
import re
import sys
import uuid
from datetime import datetime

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

YP_XML_URL = "https://dir.xiph.org/yp.xml"
REQUEST_TIMEOUT = 30

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("fetch_icecast")


# ============================================================
# 解析
# ============================================================

def parse_codec(server_type):
    """server_type 映射到 codec 名称"""
    mapping = {
        "audio/mpeg": "MP3",
        "audio/aac": "AAC",
        "audio/aacp": "AAC+",
        "audio/ogg": "OGG",
        "audio/opus": "OPUS",
        "audio/flac": "FLAC",
        "audio/vorbis": "VORBIS",
        "audio/x-mpegurl": "MP3",
        "audio/wav": "WAV",
        "application/ogg": "OGG",
    }
    return mapping.get(server_type, server_type.upper())


def parse_yp_xml(xml_text):
    """解析 YP XML 为电台列表"""
    entries = re.findall(r"<entry>(.*?)</entry>", xml_text, re.DOTALL)
    stations = []

    for e in entries:
        name = re.search(r"<server_name>(.*?)</server_name>", e)
        stype = re.search(r"<server_type>(.*?)</server_type>", e)
        bitrate = re.search(r"<bitrate>(.*?)</bitrate>", e)
        genre = re.search(r"<genre>(.*?)</genre>", e)
        url = re.search(r"<listen_url>(.*?)</listen_url>", e)
        song = re.search(r"<current_song>(.*?)</current_song>", e)
        samplerate = re.search(r"<samplerate>(.*?)</samplerate>", e)
        channels = re.search(r"<channels>(.*?)</channels>", e)

        listen_url = (url.group(1) or "").strip() if url else ""

        # 跳过没有播放地址的条目
        if not listen_url:
            continue

        sname = (name.group(1) or "Unknown").strip() if name else "Unknown"
        codec_raw = (stype.group(1) or "").strip() if stype else ""
        codec = parse_codec(codec_raw)
        br_raw = int(bitrate.group(1)) if bitrate and bitrate.group(1).isdigit() else 0
        # YP XML 返回的是 bps，转为 kbps
        if br_raw > 1000:
            br = br_raw // 1000
        else:
            br = br_raw
        genre_text = (genre.group(1) or "").strip() if genre else ""
        now_playing = (song.group(1) or "").strip() if song else ""

        # 用名称+URL生成伪UUID
        station_uuid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"icecast:{listen_url}:{sname}"))

        stations.append({
            "station_uuid": station_uuid,
            "name": sname,
            "url": listen_url,
            "url_resolved": listen_url,
            "homepage": "",
            "favicon": "",
            "country": "",
            "countrycode": "XX",  # Icecast 无国家信息
            "state": "",
            "language": "",
            "languagecodes": "",
            "tags": genre_text,
            "codec": codec,
            "bitrate": br,
            "hls": 0,
            "votes": 0,
            "clickcount": 0,
            "clicktrend": 0,
            "lastcheckok": False,
            "lastchecktime": None,
            "lastlocalchecktime": None,
            "source": "icecast",
        })

    return stations


# ============================================================
# 数据库
# ============================================================

UPSERT_SQL = """
INSERT INTO stations (
    station_uuid, name, url, url_resolved, homepage, favicon,
    country, countrycode, state, language, languagecodes,
    tags, codec, bitrate, hls, votes,
    clickcount, clicktrend,
    lastcheckok, lastchecktime, lastlocalchecktime,
    updated_at
) VALUES (
    %(station_uuid)s, %(name)s, %(url)s, %(url_resolved)s, %(homepage)s, %(favicon)s,
    %(country)s, %(countrycode)s, %(state)s, %(language)s, %(languagecodes)s,
    %(tags)s, %(codec)s, %(bitrate)s, %(hls)s, %(votes)s,
    %(clickcount)s, %(clicktrend)s,
    %(lastcheckok)s, %(lastchecktime)s, %(lastlocalchecktime)s,
    NOW()
)
ON CONFLICT (station_uuid) DO UPDATE SET
    name = EXCLUDED.name,
    url = EXCLUDED.url,
    url_resolved = EXCLUDED.url_resolved,
    tags = EXCLUDED.tags,
    codec = EXCLUDED.codec,
    bitrate = EXCLUDED.bitrate,
    updated_at = NOW()
"""


# ============================================================
# 主流程
# ============================================================

def main():
    logger.info("=" * 60)
    logger.info("Icecast YP 目录采集启动")
    logger.info(f"  URL: {YP_XML_URL}")

    # 拉取 XML
    resp = requests.get(YP_XML_URL, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    logger.info(f"  下载: {len(resp.text):,} bytes")

    # 解析
    stations = parse_yp_xml(resp.text)
    logger.info(f"  解析: {len(stations)} 条有流地址的电台")

    if not stations:
        logger.info("无数据，退出")
        return 0

    # 入库
    conn = psycopg2.connect(**DB_CONFIG)
    try:
        inserted = 0
        updated = 0
        with conn.cursor() as cur:
            for s in stations:
                cur.execute(UPSERT_SQL, s)
                inserted += 1
        conn.commit()

        # 统计汇总
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM stations WHERE countrycode = 'XX'")
            total_icecast = cur.fetchone()[0]

        logger.info(f"  入库: {inserted} 条 (累计 Icecast 电台: {total_icecast})")

        # 统计 genres
        genres = set()
        for s in stations:
            if s["tags"]:
                for g in s["tags"].split():
                    genres.add(g.strip())
        logger.info(f"  风格: {len(genres)} 种 ({', '.join(sorted(list(genres))[:15])}{'...' if len(genres) > 15 else ''})")

    finally:
        conn.close()

    logger.info("采集完成")
    return 0


if __name__ == "__main__":
    sys.exit(main())
