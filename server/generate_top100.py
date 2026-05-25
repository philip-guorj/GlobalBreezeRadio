#!/usr/bin/env python3
"""
generate_top100.py — 每日0点生成 top100.json
由 cron 调用：0 0 * * * /usr/bin/python3 /home/ubuntu/radio/backend/generate_top100.py
"""

import json
import logging
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import psycopg2
import psycopg2.extras

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

from db_config import get_db_config, get_conn

STATIC_DIR = Path(__file__).parent / "static"
OUTPUT_FILE = STATIC_DIR / "top100.json"


def compute_delay_stats(rows):
    """从电台列表提取 delay_ms，计算 p33/p66/均值/众数"""
    delays = sorted([r['delay_ms'] for r in rows if r.get('delay_ms') and r['delay_ms'] > 0])
    count = len(delays)
    if count == 0:
        return {"p33": 300, "p66": 800, "mean": 0, "mode": 0, "count": 0}
    mean = round(sum(delays) / count)
    mode = Counter(delays).most_common(1)[0][0]
    p33 = delays[int(count * 0.33)]
    p66 = delays[int(count * 0.66)]
    logger.info("延迟统计: 共 %d 个有效数据, 均值=%dms, 众数=%dms, p33=%dms, p66=%dms",
                count, mean, mode, p33, p66)
    return {"p33": p33, "p66": p66, "mean": mean, "mode": mode, "count": count}


# get_conn() 从 db_config 导入


def main():
    STATIC_DIR.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM stations "
                "WHERE is_active = true "
                "ORDER BY clickcount DESC, CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END ASC "
                "LIMIT 100"
            )
            rows = cur.fetchall()
        conn.close()

        delay_stats = compute_delay_stats(rows)
        data = {
            "updated_at": __import__('datetime').datetime.now().isoformat(),
            "count": len(rows),
            "data": [dict(r) for r in rows],
            "delay_stats": delay_stats,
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
