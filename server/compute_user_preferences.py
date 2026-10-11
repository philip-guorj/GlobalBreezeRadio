#!/usr/bin/env python3
"""
BR 用户音频偏好计算脚本
扫描 user_favorites + user_history，关联 stations.audio_* 字段，
计算每个用户的音频特征偏好，写入 user_preferences 表。

用法:
  python3 compute_user_preferences.py                    # 全量计算
  python3 compute_user_preferences.py --email user@x.com  # 指定用户
  python3 compute_user_preferences.py --dry-run           # 仅预览
  python3 compute_user_preferences.py --min-stations 3    # 最少分析过的电台数
"""

import argparse
import logging
import sys
from datetime import datetime

import psycopg2
import psycopg2.extras

from db_config import get_conn

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("user_prefs")


def compute_preferences(conn, email: str = None, dry_run: bool = False, min_stations: int = 3):
    """
    计算用户音频偏好。
    返回: (processed_users, skipped_users) 数量
    """
    conditions = ["u.email IS NOT NULL", "u.email != ''"]
    params = []
    if email:
        conditions.append("u.email = %s")
        params.append(email)

    where_clause = "WHERE " + " AND ".join(conditions)

    # 获取所有用户及其收听/收藏的电台音频特征
    sql = f"""
        SELECT
            u.email,
            s.audio_type,
            s.audio_energy,
            s.audio_pitch,
            s.audio_speech_ratio,
            s.audio_tempo,
            s.audio_flux
        FROM users u
        JOIN (
            SELECT user_id, station_id FROM user_favorites
            UNION ALL
            SELECT user_id, station_id FROM user_history
        ) uh ON u.id = uh.user_id
        JOIN stations s ON s.id = uh.station_id
        {where_clause}
        AND s.audio_type IS NOT NULL
        AND s.audio_energy IS NOT NULL
    """
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()

    # 按邮箱聚合
    user_data = {}
    for r in rows:
        email_addr = r["email"]
        if email_addr not in user_data:
            user_data[email_addr] = {
                "audio_types": [],
                "energies": [],
                "pitches": [],
                "speech_ratios": [],
                "tempos": [],
                "fluxes": [],
            }
        d = user_data[email_addr]
        if r["audio_type"]:
            d["audio_types"].append(r["audio_type"])
        if r["audio_energy"] is not None:
            d["energies"].append(r["audio_energy"])
        if r["audio_pitch"] is not None:
            d["pitches"].append(r["audio_pitch"])
        if r["audio_speech_ratio"] is not None:
            d["speech_ratios"].append(r["audio_speech_ratio"])
        if r["audio_tempo"] is not None:
            d["tempos"].append(r["audio_tempo"])
        if r["audio_flux"] is not None:
            d["fluxes"].append(r["audio_flux"])

    processed = 0
    skipped = 0

    for email_addr, data in user_data.items():
        station_count = len(data["energies"])

        if station_count < min_stations:
            skipped += 1
            if not dry_run:
                logger.debug(f"  跳过 [{email_addr}]: 仅分析过 {station_count} 个电台 (需要 ≥{min_stations})")
            continue

        # 多数音频类型
        type_counts = {}
        for t in data["audio_types"]:
            type_counts[t] = type_counts.get(t, 0) + 1
        preferred_type = max(type_counts, key=type_counts.get) if type_counts else "mixed"

        # 平均数值
        avg_energy = sum(data["energies"]) / len(data["energies"]) if data["energies"] else 0.5
        avg_pitch = sum(data["pitches"]) / len(data["pitches"]) if data["pitches"] else 2000.0
        avg_speech = sum(data["speech_ratios"]) / len(data["speech_ratios"]) if data["speech_ratios"] else 0.3

        # 特征分类：根据 RMS 方差判断舒缓/激昂
        # 计算 energy 的标准差来描述音量波动
        if len(data["energies"]) >= 3:
            avg_e = avg_energy
            var_e = sum((e - avg_e) ** 2 for e in data["energies"]) / len(data["energies"])
            std_e = var_e ** 0.5
            character = "energetic" if std_e > 0.15 else ("calm" if std_e < 0.05 else "neutral")
        else:
            character = "neutral"

        if dry_run:
            logger.info(
                f"  [{email_addr}] type={preferred_type} "
                f"energy={avg_energy:.3f} pitch={avg_pitch:.0f}Hz "
                f"speech={avg_speech:.2f} char={character} "
                f"stations={station_count}"
            )
            processed += 1
            continue

        # 写入 user_preferences
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO user_preferences
                   (user_email, preferred_audio_type, preferred_energy,
                    preferred_pitch, preferred_speech_ratio,
                    preferred_character, analyzed_stations_count, last_updated)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
                   ON CONFLICT (user_email) DO UPDATE SET
                       preferred_audio_type = EXCLUDED.preferred_audio_type,
                       preferred_energy = EXCLUDED.preferred_energy,
                       preferred_pitch = EXCLUDED.preferred_pitch,
                       preferred_speech_ratio = EXCLUDED.preferred_speech_ratio,
                       preferred_character = EXCLUDED.preferred_character,
                       analyzed_stations_count = EXCLUDED.analyzed_stations_count,
                       last_updated = NOW()""",
                (email_addr, preferred_type, round(avg_energy, 4),
                 round(avg_pitch, 1), round(avg_speech, 4),
                 character, station_count),
            )
        processed += 1

    if not dry_run and processed > 0:
        conn.commit()

    return processed, skipped


def main():
    parser = argparse.ArgumentParser(description="BR 用户音频偏好计算")
    parser.add_argument("--email", type=str, default=None, help="指定用户邮箱（可选）")
    parser.add_argument("--dry-run", action="store_true", help="仅预览不写库")
    parser.add_argument("--min-stations", type=int, default=3,
                        help="最少需要分析过的电台数（默认3）")
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 用户音频偏好计算")
    logger.info(f"  {'[DRY-RUN]' if args.dry_run else ''}"
                f"  最少电台数: {args.min_stations}"
                f"  {'[指定用户: ' + args.email + ']' if args.email else ''}")

    conn = get_conn()
    try:
        processed, skipped = compute_preferences(
            conn, email=args.email, dry_run=args.dry_run,
            min_stations=args.min_stations,
        )
        logger.info(f"完成: {processed} 用户已处理, {skipped} 跳过（数据不足）")
    finally:
        conn.close()

    return 0


if __name__ == "__main__":
    sys.exit(main())
