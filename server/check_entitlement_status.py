#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""会员权益上线自检（在服务器上运行）。

    python3 check_entitlement_status.py

输出：权益表是否齐全、权益记录数、已收到的 Apple 通知数。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn

TABLES = ("user_entitlements", "iap_transactions", "ai_daily_usage")


def main():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM pg_tables WHERE tablename IN %s", (TABLES,)
            )
            n = cur.fetchone()[0]
        print("权益表: %d/%d" % (n, len(TABLES)))

        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM user_entitlements")
            print("权益记录数: %d" % cur.fetchone()[0])

        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM iap_notifications")
            print("已收到 Apple 通知: %d" % cur.fetchone()[0])
    finally:
        conn.close()


if __name__ == "__main__":
    main()
