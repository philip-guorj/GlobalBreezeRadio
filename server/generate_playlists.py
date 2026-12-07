#!/usr/bin/env python3
"""
generate_playlists.py — 智能歌单生成

按时段生成场景歌单，每个场景 Top 30 电台。
依赖: compute_quality_score.py 产出的 quality_score

热度口径（2026-12-07）：输出 heat（= clickcount 外部基线 + local_clicks 本站会话）
并别名成 clickcount，与线上各栏目一致；is_active 不再作为过滤条件，
历史流被巡检下线但仍有 heat 的台保留（用户 2026-12-07 指定）。

输出: /var/www/breezeradio/static/playlists.json

用法:
  python3 generate_playlists.py              # 全量生成
  python3 generate_playlists.py --dry-run    # 仅预览
"""

import argparse
import json
import logging
import math
import re
import sys
from datetime import datetime
from pathlib import Path

import psycopg2
import psycopg2.extras
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

STATIC_DIR = Path('/var/www/breezeradio/static')
OUTPUT = STATIC_DIR / 'playlists.json'

# 场景定义: (key, 中文名, 时段, SQL 筛选条件)
# 时间表（每日全天覆盖，含凌晨）：
#   工作日: morning 5-9 / light 9-11 / noon 11-13 / afternoon 13-17 /
#           commute 17-18 / evening 18-22 / night 22-4
#   周末(法定假日同周末): weekend_morning 5-10 / weekend_noon 10-13 /
#           weekend_afternoon 13-18 / evening 18-22 / night 22-4
SCENES = [
    ('morning', '🌅 晨间唤醒', '5:00-9:00', {
        'require_online': True,
        'max_delay_ms': 2000,
        'prefer_types': ['speech', 'mixed'],
        'prefer_tags': ['news', 'talk', 'morning', 'public radio', 'npr', 'bbc',
                        'cnn', 'information', 'talk show', 'current affairs',
                        '新闻', '早间', '资讯', '脱口秀'],
        'exclude_tags': ['metal', 'hard rock', 'death', 'ambient', 'sleep'],
        'min_bitrate': 64,
        'prefer_codec': ['mp3', 'aac'],
        'description': '晨间新闻、谈话类节目，帮助你精神饱满地开始新的一天',
    }),
    ('light', '🍃 上午轻语', '9:00-11:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['ambient', 'classical', 'instrumental', 'lounge', 'piano',
                        'chill', 'study', 'focus', 'guitar', 'acoustic',
                        '纯音乐', '轻音乐', '古典', '钢琴', '氛围'],
        'exclude_tags': ['talk', 'news', 'sports', 'metal', 'hard', 'dance'],
        'min_bitrate': 96,
        'prefer_codec': ['aac', 'mp3'],
        'description': '轻音乐与钢琴，温和陪伴上午的专注时光',
    }),
    ('noon', '🌞 午间时光', '11:00-13:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['pop', 'jazz', 'soul', 'funk', 'lounge', 'world', 'latin',
                        'easy', '轻快', '流行', '爵士', '世界音乐'],
        'exclude_tags': ['talk', 'news', 'metal', 'hard', 'death'],
        'min_bitrate': 96,
        'prefer_codec': ['aac', 'mp3'],
        'description': '轻松流行与爵士，午间用餐时的愉悦背景',
    }),
    ('afternoon', '🛋 下午陪伴', '13:00-17:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['ambient', 'jazz', 'classical', 'instrumental', 'lounge',
                        'chill', 'study', 'focus', 'piano', 'electronic',
                        '氛围', '爵士', '古典', '纯音乐', '轻音乐'],
        'exclude_tags': ['talk', 'news', 'sports', 'metal', 'hard'],
        'min_bitrate': 128,
        'prefer_codec': ['aac', 'mp3'],
        'description': '轻音乐、氛围音乐，安静陪伴你的下午时光',
    }),
    ('commute', '🚶 傍晚回家', '17:00-18:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['pop', 'rock', 'indie', 'alternative', 'soul', 'funk',
                        'world', '流行', '摇滚', '活力'],
        'exclude_tags': ['talk', 'news', 'metal', 'death'],
        'min_bitrate': 128,
        'prefer_codec': ['aac', 'mp3'],
        'description': '活力流行乐，归途路上赶走一天的疲惫',
    }),
    ('evening', '🎵 晚间放松', '18:00-22:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['pop', 'rock', 'soul', 'r&b', 'funk', 'world',
                        'latin', 'reggae', 'indie', 'alternative',
                        '流行', '摇滚', '世界音乐'],
        'exclude_tags': [],
        'min_bitrate': 128,
        'prefer_codec': ['aac', 'mp3'],
        'description': '流行、世界音乐，放松身心享受夜晚',
    }),
    ('night', '🌙 睡前放松', '22:00-4:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music'],
        'prefer_tags': ['classical', 'ambient', 'meditation', 'nature',
                        'rain', 'piano', 'guitar', 'jazz', 'slow',
                        '古典', '冥想', '自然', '雨声'],
        'exclude_tags': ['talk', 'news', 'rock', 'metal', 'dance', 'electronic',
                         'hard', 'sports', 'sleep'],
        'min_bitrate': 64,
        'prefer_codec': ['aac', 'mp3', 'opus'],
        'description': '古典、氛围、自然声，助你安然入眠',
    }),
    # 周末场景（法定假日同周末时间表）
    ('weekend_morning', '😴 周末赖床', '5:00-10:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['chill', 'lounge', 'ambient', 'jazz', 'classical', 'piano',
                        'easy', 'slow', 'soft', 'relax', 'smooth',
                        '轻音乐', '舒缓', '爵士', '古典', '放松'],
        'exclude_tags': ['talk', 'news', 'metal', 'hard', 'sports', 'death'],
        'min_bitrate': 64,
        'prefer_codec': ['aac', 'mp3'],
        'description': '睡到自然醒，用轻柔的音乐开启慵懒的周末早晨',
    }),
    ('weekend_noon', '🎈 周末午间', '10:00-13:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['pop', 'soul', 'funk', 'jazz', 'lounge', 'world',
                        'latin', 'easy', '轻快', '流行', '爵士', '世界音乐'],
        'exclude_tags': ['talk', 'news', 'metal', 'hard', 'death'],
        'min_bitrate': 96,
        'prefer_codec': ['aac', 'mp3'],
        'description': '轻快音乐，享受惬意的周末午间',
    }),
    ('weekend_afternoon', '🎉 周末休闲', '13:00-18:00', {
        'require_online': True,
        'max_delay_ms': 3000,
        'prefer_types': ['music', 'mixed'],
        'prefer_tags': ['pop', 'rock', 'soul', 'funk', 'world', 'reggae',
                        'latin', 'indie', 'alternative', 'dance',
                        '流行', '摇滚', '世界音乐', '假日'],
        'exclude_tags': ['talk', 'news', 'metal', 'hard', 'death'],
        'min_bitrate': 128,
        'prefer_codec': ['aac', 'mp3'],
        'description': '周末愉快！流行、世界音乐，放松心情享受假日',
    }),
]

LABELS_EN = {
    'morning': '🌅 Morning Wake-up',
    'light': '🍃 Morning Whisper',
    'noon': '🌞 Noon Break',
    'afternoon': '🛋 Afternoon Company',
    'commute': '🚶 Commute Home',
    'evening': '🎵 Evening Relax',
    'night': '🌙 Night Listening',
    'weekend_morning': '😴 Weekend Lie-in',
    'weekend_noon': '🎈 Weekend Noon',
    'weekend_afternoon': '🎉 Weekend Relax',
}


LIMIT = 50
FETCH_MULTIPLIER = 8  # 拉取 400 候选，给语言多样性留空间


def normalize_name(name):
    """规范化电台名称，去除码率/编码/音质后缀，用于识别同名不同流的电台"""
    if not name:
        return ''
    n = name.lower().strip()
    # 去掉括号及括号内一切内容: (128k), (aac), (HQ), (NEW STREAM), [AAC] 等
    n = re.sub(r'\([^)]*\)', '', n)
    n = re.sub(r'\[[^\]]*\]', '', n)
    # 去掉常见的数字/编码后缀: - 128k,  320kbps, @64,  HD, HQ
    n = re.sub(r'[-–—@]\s*\d+\s*k(?:bps)?', '', n, flags=re.I)
    n = re.sub(r'\s*[•·\-–—]\s*(?:hd|hq|lq|aac|mp3|opus|hls)\s*', ' ', n, flags=re.I)
    n = re.sub(r'\s+', ' ', n).strip().rstrip('.')
    return n


def dedup_by_name(stations, sort_key='_sort'):
    """对同名/近似名的电台去重，每组只保留质量最高的一个"""
    groups = {}
    for s in stations:
        key = normalize_name(s['name'])
        if key not in groups or s.get(sort_key, 0) > groups[key].get(sort_key, 0):
            groups[key] = s
    return list(groups.values())


def build_where(s, cur):
    """根据场景配置构建 SQL WHERE 条件"""
    clauses = ["s.quality_score IS NOT NULL", "s.quality_score >= 25", "s.url_resolved IS NOT NULL AND s.url_resolved != ''"]
    params = []

    if s['require_online']:
        clauses.append("s.lastcheckok = true")
        clauses.append("s.delay_ms IS NOT NULL AND s.delay_ms <= %s")
        params.append(s['max_delay_ms'])

    if s.get('min_bitrate'):
        clauses.append("s.bitrate IS NOT NULL AND s.bitrate >= %s")
        params.append(s['min_bitrate'])

    # audio_type 过滤：只允许新闻/谈话/综合类型
    type_clauses = []
    for t in s.get('prefer_types', []):
        type_clauses.append("s.audio_type ILIKE %s")
        params.append(f'%{t}%')
    if type_clauses:
        clauses.append(f"({' OR '.join(type_clauses)})")

    return ' AND '.join(clauses), params


def score_tag_match(tags, prefer_tags, exclude_tags):
    """给电台的标签匹配度打分"""
    if not tags:
        return 0
    tags_lower = tags.lower()
    score = 0
    for pt in prefer_tags:
        if pt.lower() in tags_lower:
            score += 10
    for et in exclude_tags:
        if et.lower() in tags_lower:
            score -= 20
    return score


def main():
    parser = argparse.ArgumentParser(description='生成场景歌单')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    args = parser.parse_args()

    STATIC_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_conn()
    playlists = []

    try:
        for key, label, slot_desc, config in SCENES:
            where, params = build_where(config, conn.cursor())
            sql = f"""
                SELECT s.id, s.name, s.url, s.url_resolved, s.favicon,
                       s.country, s.countrycode, s.language, s.tags, s.audio_type,
                       s.bitrate, s.codec, s.delay_ms, s.quality_score, s.heat AS clickcount
                FROM stations s
                WHERE {where}
                ORDER BY s.heat DESC NULLS LAST, s.quality_score DESC
                LIMIT {LIMIT * FETCH_MULTIPLIER}
            """
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(sql, params)
                candidates = cur.fetchall()

            # 按 heat + tag_match 综合排序（heat 为第一权重；此处 clickcount 已是 heat 别名）
            for c in candidates:
                tag_score = score_tag_match(c['tags'], config['prefer_tags'], config['exclude_tags'])
                # heat 取对数压缩范围，与 quality_score 叠加
                click_score = math.log1p(c.get('clickcount') or 0) * 5
                c['_sort'] = click_score + (c['quality_score'] or 0) + max(tag_score, 0)

            candidates.sort(key=lambda x: x['_sort'], reverse=True)

            # 第一步：对候选去重（同名不同流只留质量最高的）
            deduped = dedup_by_name(candidates)
            logger.info(f"[{key}] 去重前 {len(candidates)} 个，去重后 {len(deduped)} 个")

            # Step 2: de-dup preserve quality order
            used_names = set()
            final = []
            for c in deduped:
                norm = normalize_name(c['name'])
                if norm not in used_names:
                    final.append(c)
                    used_names.add(norm)
                if len(final) >= LIMIT * 2:
                    break

            # Step 3: Country diversity (max 40% same country)
            country_count = {}
            country_filtered = []
            for c in final:
                cc = c['country'] or 'Unknown'
                if country_count.get(cc, 0) < max(1, int(LIMIT * 0.4)):
                    country_filtered.append(c)
                    country_count[cc] = country_count.get(cc, 0) + 1
            for c in final:
                if c not in country_filtered and len(country_filtered) < LIMIT * 2:
                    country_filtered.append(c)
            final = country_filtered[:LIMIT * 2]

            # Step 4: Language diversity EN=10 ZH=5 FR=5 ES=5 rest fill
            matchers = [('english', 10, lambda l: 'english' in l and 'american' not in l),
                        ('chinese', 5, lambda l: any(x in l for x in ['chinese','mandarin','cantonese'])),
                        ('french', 5, lambda l: 'french' in l),
                        ('spanish', 5, lambda l: any(x in l for x in ['spanish','castellano']))]
            selected = []
            seen_ids = set()
            for lang_name, target, matcher in matchers:
                count = 0
                for c in final:
                    if count >= target or len(selected) >= LIMIT: break
                    cid = str(c.get('id',''))
                    if cid in seen_ids: continue
                    lang = (c.get('language') or '').lower()
                    if matcher(lang):
                        selected.append(c)
                        seen_ids.add(cid)
                        count += 1
                logger.info(f'  [{key}] {lang_name}: {count}')
            # Fill remaining with other languages
            for c in final:
                if len(selected) >= LIMIT: break
                cid = str(c.get('id',''))
                if cid not in seen_ids:
                    selected.append(c)
                    seen_ids.add(cid)
            selected.sort(key=lambda x: x['_sort'], reverse=True)
            final = selected[:LIMIT]

            stations_out = []
            for c in final:
                stations_out.append({
                    'id': c['id'],
                    'name': c['name'],
                    'url': c['url'],
                    'url_resolved': c['url_resolved'],
                    'favicon': c['favicon'],
                    'country': c['country'],
                    'countrycode': c['countrycode'],
                    'language': c['language'],
                    'tags': c['tags'],
                    'audio_type': c['audio_type'],
                    'bitrate': c['bitrate'],
                    'codec': c['codec'],
                    'delay_ms': c['delay_ms'],
                    'quality_score': round(c['quality_score'], 1) if c['quality_score'] else None,
                })

            playlists.append({
                'key': key,
                'label': label,
                'label_en': LABELS_EN.get(key, label),
                'slot': slot_desc,
                'description': config['description'],
                'count': len(stations_out),
                'stations': stations_out,
            })
            logger.info(f"[{key}] {label}: {len(stations_out)}/{len(candidates)} 个电台")

        output = {
            'updated_at': datetime.now().strftime('%Y-%m-%dT%H:%M:%S'),
            'count': len(playlists),
            'playlists': playlists,
        }

        if args.dry_run:
            for pl in playlists:
                print(f"\n{'='*40}")
                print(f"{pl['label']} ({pl['slot']}) — {pl['count']} 个电台")
                for st in pl['stations'][:5]:
                    print(f"  · {st['name']} [{st['country']}] ⭐{st.get('quality_score', '?')} ⏱{st.get('delay_ms', '?')}ms")
                if pl['count'] > 5:
                    print(f"  ... 还有 {pl['count']-5} 个")
        else:
            OUTPUT.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding='utf-8')
            logger.info(f"歌单已写入 {OUTPUT} ({OUTPUT.stat().st_size} bytes)")

    finally:
        conn.close()


if __name__ == '__main__':
    main()
