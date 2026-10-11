#!/usr/bin/env python3
"""
dedup_stations_by_quality.py — 基于质量评分的电台去重
逻辑：如果 name 和 url 相同，则仅保留 quality_score 最高的一项。
"""

import argparse
import logging
import psycopg2
import psycopg2.extras
from db_config import get_conn

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

def main():
    parser = argparse.ArgumentParser(description='基于质量评分去重电台')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不执行实际更新')
    args = parser.parse_args()

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 1. 查找所有具有重复 (name, url) 的电台
            # 仅考虑活跃电台
            logger.info("正在扫描重复电台...")
            cur.execute("""
                SELECT name, url 
                FROM stations 
                WHERE is_active = true 
                GROUP BY name, url 
                HAVING COUNT(*) > 1
            """)
            duplicates = cur.fetchall()
            
            if not duplicates:
                logger.info("未发现重复的 (name, url) 组合。")
                return

            logger.info(f"发现 {len(duplicates)} 组重复电台。")

            total_to_deactivate = 0
            
            for dup in duplicates:
                name = dup['name']
                url = dup['url']
                
                # 2. 获取该组内所有电台的详细信息，按质量评分降序排列
                # 评分相同则按 ID 升序（保留最早录入的）
                cur.execute("""
                    SELECT id, quality_score, favicon 
                    FROM stations 
                    WHERE name = %s AND url = %s AND is_active = true
                    ORDER BY quality_score DESC NULLS LAST, id ASC
                """, (name, url))
                
                rows = cur.fetchall()
                if not rows:
                    continue
                
                # 保留第一项 (最高分)
                keep_station = rows[0]
                drop_stations = rows[1:]
                
                logger.info(f"组 [{name} | {url}]:")
                logger.info(f"  KEEP: ID={keep_station['id']} Score={keep_station['quality_score']}")
                
                for drop in drop_stations:
                    logger.info(f"  DROP: ID={drop['id']} Score={drop['quality_score']}")
                    if not args.dry_run:
                        cur.execute(
                            "UPDATE stations SET is_active = false WHERE id = %s",
                            (drop['id'],)
                        )
                    total_to_deactivate += 1

            if not args.dry_run:
                conn.commit()
                logger.info(f"清理完成。共将 {total_to_deactivate} 个重复电台标记为不活跃。")
            else:
                logger.info(f"预览完成。如果执行，将标记 {total_to_deactivate} 个电台为不活跃。")

    except Exception as e:
        logger.error(f"执行出错: {e}")
        conn.rollback()
    finally:
        conn.close()

if __name__ == '__main__':
    main()
