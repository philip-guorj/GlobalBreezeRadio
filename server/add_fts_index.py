"""
P1: PostgreSQL FTS 全文搜索索引
==============================
为 stations 表添加 tsvector 列 + GIN 索引，加速全文搜索并支持按相关性排序。

使用方式:
    python server/add_fts_index.py

效果:
    - 添加 search_vector tsvector 列
    - 创建 GIN 索引 idx_stations_search
    - 填入现有数据（name + tags_enriched/tags + country + language）
    - 创建触发器保持自动更新
"""

import argparse
import logging
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from db_config import get_conn

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("add_fts_index")


def add_fts_index(dry_run: bool = False):
    conn = get_conn()
    try:
        cur = conn.cursor()

        # 1. 检查列是否已存在
        cur.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_name='stations' AND column_name='search_vector'
        """)
        col_exists = cur.fetchone() is not None

        if not col_exists:
            logger.info("添加 search_vector tsvector 列...")
            if not dry_run:
                cur.execute("ALTER TABLE stations ADD COLUMN search_vector tsvector")
                conn.commit()
                logger.info("  ✅ search_vector 列已添加")
        else:
            logger.info("  search_vector 列已存在")

        # 2. 填入现有数据的向量
        logger.info("更新 search_vector 数据（这可能需要几秒）...")
        if not dry_run:
            cur.execute("""
                UPDATE stations SET search_vector =
                    to_tsvector('english',
                        COALESCE(name, '') || ' ' ||
                        COALESCE(NULLIF(tags_enriched,''), tags, '') || ' ' ||
                        COALESCE(country, '') || ' ' ||
                        COALESCE(language, '')
                    )
            """)
            conn.commit()
            logger.info(f"  ✅ 已更新 {cur.rowcount} 条记录")

        # 3. 创建 GIN 索引
        cur.execute("""
            SELECT indexname FROM pg_indexes
            WHERE tablename='stations' AND indexname='idx_stations_search'
        """)
        idx_exists = cur.fetchone() is not None

        if not idx_exists:
            logger.info("创建 GIN 索引 idx_stations_search...")
            if not dry_run:
                cur.execute("""
                    CREATE INDEX idx_stations_search ON stations USING GIN(search_vector)
                """)
                conn.commit()
                logger.info("  ✅ GIN 索引已创建")
        else:
            logger.info("  idx_stations_search 索引已存在")

        # 4. 创建触发器，保持自动更新
        cur.execute("""
            SELECT tgname FROM pg_trigger
            WHERE tgrelid='stations'::regclass AND tgname='trg_stations_search_update'
        """)
        trig_exists = cur.fetchone() is not None

        if not trig_exists:
            logger.info("创建自动更新触发器...")
            if not dry_run:
                # 先创建触发器函数
                cur.execute("""
                    CREATE OR REPLACE FUNCTION fn_stations_search_update()
                    RETURNS trigger AS $$
                    BEGIN
                        NEW.search_vector := to_tsvector('english',
                            COALESCE(NEW.name, '') || ' ' ||
                            COALESCE(NULLIF(NEW.tags_enriched,''), NEW.tags, '') || ' ' ||
                            COALESCE(NEW.country, '') || ' ' ||
                            COALESCE(NEW.language, '')
                        );
                        RETURN NEW;
                    END;
                    $$ LANGUAGE plpgsql
                """)
                cur.execute("""
                    CREATE TRIGGER trg_stations_search_update
                    BEFORE INSERT OR UPDATE OF name, tags_enriched, tags, country, language
                    ON stations
                    FOR EACH ROW
                    EXECUTE FUNCTION fn_stations_search_update()
                """)
                conn.commit()
                logger.info("  ✅ 自动更新触发器已创建")
        else:
            logger.info("  自动更新触发器已存在")

        cur.close()
        logger.info("\n  P1 FTS 索引部署完成！")

        if dry_run:
            logger.info("  (dry-run 模式，未实际执行任何改动)")

    except Exception as e:
        logger.error(f"错误: {e}")
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="添加 Postgres FTS 全文搜索索引 (P1)")
    parser.add_argument("--dry-run", action="store_true", help="仅检查，不执行改动")
    args = parser.parse_args()

    print("=" * 50)
    print("P1: PostgreSQL FTS 全文搜索索引")
    print("=" * 50)

    add_fts_index(dry_run=args.dry_run)
