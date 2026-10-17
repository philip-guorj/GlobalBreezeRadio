#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在服务器上执行「电台举报表」建表脚本并校验结果（幂等）。

样式照抄 apply_fav_groups_sql.py：直接复用 db_config.get_conn()，
不依赖 psql CLI（服务器 .env 没有 BR_DB_PASSWORD，psql 会挂在交互提示）。

用法（服务器上）：
    python3 apply_station_reports_sql.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn

SQL_NAME = "migrate_station_reports.sql"

CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), SQL_NAME),
    os.path.join("/home/ubuntu", SQL_NAME),
    os.path.join("/home/ubuntu/dev", SQL_NAME),
]


def main():
    path = None
    for p in CANDIDATES:
        if os.path.exists(p):
            path = p
            break
    if not path:
        print("❌ 找不到 %s（已查找: %s）" % (SQL_NAME, "、".join(CANDIDATES)))
        return 1

    with open(path, encoding="utf-8") as f:
        sql = f.read()
    if not sql.strip():
        print("❌ %s 内容为空" % path)
        return 1

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(sql)
        conn.commit()
        print("✅ 建表脚本执行完成: %s" % path)

        with conn.cursor() as cur:
            cur.execute(
                "SELECT 1 FROM information_schema.tables WHERE table_name = 'station_reports'")
            table_ok = cur.fetchone() is not None
            cur.execute(
                "SELECT 1 FROM pg_indexes WHERE indexname IN "
                "('idx_station_reports_status', 'idx_station_reports_station') "
                "GROUP BY indexname")
            n_idx = len(cur.fetchall())
        if not table_ok:
            print("❌ 表 station_reports 不存在")
            return 1
        print("✅ 表校验: station_reports 存在；相关索引 %d/2" % n_idx)
        if n_idx < 2:
            print("❌ 索引缺失，请检查上面的输出")
            return 1
        return 0
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        print("❌ 执行失败: %s" % exc)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
