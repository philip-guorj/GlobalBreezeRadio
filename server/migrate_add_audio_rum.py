#!/usr/bin/env python3
"""
数据库迁移：补环（RUM → 服务端最快出口）

1) 新建 audio_rum 表：接收 Web/App 客户端上报的「每个源站 host × 每个出口 的 TTFB」。
   exit 取值对齐 proxy-config.js 的统一出口链：
       0=源站直连(https)  1=主代理(腾讯)  2=CF Worker  3=源站明文(http)
2) stations 表新增「最快出口」列：聚合 audio_rum 后写入，供前端 getAudioUrl 在
   冷启动（本地 br_exit_pref 尚无学习）时 seed 出口起点，直接走服务端算好的最快出口。

幂等：可重复执行。
用法: python3 migrate_add_audio_rum.py
"""

import logging
import sys

from db_config import get_conn

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("migrate_audio_rum")

AUDIO_RUM_DDL = """
CREATE TABLE IF NOT EXISTS audio_rum (
    id          BIGSERIAL PRIMARY KEY,
    host        TEXT NOT NULL,
    exit        SMALLINT NOT NULL,
    ttfb_ms     INTEGER NOT NULL,
    samples     INTEGER NOT NULL DEFAULT 1,
    station_id  BIGINT,
    client_ip   TEXT,
    reported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
"""


def _has_column(cur, table, column):
    cur.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_name=%s AND column_name=%s",
        (table, column),
    )
    return cur.fetchone() is not None


def main():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1) audio_rum 表
            cur.execute(AUDIO_RUM_DDL)
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_audio_rum_host ON audio_rum (host, exit, reported_at)"
            )
            logger.info("audio_rum 表已就绪")

            # 2) stations 最快出口列
            added = []
            if not _has_column(cur, "stations", "fastest_exit"):
                cur.execute("ALTER TABLE stations ADD COLUMN fastest_exit SMALLINT")
                added.append("fastest_exit")
            if not _has_column(cur, "stations", "fastest_exit_samples"):
                cur.execute("ALTER TABLE stations ADD COLUMN fastest_exit_samples INTEGER")
                added.append("fastest_exit_samples")
            if not _has_column(cur, "stations", "fastest_exit_at"):
                cur.execute("ALTER TABLE stations ADD COLUMN fastest_exit_at TIMESTAMPTZ")
                added.append("fastest_exit_at")
            if added:
                logger.info("stations 新增列: %s", ", ".join(added))
            else:
                logger.info("stations 最快出口列已存在，跳过")

        conn.commit()
        logger.info("迁移完成 ✅")
        return 0
    except Exception as e:
        conn.rollback()
        logger.error("迁移失败: %s", e)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
