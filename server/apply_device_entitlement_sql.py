#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在服务器上执行设备级权益（匿名 IAP）建表脚本并校验结果。

用法（服务器上）：
    python3 apply_device_entitlement_sql.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn

SQL_NAME = "migrate_device_entitlements.sql"

CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), SQL_NAME),
    os.path.join("/home/ubuntu", SQL_NAME),
]

TABLES = ("device_entitlements",)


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
                "SELECT count(*) FROM pg_tables WHERE tablename IN %s", (TABLES,)
            )
            n = cur.fetchone()[0]
        print("✅ 表校验: %d/%d 存在" % (n, len(TABLES)))
        if n != len(TABLES):
            print("❌ 表数量不符，请检查上面的输出")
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
