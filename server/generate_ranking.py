#!/usr/bin/env python3
"""
generate_ranking.py — 每6小时生成 ranking.json（全平台收听排行 TOP 10）
由 cron 调用：0 */6 * * * /usr/bin/python3 /var/www/breezeradio/server/generate_ranking.py
统计近7天的收听数据
"""

import json
import logging
from datetime import datetime
from pathlib import Path

import psycopg2
import psycopg2.extras
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).parent / "static"
OUTPUT_FILE = STATIC_DIR / "ranking.json"
# API 服务器从 /home/ubuntu/api_server.py 运行，需要同步到对应路径
API_STATIC_DIR = Path("/home/ubuntu/static")
API_OUTPUT_FILE = API_STATIC_DIR / "ranking.json"
LIMIT = 10


def main():
    STATIC_DIR.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT s.id AS station_id,
                          s.name AS station_name,
                          s.url,
                          s.url_resolved,
                          s.favicon,
                          s.country,
                          s.codec,
                          s.bitrate,
                          s.tags,
                          s.language,
                          s.delay_ms,
                          s.lastcheckok,
                          COALESCE(SUM(d.duration), 0) AS total_duration,
                          COUNT(*) AS play_count
                   FROM (
                       SELECT station_id, duration FROM listening_anon_log
                       WHERE played_at > NOW() - INTERVAL '7 days'
                       UNION ALL
                       SELECT station_id, duration FROM user_history
                       WHERE played_at > NOW() - INTERVAL '7 days'
                   ) d
                   LEFT JOIN stations s ON d.station_id = s.id
                   WHERE s.id IS NOT NULL
                   GROUP BY s.id, s.name, s.url, s.url_resolved, s.favicon,
                            s.country, s.codec, s.bitrate, s.tags, s.language,
                            s.delay_ms, s.lastcheckok
                   ORDER BY total_duration DESC
                   LIMIT %s""",
                (LIMIT,),
            )
            rows = cur.fetchall()
        conn.close()

        result = []
        for r in rows:
            d = dict(r)
            d["station_id"] = str(d["station_id"])
            d["total_duration"] = d["total_duration"] or 0
            d["play_count"] = d["play_count"] or 0
            result.append(d)

        data = {
            "updated_at": datetime.now().isoformat(timespec='seconds'),
            "count": len(result),
            "data": result,
        }

        OUTPUT_FILE.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding='utf-8'
        )
        logger.info("已生成 %s，共 %d 个电台", OUTPUT_FILE, len(result))

        # 同步到 API 服务器路径（/home/ubuntu/static/）
        try:
            API_STATIC_DIR.mkdir(parents=True, exist_ok=True)
            API_OUTPUT_FILE.write_text(
                json.dumps(data, ensure_ascii=False, indent=2),
                encoding='utf-8'
            )
            logger.info("已同步到 %s", API_OUTPUT_FILE)
        except Exception:
            logger.exception("同步到 %s 失败", API_OUTPUT_FILE)

    except Exception:
        logger.exception("生成 ranking.json 失败")


if __name__ == '__main__':
    main()
