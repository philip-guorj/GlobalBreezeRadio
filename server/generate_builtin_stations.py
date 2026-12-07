#!/usr/bin/env python3
"""
generate_builtin_stations.py — 按语种分类生成备用电台列表
英语前40 + 热门语种各前20，剔除离线(lastcheckok=false)与慢速(delay_ms>3000ms)电台并按语种补足，每月更新一次

热度口径（2026-12-07）：统一输出 heat（= clickcount 外部基线 + local_clicks 本站会话）
并别名成 clickcount，与 /api/v1/stations/top、常听/AI 推荐等线上接口一致。
旧记录即使 is_active=false 也保留（用户 2026-12-07 指定）：避免因历史流被巡检下线后
内置快照突然丢台；是否可播仍由 lastcheckok / delay_ms 过滤控制。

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
# 强制加入的额外语种（即使不在热门 Top N）
FORCED_LANGUAGES = ['zh']
# 英语电台数量
EN_COUNT = 40
# 其他语种各取数量
OTHER_COUNT = 20

# 慢速阈值（毫秒）：延迟超过此值视为慢速电台，不进入备用电台列表。
# 与 server/check_builtin_stations.py 的延迟分级一致：ok(<=800) warn(800~3000) fail(>3000)。
SLOW_THRESHOLD_MS = 3000

# 统一查询列（SELECT 子句，避免两处 SELECT 列表重复）
_STATION_COLS = (
    "id, station_uuid, name, url, url_resolved, homepage, favicon, "
    "country, countrycode, state, language, languagecodes, "
    "tags, codec, bitrate, hls, votes, "
    "heat AS clickcount, delay_ms, stream_type, lastcheckok, lastchecktime, "
    "audio_type, audio_speech_rate"
)


def get_top_languages(cur, exclude_patterns=ENGLISH_PATTERNS):
    """获取热度总和最高的 N 个非英语语种（仅筛选单语言电台，排除多语言混标）"""
    cur.execute("""
        SELECT
            languagecodes,
            SUM(heat) as total_clicks,
            COUNT(*) as station_count
        FROM stations
        WHERE heat > 0
          AND languagecodes != ''
          AND languagecodes IS NOT NULL
          AND languagecodes NOT LIKE '%%,%%'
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
        non_en.append(r)

    # 取前 N 个
    top = non_en[:TOP_LANG_COUNT]
    logger.info("热门语种(top %d): %s", len(top),
                [(r['languagecodes'], r['total_clicks'], r['station_count']) for r in top])
    return top


def fetch_stations_by_language(cur, languagecodes, limit):
    """按 languagecodes 查询热度最高的电台（仅筛选单语言电台）。

    两段式取数，确保进入备用电台列表的都是「在线且不太慢」的电台：
      1) 优先「在线 + 高速」：lastcheckok=true 且 0<delay_ms<=阈值，按 heat 降序、延迟升序；
      2) 若不足，用「在线但未测/偏慢」补足（仍 lastcheckok=true），按延迟升序、heat 降序。
    离线(lastcheckok=false)与慢速(delay_ms>阈值)电台被剔除；is_active 不再作为过滤条件，
    历史流被巡检下线但 lastcheckok 仍为 true 的台继续保留，热度统一走 heat。
    """
    cur.execute(f"""
        SELECT {_STATION_COLS}
        FROM stations
        WHERE heat > 0
          AND languagecodes NOT LIKE '%%,%%'
          AND languagecodes = %s
          AND lastcheckok = true
          AND delay_ms > 0 AND delay_ms <= %s
        ORDER BY heat DESC, delay_ms ASC
        LIMIT %s
    """, (languagecodes, SLOW_THRESHOLD_MS, limit))
    rows = cur.fetchall()
    if len(rows) >= limit:
        return rows
    have = [r["id"] for r in rows] or [-1]
    cur.execute(f"""
        SELECT {_STATION_COLS}
        FROM stations
        WHERE heat > 0
          AND languagecodes NOT LIKE '%%,%%'
          AND languagecodes = %s
          AND lastcheckok = true
          AND id != ALL(%s)
          AND (delay_ms IS NULL OR delay_ms = 0 OR delay_ms > %s)
        ORDER BY (CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END) ASC, heat DESC
        LIMIT %s
    """, (languagecodes, have, SLOW_THRESHOLD_MS, limit - len(rows)))
    rows.extend(cur.fetchall())
    return rows


def fetch_english_stations(cur, limit):
    """获取英语热度前 limit 的电台（仅筛选纯英语电台，排除多语言混标）。

    两段式取数同 fetch_stations_by_language：优先在线高速，不足再用在线未测/偏慢补足；
    同样保留 is_active=false 的历史台，热度走 heat。
    """
    en_cond = (
        "languagecodes = 'en' OR languagecodes ILIKE 'en-us' "
        "OR languagecodes ILIKE 'en-gb' OR languagecodes ILIKE 'english'"
    )
    cur.execute(f"""
        SELECT {_STATION_COLS}
        FROM stations
        WHERE heat > 0
          AND languagecodes NOT LIKE '%%,%%'
          AND ({en_cond})
          AND lastcheckok = true
          AND delay_ms > 0 AND delay_ms <= %s
        ORDER BY heat DESC, delay_ms ASC
        LIMIT %s
    """, (SLOW_THRESHOLD_MS, limit))
    rows = cur.fetchall()
    if len(rows) >= limit:
        return rows
    have = [r["id"] for r in rows] or [-1]
    cur.execute(f"""
        SELECT {_STATION_COLS}
        FROM stations
        WHERE heat > 0
          AND languagecodes NOT LIKE '%%,%%'
          AND ({en_cond})
          AND lastcheckok = true
          AND id != ALL(%s)
          AND (delay_ms IS NULL OR delay_ms = 0 OR delay_ms > %s)
        ORDER BY (CASE WHEN delay_ms > 0 THEN delay_ms ELSE 999999 END) ASC, heat DESC
        LIMIT %s
    """, (have, SLOW_THRESHOLD_MS, limit - len(rows)))
    rows.extend(cur.fetchall())
    return rows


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
            en_stations = fetch_english_stations(cur, EN_COUNT)
            logger.info("英语电台: 获取 %d 个", len(en_stations))

            # 2. 热门语种 + 强制加入的固定语种
            top_langs = get_top_languages(cur)
            # 收集已有语种集合
            existing = {lang['languagecodes'] for lang in top_langs}
            # 将强制语种加入（如有重复自动跳过）
            all_lang_codes = [lang['languagecodes'] for lang in top_langs] + [
                lc for lc in FORCED_LANGUAGES if lc not in existing
            ]
            other_stations = []
            lang_info = []
            for lc in all_lang_codes:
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