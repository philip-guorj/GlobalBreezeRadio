#!/usr/bin/env python3
"""
generate_discovery.py — 生成发现频道数据 (discovery_data.js)
每日由 cron 调用，按话题组分类非 news/music 电台
依赖: analyze_audio_content.py 的 audio_type 数据
"""

import json
import logging
import re
from datetime import datetime
from pathlib import Path

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

from db_config import get_conn

WWW_DIR = Path('/var/www/breezeradio')

# 主题组定义 (按展示顺序)
TOPIC_GROUPS = [
    ('news',           '📰 新闻',    ['news', 'breaking', 'headline', 'cnn', 'bbc news', 'npr']),
    ('talk',           '🗣️ 谈话',    ['talk', 'interview', 'discussion', 'debate',
                                        'morning show', 'radio show', 'call-in']),
    ('music_all',      '🎵 音乐',    ['music', 'song', 'radio music', 'hit', 'top 40']),
    ('economy',        '💹 经济',    ['economy', 'business', 'finance', 'market', 'money',
                                        'stock', 'trade', 'investment', 'financial',
                                        'economic', '华尔街', 'finance and business',
                                        'financial news', 'business news', 'market news',
                                        'money talk', 'invest', 'trading',
                                        '财经', '经济', '金融', '证券', '投资', '商业']),
    ('technology',     '🔬 科技',    ['technology', 'tech', 'computer', 'digital', 'innovation',
                                        'science', 'sci', 'programming']),
    ('culture',        '📚 文化',    ['culture', 'history', 'documentary', 'education',
                                        'college', 'university', 'learning', 'knowledge',
                                        'public radio', 'lecture', 'academic']),
    ('sports',         '⚽ 体育',    ['sports', 'football', 'soccer', 'basketball', 'racing', 'sport',
                                        'espn', 'baseball', 'tennis', 'hockey', 'golf']),
    ('entertainment',  '🎭 娱乐',    ['entertainment', 'comedy', 'variety', 'podcast', 'chat',
                                        'entertain', 'humor', 'storytelling']),
    ('religious',      '🙏 宗教',    ['religious', 'christian', 'gospel', 'islam', 'catholic',
                                        'buddhist', 'worship', 'church', 'spiritual', 'faith',
                                        'sermon', 'bible']),
    ('general',        '🎭 综合',    []),  # 兜底
]

# 标签 → 组映射 (编译正则)
KEYWORD_MAP = []
for gid, gname, keywords in TOPIC_GROUPS:
    if keywords:
        pattern = re.compile('|'.join(re.escape(kw) for kw in keywords), re.IGNORECASE)
        KEYWORD_MAP.append((gid, pattern))
    else:
        KEYWORD_MAP.append((gid, None))  # general 是兜底


def classify_station(tags_text, audio_type):
    """三层分类：标签匹配 → 音频类型 → 综合兜底"""
    text = (tags_text or '').lower()

    # Layer 1: 标签关键词匹配
    for gid, pattern in KEYWORD_MAP:
        if pattern and pattern.search(text):
            return gid

    # Layer 2: 音频类型兜底
    if audio_type == 'speech':
        return 'talk'
    elif audio_type == 'mixed':
        return 'general'

    # Layer 3: 全落空 → general
    return 'general'


def _json_serialize(obj):
    if isinstance(obj, datetime):
        return obj.isoformat().replace('T', ' ')[:19]
    if isinstance(obj, bytes):
        return obj.decode('utf-8', errors='replace')
    raise TypeError(f'Type {type(obj).__name__} not serializable')


def main():
    www = WWW_DIR
    import sys
    if len(sys.argv) > 1:
        p = Path(sys.argv[1])
        if p.is_dir():
            www = p

    output_path = www / 'discovery_data.js'
    www.mkdir(parents=True, exist_ok=True)

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 获取候选电台: 活跃、可连通、低延迟
            cur.execute("""
                SELECT s.id, s.station_uuid, s.name, s.favicon,
                       s.country, s.countrycode, s.language, s.languagecodes,
                       COALESCE(NULLIF(s.tags_enriched,''), s.tags, '') AS display_tags,
                       s.tags, s.tags_enriched,
                       s.codec, s.bitrate, s.delay_ms, s.clickcount,
                       s.url, s.url_resolved, s.audio_type
                FROM stations s
                WHERE s.is_active = true
                  AND s.lastcheckok = true
                  AND s.delay_ms > 0
                  AND s.delay_ms < 5000
                ORDER BY s.delay_ms ASC, s.clickcount DESC
            """)
            rows = cur.fetchall()
            logger.info("候选电台: %d", len(rows))
    finally:
        conn.close()

    # Python 分类
    groups = {gid: [] for gid, _, _ in TOPIC_GROUPS}
    for r in rows:
        tags_text = r[8] or ''  # display_tags (COALESCE tags_enriched → tags)
        audio_type = r[17]       # audio_type
        name = r[2] or ''        # station name
        # 标签 + 站名联合分类（站名含中文关键词也能命中）
        combined = tags_text + ' ' + name
        gid = classify_station(combined, audio_type)

        station = {
            'id': str(r[0]),
            'uuid': str(r[1]) if r[1] else None,
            'name': r[2] or '',
            'favicon': r[3] or '',
            'country': r[4] or '',
            'countrycode': r[5] or '',
            'language': r[6] or '',
            'languagecodes': r[7] or '',
            'tags': r[9] or '',
            'url': r[15] or '',
            'url_resolved': r[16] or '',
            'codec': r[11] or '',
            'bitrate': r[12] or 0,
            'delay_ms': r[13] or 0,
            'clickcount': r[14] or 0,
        }
        groups[gid].append(station)

    # 组装输出 (按组顺序, 每个组最多 24 个, 同一国家不超过 4 个)
    output = {}
    for gid, gname, keywords in TOPIC_GROUPS:
        raw_stations = groups[gid]
        # 多样性过滤：同一国家最多 4 个，取延迟低热度高的
        country_count = {}
        stations = []
        for s in raw_stations:
            cc = s.get('countrycode', '') or ''
            if country_count.get(cc, 0) >= 4:
                continue
            stations.append(s)
            country_count[cc] = country_count.get(cc, 0) + 1
            if len(stations) >= 24:
                break
        # 搜索词 = 中文名(去图标)
        cn_name = re.sub(r'^[^\w]+?\s*', '', gname)
        # 备用搜索关键词 = 前5个英文关键词

        if keywords:
            search_kw = keywords[:5]
        elif gid == 'general' and raw_stations:
            # 综合组：从实际电台标签中提取最常用的英文关键词
            from collections import Counter
            tag_counter = Counter()
            for s in raw_stations[:200]:
                for t in (s.get('tags', '') or '').split(','):
                    t = t.strip().lower()
                    if t and not re.match(r'^[\d\s\.\-]+$', t) and len(t) > 2:
                        tag_counter[t] += 1
            search_kw = [t for t, _ in tag_counter.most_common(8)]
        else:
            search_kw = []
        output[gid] = {
            'name': gname,
            'search': cn_name,
            'search_alt': search_kw,
            'count': len(stations),
            'stations': stations[:24],
        }
        logger.info("  %s: %d 台 (展示前24)", gname, len(stations))

    # 生成 JS 文件
    gen_time = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    js = (
        "/**\n"
        f" * discovery_data.js - 发现频道话题分类数据\n"
        f" * 生成时间: {gen_time}\n"
        " * 分类: 谈话 / 娱乐 / 体育 / 教育·文化 / 宗教 / 科技 / 综合\n"
        " * 依赖: analyze_audio_content.py 的 audio_type\n"
        " */\n"
        f"var DISCOVERY_DATA = {json.dumps(output, ensure_ascii=False, indent=2, default=_json_serialize)};\n"
    )

    output_path.write_text(js, encoding='utf-8')
    size = output_path.stat().st_size
    logger.info("✅ 已生成 %s, %.1f KB", output_path, size / 1024)

    # 同时输出纯 JSON 版本，供 API 使用
    json_path = www / 'discovery_data.json'
    json_path.write_text(json.dumps(output, ensure_ascii=False, default=_json_serialize), encoding='utf-8')
    logger.info("✅ 已生成 %s, %.1f KB", json_path, json_path.stat().st_size / 1024)


if __name__ == '__main__':
    main()
