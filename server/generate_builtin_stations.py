#!/usr/bin/env python3
"""
generate_builtin_stations.py — 按语种分类生成备用电台列表
英语前40 + 热门语种各前20，每月更新一次

由 cron 调用：0 3 1 * * /usr/bin/python3 /home/ubuntu/radio/backend/generate_builtin_stations.py
"""

import json
import logging
from datetime import datetime
from pathlib import Path

import psycopg2
import psycopg2.extras

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

from db_config import get_db_config, get_conn

# 输出到 www 目录，前端可直接访问
OUTPUT_FILE = Path("/var/www/breezeradio/www/builtin_stations.json")

# 英语 languagecodes 匹配模式
ENGLISH_PATTERNS = ('en', 'en-us', 'en-gb', 'english')

# 热门语种数量（除英语外）
TOP_LANG_COUNT = 8
# 英语电台数量
EN_COUNT = 40
# 其他语种各取数量
OTHER_COUNT = 20


def get_top_languages(cur, exclude_patterns=ENGLISH_PATTERNS):
    """获取点击率总和最高的 N 个非英语语种"""
    cur.execute("""
        SELECT
            languagecodes,
            SUM(clickcount) as total_clicks,
            COUNT(*) as station_count
        FROM stations
        WHERE is_active = true
          AND lastcheckok = true
          AND clickcount > 0
          AND languagecodes != ''
          AND languagecodes IS NOT NULL
        GROUP BY languagecodes
        ORDER BY total_clicks DESC
        LIMIT 50
    """)
    rows = cur.fetchall()

    # 过滤掉英语语种
    non_en = []
    for r in rows:
        lc = (r['languagecodes'] or '').strip().lower()
        # 跳过英语
        if lc in ('en', 'en-us', 'en-gb', 'english'):
            continue
        if lc.startswith('en,') or lc.endswith(',en') or ',en,' in lc:
            continue
        non_en.append(r)

    # 取前 N 个
    top = non_en[:TOP_LANG_COUNT]
    logger.info("热门语种(top %d): %s", len(top),
                [(r['languagecodes'], r['total_clicks'], r['station_count']) for r in top])
    return top


def fetch_stations_by_language(cur, languagecodes, limit):
    """按 languagecodes 查询点击率最高的电台"""
    cur.execute("""
        SELECT station_uuid, name, url, url_resolved, homepage, favicon,
               country, countrycode, state, language, languagecodes,
               tags, codec, bitrate, hls, votes,
               clickcount, delay_ms, stream_type, lastcheckok, lastchecktime
        FROM stations
        WHERE is_active = true
          AND lastcheckok = true
          AND clickcount > 0
          AND languagecodes ILIKE %s
        ORDER BY clickcount DESC, delay_ms ASC NULLS LAST
        LIMIT %s
    """, (f'%{languagecodes}%', limit))
    return cur.fetchall()


def fetch_english_stations(cur):
    """获取英语点击率前 EN_COUNT 的电台"""
    # 使用参数化查询避免 ILIKE 中的 % 与 psycopg2 参数冲突
    pattern = 'en'
    cur.execute("""
        SELECT station_uuid, name, url, url_resolved, homepage, favicon,
               country, countrycode, state, language, languagecodes,
               tags, codec, bitrate, hls, votes,
               clickcount, delay_ms, stream_type, lastcheckok, lastchecktime
        FROM stations
        WHERE is_active = true
          AND lastcheckok = true
          AND clickcount > 0
          AND (
              languagecodes = %(p)s
              OR languagecodes ILIKE %(p1)s
              OR languagecodes ILIKE %(p2)s
              OR languagecodes ILIKE %(p3)s
              OR languagecodes LIKE %(p4)s
              OR languagecodes LIKE %(p5)s
              OR languagecodes LIKE %(p6)s
          )
        ORDER BY clickcount DESC, delay_ms ASC NULLS LAST
        LIMIT %(lim)s
    """, {
        "p": pattern,
        "p1": pattern + "-us",
        "p2": pattern + "-gb",
        "p3": "english",
        "p4": pattern + ",%",
        "p5": "%," + pattern,
        "p6": "%," + pattern + ",%",
        "lim": EN_COUNT,
    })
    return cur.fetchall()


def serialize_station(s):
    """将数据库行序列化为 JSON 可序列化字典"""
    result = {}
    for k, v in s.items():
        if isinstance(v, datetime):
            result[k] = v.strftime('%Y-%m-%d %H:%M:%S')
        elif isinstance(v, (int, float)):
            result[k] = v
        elif v is None:
            result[k] = None
        else:
            result[k] = str(v)
    return result


def main():
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 1. 英语电台
            en_stations = fetch_english_stations(cur)
            logger.info("英语电台: 获取 %d 个", len(en_stations))

            # 2. 热门语种
            top_langs = get_top_languages(cur)
            other_stations = []
            lang_info = []
            for lang in top_langs:
                lc = lang['languagecodes']
                stations = fetch_stations_by_language(cur, lc, OTHER_COUNT)
                if stations:
                    other_stations.extend(stations)
                    lang_info.append({"language": lc, "count": len(stations)})

            logger.info("其他语种电台: 共 %d 个, 分布: %s",
                        len(other_stations),
                        [(l['language'], l['count']) for l in lang_info])

            # 3. 合并
            all_stations = en_stations + other_stations
            total = len(all_stations)
            logger.info("备用电台总计: %d 个", total)

            # 4. 生成输出
            data = {
                "updated_at": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                "count": total,
                "lang_distribution": [
                    {"language": "english", "count": len(en_stations)}
                ] + lang_info,
                "data": [serialize_station(s) for s in all_stations],
            }

            OUTPUT_FILE.write_text(
                json.dumps(data, ensure_ascii=False, indent=2),
                encoding='utf-8'
            )
            file_size = OUTPUT_FILE.stat().st_size
            logger.info("已生成 %s，共 %d 个电台 (%.1f KB)", OUTPUT_FILE, total, file_size / 1024)

    except Exception:
        logger.exception("生成备用电台列表失败")
    finally:
        conn.close()


if __name__ == '__main__':
    main()