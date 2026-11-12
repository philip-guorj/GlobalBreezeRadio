#!/usr/bin/env python3
"""
compute_quality_score.py — 电台质量评分

为每个电台计算 quality_score (0-100)，综合评定电台品质。
评分因子：
  - 在线状态 30% (lastcheckok + 延迟)
  - 技术质量 25% (bitrate + codec)
  - 用户热度 20% (clickcount + 收听时长)
  - 内容丰富 15% (tags / audio_type / favicon 完整度)
  - 音质指标 10% (loudness_db 标准范围)

用法:
  python3 compute_quality_score.py              # 全量
  python3 compute_quality_score.py --top 500     # 只计算 Top 500 活跃电台
"""

import argparse
import logging
import sys
from datetime import datetime

import psycopg2
import psycopg2.extras
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

# ---- 各因子权重 ----
W_ONLINE   = 0.30   # 在线 + 延迟
W_TECH     = 0.25   # bitrate + codec
W_POPULAR  = 0.20   # 用户热度
W_RICHNESS = 0.15   # 内容完整度
W_LOUDNESS = 0.10   # 响度质量


def score_online(lastcheckok, delay_ms):
    """在线状态评分 (0-100)。延迟由阈值段打分，慢于 3s 开始明显降权。"""
    if not lastcheckok:
        return 0
    base = 70
    if delay_ms is not None and delay_ms > 0:
        if delay_ms <= 300:
            base = 100
        elif delay_ms <= 800:
            base = 90
        elif delay_ms <= 1500:
            base = 80
        elif delay_ms <= 3000:
            base = 60
        else:
            base = 40
    return base


# ── slow tag / 降权阈值（与前端共用，避免前后口径不一致）──────────
SLOW_DELAY_TAG_MS = 3000      # 标记为"慢"的阈值；超过即触发 tag 与降权
SLOW_PENALTY_SLOW = 4         # 1500~3000ms
SLOW_PENALTY_VERY = 9         # >3000ms


def slow_penalty(delay_ms):
    """延迟导致的额外品质损失。"""
    if not delay_ms or delay_ms <= 0:
        return 0
    if delay_ms <= 1500:
        return 0
    if delay_ms <= SLOW_DELAY_TAG_MS:
        return SLOW_PENALTY_SLOW
    return SLOW_PENALTY_VERY


def score_tech(bitrate, codec):
    """技术质量评分 (0-100)"""
    s = 0
    # Bitrate
    if bitrate is not None:
        if bitrate >= 256:
            s += 60
        elif bitrate >= 192:
            s += 55
        elif bitrate >= 128:
            s += 45
        elif bitrate >= 64:
            s += 30
        else:
            s += 15
    else:
        s += 20  # 未知码率给个基础分
    # Codec
    if codec:
        c = codec.lower()
        if 'aac' in c:
            s += 40
        elif 'mp3' in c:
            s += 35
        elif 'ogg' in c or 'vorbis' in c:
            s += 30
        elif 'flac' in c or 'wav' in c:
            s += 40
        elif 'opus' in c:
            s += 38
        else:
            s += 25
    else:
        s += 20
    return min(s, 100)


def score_popular(clickcount, total_duration, max_click, max_duration):
    """用户热度评分 (0-100)，基于相对排名"""
    s = 0
    if max_click > 0 and clickcount is not None:
        s += 50 * (clickcount / max_click)
    if max_duration > 0 and total_duration is not None:
        s += 50 * min(total_duration / max_duration, 1.0)
    return s


def score_richness(tags, audio_type, favicon):
    """内容完整度评分 (0-100)"""
    s = 0
    if tags and len(tags.strip()) > 0:
        s += 35
    if audio_type and len(audio_type.strip()) > 0:
        s += 35
    if favicon and favicon.startswith('http'):
        s += 30
    return s


def score_loudness(loudness_db):
    """响度评分 (0-100)"""
    if loudness_db is None:
        return 50  # 未知响度
    # 标准范围 -23 ~ -14 LUFS
    if -20 <= loudness_db <= -16:
        return 100
    elif -23 <= loudness_db <= -14:
        return 85
    elif -26 <= loudness_db <= -11:
        return 60
    elif -30 <= loudness_db <= -8:
        return 40
    else:
        return 20


def main():
    parser = argparse.ArgumentParser(description='计算电台质量评分')
    parser.add_argument('--top', type=int, default=0, help='只计算 Top N 活跃电台')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    args = parser.parse_args()

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 获取收听时长统计（近 7 天）
            cur.execute("""
                SELECT station_id, SUM(duration) AS total_duration
                FROM (
                    SELECT station_id, duration FROM listening_anon_log
                    WHERE played_at > NOW() - INTERVAL '7 days'
                    UNION ALL
                    SELECT station_id, duration FROM user_history
                    WHERE played_at > NOW() - INTERVAL '7 days'
                ) d
                WHERE station_id IS NOT NULL
                GROUP BY station_id
            """)
            dur_map = {r['station_id']: r['total_duration'] or 0 for r in cur.fetchall()}

            # 获取最大 clickcount 和 max_duration 用于归一化
            cur.execute("SELECT MAX(clickcount) AS mc, MAX(delay_ms) AS md FROM stations")
            row = cur.fetchone()
            max_click = row['mc'] or 1

            cur.execute("""
                SELECT id, lastcheckok, delay_ms, bitrate, codec,
                       clickcount, tags, audio_type, favicon, loudness_db
                FROM stations WHERE is_active = true
                ORDER BY clickcount DESC
            """)
            all_rows = cur.fetchall()
            logger.info(f"共 {len(all_rows)} 个活跃电台")

            rows = all_rows[:args.top] if args.top > 0 else all_rows
            max_duration = max(dur_map.values()) if dur_map else 1

            updated = 0
            for r in rows:
                sid = r['id']
                s_on = score_online(r['lastcheckok'], r['delay_ms'])
                s_tech = score_tech(r['bitrate'], r['codec'])
                s_pop = score_popular(r['clickcount'], dur_map.get(sid, 0), max_click, max_duration)
                s_rich = score_richness(r['tags'], r['audio_type'], r['favicon'])
                s_loud = score_loudness(r['loudness_db'])

                total = (s_on * W_ONLINE + s_tech * W_TECH +
                         s_pop * W_POPULAR + s_rich * W_RICHNESS +
                         s_loud * W_LOUDNESS)
                total = round(max(0.0, min(100.0, total - slow_penalty(r['delay_ms']))), 1)

                if args.dry_run:
                    if updated < 5:
                        logger.info(f"  ID={sid} score={total}  (on={s_on} tech={s_tech} pop={s_pop:.0f} rich={s_rich} loud={s_loud})")
                else:
                    cur.execute(
                        "UPDATE stations SET quality_score = %s, quality_updated_at = NOW() WHERE id = %s",
                        (total, sid)
                    )
                updated += 1

            if not args.dry_run:
                conn.commit()
                logger.info(f"已更新 {updated} 个电台的质量评分")
            else:
                logger.info(f"预览 {updated} 个电台 (dry-run)")

    finally:
        conn.close()


if __name__ == '__main__':
    main()
