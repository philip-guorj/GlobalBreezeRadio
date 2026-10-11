#!/usr/bin/env python3
"""
BR 数据库迁移 — 为响度标准化添加 gain_db 字段

增益公式: gain_db = round(-13 - loudness_db, 1)
  e.g. loudness_db=-15.4 → gain_db=+2.4dB (放大 1.32x)
       loudness_db=-8.9  → gain_db=-4.1dB (衰减 0.62x)

用法:
  python3 migrate_add_gain.py          # 仅添加字段
  python3 migrate_add_gain.py --dry-run  # 仅输出不执行
"""
import argparse
import logging

import psycopg2
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("migrate_gain")


def column_exists(conn, table, column):
    """检查列是否已存在"""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name=%s AND column_name=%s",
            (table, column),
        )
        return cur.fetchone() is not None


def do_migration(dry_run=False):
    conn = get_conn()
    try:
        # --- Step 1: 检查/添加 gain_db 列 ---
        if column_exists(conn, "stations", "gain_db"):
            logger.info("✅ gain_db 列已存在，跳过 ADD COLUMN")
        else:
            logger.info("添加 gain_db REAL 列...")
            if not dry_run:
                with conn.cursor() as cur:
                    cur.execute("ALTER TABLE stations ADD COLUMN gain_db REAL")
                conn.commit()
                logger.info("✅ gain_db 列添加成功")
            else:
                logger.info("[DRY-RUN] ALTER TABLE stations ADD COLUMN gain_db REAL")

        # --- Step 2: 回填已有 loudness_db 的电台 ---
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM stations WHERE loudness_db IS NOT NULL AND gain_db IS NULL"
            )
            to_fill = cur.fetchone()[0]

        if to_fill == 0:
            logger.info("✅ 所有已有 loudness_db 的电台均已回填 gain_db，无需操作")
        else:
            logger.info(f"回填 {to_fill} 个已有 loudness_db 的电台...")
            if not dry_run:
                with conn.cursor() as cur:
                    cur.execute(
                        """UPDATE stations
                           SET gain_db = ROUND(CAST(-13.0 - loudness_db AS REAL), 1),
                               updated_at = NOW()
                           WHERE loudness_db IS NOT NULL AND gain_db IS NULL"""
                    )
                conn.commit()
                logger.info(f"✅ 已回填 {to_fill} 条 gain_db 数据")
            else:
                logger.info(f"[DRY-RUN] UPDATE {to_fill} 条 gain_db")

        # --- Step 3: 统计 ---
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM stations WHERE gain_db IS NOT NULL")
            has_gain = cur.fetchone()[0]
            cur.execute("SELECT count(*) FROM stations")
            total = cur.fetchone()[0]
        logger.info(f"📊 统计: {has_gain}/{total} 电台有 gain_db 数据 ({has_gain/total*100:.1f}%)")

    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description="BR 数据库迁移 — 添加 gain_db 字段")
    parser.add_argument("--dry-run", action="store_true", help="仅测试不写库")
    args = parser.parse_args()

    logger.info("=" * 50)
    logger.info("BR gain_db 字段迁移")
    logger.info(f"{'  [DRY-RUN]' if args.dry_run else ''}")

    do_migration(dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
