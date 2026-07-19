#!/usr/bin/env python3
"""
extract_cn_tags.py — 从中文电台站名中提取标签，补全 tags 字段
仅处理 tags 为空或仅含频率号（如 "100.3 fm"）的电台
"""

import logging
import re
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

# 中文关键词 → 英文标签映射（按匹配优先级排序，长词优先）
KEYWORD_MAP = [
    # 教育类
    ('教育', 'education'),
    ('少儿', 'children'),
    # 文化·文艺
    ('文艺', 'culture, entertainment'),
    ('文化', 'culture'),
    ('文学', 'literature'),
    # 经济·财经
    ('财经', 'finance, economy'),
    ('经济', 'economy, business'),
    # 音乐
    ('音乐', 'music'),
    # 新闻
    ('新闻', 'news'),
    # 交通
    ('交通', 'traffic'),
    # 体育
    ('体育', 'sports'),
    # 戏曲
    ('戏曲', 'opera'),
    # 旅游
    ('旅游', 'tourism, travel'),
    # 生活·健康
    ('健康', 'health'),
    ('生活', 'lifestyle'),
    # 娱乐·综艺
    ('综艺', 'entertainment, variety'),
    ('娱乐', 'entertainment'),
    # 故事·评书·相声
    ('故事', 'storytelling'),
    ('评书', 'storytelling'),
    ('小说', 'storytelling'),
    ('相声', 'comedy, crosstalk'),
    # 影视
    ('影视', 'movie, tv'),
    # 经典·怀旧
    ('经典', 'classic, oldies'),
    ('怀旧', 'oldies, classic'),
    # 乡村·对农
    ('乡村', 'country'),
    ('对农', 'agriculture'),
    # 都市
    ('都市', 'urban'),
    # 综合
    ('综合', 'general'),
    # 老年
    ('老年', 'lifestyle'),
    # 信息
    ('信息', 'information'),
]

# 频率噪声模式：仅含数字/点/字母/逗号/空格（如 "100.3", "100.3 fm", "88.8,99.1"）
_FREQ_PATTERN = re.compile(r'^[\d\.,\s\-\/a-z]+$', re.IGNORECASE)


def is_poor_tags(tags_text):
    """判断 tags 是否为空或仅有频率噪声"""
    if not tags_text or not tags_text.strip():
        return True
    text = tags_text.strip()
    # 去掉常见频率后缀后再判断
    if _FREQ_PATTERN.match(text):
        return True
    # 只有 'fm', 'am', 'mhz', 'kbps', 数字等
    words = [w.strip().lower() for w in text.split(',') if w.strip()]
    if not words:
        return True
    noise_words = {'fm', 'am', 'mhz', 'khz', 'kbps', 'hz'}
    meaningful = [w for w in words if w not in noise_words]
    if not meaningful:
        return True
    return False


def extract_tags(name):
    """从站名中提取标签，返回去重排序的英文标签列表"""
    if not name:
        return []
    found = []
    for keyword, eng_tag in KEYWORD_MAP:
        if keyword in name:
            for tag in eng_tag.split(', '):
                if tag not in found:
                    found.append(tag)
    return found


def main():
    conn = get_conn()
    updated = 0
    skipped = 0

    try:
        with conn.cursor() as cur:
            # 读取所有中文电台
            cur.execute("""
                SELECT id, name, tags
                FROM stations
                WHERE is_active = true
                  AND language = 'chinese'
                ORDER BY id
            """)
            rows = cur.fetchall()
            logger.info("中文活跃电台: %d 台", len(rows))

            for sid, name, tags in rows:
                name = name or ''

                # 跳过已有好标签的电台
                if not is_poor_tags(tags):
                    skipped += 1
                    continue

                # 从站名提取标签
                extracted = extract_tags(name)
                if not extracted:
                    continue

                # 合并：保留原有非噪声标签（如有），追加新提取的
                existing_tags = []
                if tags and not is_poor_tags(tags):
                    existing_tags = [t.strip() for t in tags.split(',')]

                merged = list(dict.fromkeys(existing_tags + extracted))  # 去重有序
                new_tags = ', '.join(merged)

                cur.execute(
                    "UPDATE stations SET tags = %s WHERE id = %s",
                    (new_tags, sid)
                )
                updated += 1
                if updated <= 5:
                    logger.info("  [%d] %s → %s", sid, name[:25], new_tags)

            conn.commit()
    finally:
        conn.close()

    logger.info("✅ 完成: 更新 %d 台, 跳过(已有标签) %d 台", updated, skipped)


if __name__ == '__main__':
    main()
