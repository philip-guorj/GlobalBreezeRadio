#!/usr/bin/env python3
"""
generate_stations_top.py — 生成 stations_top.js（全球播放时长 Top 50 电台）
由 cron 每日调用，输出到前端 www 目录
"""

import json
import logging
from datetime import datetime
from pathlib import Path

import psycopg2
import psycopg2.extras

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

from db_config import get_conn

WWW_DIR = Path('/var/www/breezeradio')
LIMIT = 50


def _json_serialize(obj):
    if isinstance(obj, datetime):
        return obj.isoformat().replace('T', ' ')[:19]
    if isinstance(obj, bytes):
        return obj.decode('utf-8', errors='replace')
    raise TypeError(f'Type {type(obj).__name__} not serializable')


def main():
    import sys
    if len(sys.argv) > 1:
        www = Path(sys.argv[1])
        if www.is_dir():
            globals()['WWW_DIR'] = www

    output_path = WWW_DIR / 'stations_top.js'
    WWW_DIR.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT s.id,
                       s.name, s.url, s.url_resolved, s.favicon,
                       s.country, s.countrycode, s.state,
                       s.language, s.languagecodes,
                       s.tags, s.codec, s.bitrate,
                       s.delay_ms, s.lastcheckok, s.lastchecktime,
                       s.clickcount,
                       COALESCE(SUM(d.duration), 0) AS total_duration,
                       COUNT(*) AS play_count
                FROM (
                    SELECT station_id, duration FROM listening_anon_log
                    WHERE played_at > NOW() - INTERVAL '7 days'
                    UNION ALL
                    SELECT station_id, duration FROM user_history
                    WHERE played_at > NOW() - INTERVAL '7 days'
                ) d
                JOIN stations s ON d.station_id = s.id
                WHERE s.is_active = true
                GROUP BY s.id, s.name, s.url, s.url_resolved, s.favicon,
                         s.country, s.countrycode, s.state,
                         s.language, s.languagecodes,
                         s.tags, s.codec, s.bitrate,
                         s.delay_ms, s.lastcheckok, s.lastchecktime,
                         s.clickcount
                ORDER BY total_duration DESC
                LIMIT %s
            """, (LIMIT,))
            rows = cur.fetchall()
        conn.close()

        # 转换为可序列化字典
        stations = []
        for r in rows:
            d = dict(r)
            d['id'] = str(d['id']) if d.get('id') else None
            d['total_duration'] = d['total_duration'] or 0
            d['play_count'] = d['play_count'] or 0
            # 确保时间字段可JSON序列化
            if isinstance(d.get('lastchecktime'), datetime):
                d['lastchecktime'] = d['lastchecktime'].isoformat()
            stations.append(d)

        # 生成 JS 文件
        js = (
            "/**\n"
            f" * stations_top.js - 全球播放时长 Top {LIMIT} 电台（每日由后端自动生成）\n"
            f" * 生成时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n"
            " * 字段：name, url, url_resolved, favicon, country, countrycode, language, tags,\n"
            " *        codec, bitrate, delay_ms, lastcheckok, lastchecktime, clickcount,\n"
            " *        total_duration（秒）, play_count\n"
            " */\n"
            f"var TOP_DURATION_STATIONS = {json.dumps(stations, ensure_ascii=False, indent=2, default=_json_serialize)};\n"
        )

        output_path.write_text(js, encoding='utf-8')
        size = output_path.stat().st_size
        logger.info("已生成 %s，共 %d 个电台，%.1f KB", output_path, len(stations), size / 1024)

    except Exception:
        logger.exception("生成 stations_top.js 失败")
        raise


if __name__ == '__main__':
    main()
