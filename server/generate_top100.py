#!/usr/bin/env python3
"""
generate_top100.py — 每日0点生成 top100.json
由 cron 调用：0 0 * * * /usr/bin/python3 /home/ubuntu/radio/backend/generate_top100.py
"""

import json
import logging
from datetime import datetime, timezone
from pathlib import Path

import psycopg2
import psycopg2.extras

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

DB_CONFIG = {
    "host": "127.0.0.1",
    "port": 5432,
    "dbname": "radiobreeze",
    "user": "br_admin",
    "password": "Br@dio2026!",
}

STATIC_DIR = Path(__file__).parent / "static"
OUTPUT_FILE = STATIC_DIR / "top100.json"


def get_conn():
    return psycopg2.connect(**DB_CONFIG)


def main():
    STATIC_DIR.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM stations "
                "ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC "
                "LIMIT 100"
            )
            rows = cur.fetchall()
        conn.close()

        data = {
            "updated_at": __import__('datetime').datetime.now().isoformat(),
            "count": len(rows),
            "data": [dict(r) for r in rows],
        }

        def _json_default(obj):
            if isinstance(obj, datetime):
                return obj.isoformat().replace('T', ' ')[:19]
            raise TypeError(f'Object of type {type(obj).__name__} is not JSON serializable')

        OUTPUT_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=_json_default), encoding='utf-8')
        logger.info("已生成 %s，共 %d 个电台", OUTPUT_FILE, len(rows))

    except Exception:
        logger.exception("生成 top100.json 失败")


if __name__ == '__main__':
    main()
