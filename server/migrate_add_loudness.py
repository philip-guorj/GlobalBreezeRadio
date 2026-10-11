#!/usr/bin/env python3
"""
数据库迁移：为 stations 表添加响度字段
支持预分析的电台响度数据，使客户端换台时可直接使用，跳过收敛期

用法: python3 migrate_add_loudness.py
"""

import logging
import sys

from db_config import get_conn

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("migrate")


def main():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 检查 loudness_db 是否已存在
            cur.execute("""
                SELECT column_name FROM information_schema.columns
                WHERE table_name='stations' AND column_name='loudness_db'
            """)
            if cur.fetchone():
                logger.info("loudness_db 字段已存在，跳过")
            else:
                cur.execute("""
                    ALTER TABLE stations
                    ADD COLUMN loudness_db REAL DEFAULT NULL,
                    ADD COLUMN loudness_measured_at TIMESTAMP DEFAULT NULL
                """)
                logger.info("✅ 已添加 loudness_db / loudness_measured_at 字段")

        conn.commit()
        logger.info("迁移完成")
        return 0
    except Exception as e:
        logger.error(f"迁移失败: {e}")
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
