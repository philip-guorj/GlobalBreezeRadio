#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在服务器上执行 VIP 用户管理视图建表脚本并校验结果。

为什么不用 psql CLI：
    服务器 .env / systemd 里都没有配置 BR_DB_PASSWORD 给 psql 用，psql 会停在
    "Password:" 交互提示，导致部署脚本挂到超时。这里直接复用 db_config.get_conn()，
    与线上 API / 后台使用同一套连接配置。

用法（服务器上）：
    python3 apply_vip_admin_sql.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn

SQL_NAME = "migrate_vip_admin.sql"

# 依次尝试：同目录 / 部署目录
CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), SQL_NAME),
    os.path.join("/home/ubuntu", SQL_NAME),
    os.path.join("/var/www/breezeradio/server", SQL_NAME),
]

VIEWS = ("v_vip_users",)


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
        print("✅ 视图脚本执行完成: %s" % path)

        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM pg_views WHERE viewname IN %s", (VIEWS,)
            )
            n = cur.fetchone()[0]
        print("✅ 视图校验: %d/%d 存在" % (n, len(VIEWS)))
        if n != len(VIEWS):
            print("❌ 视图数量不符，请检查上面的输出")
            return 1

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT count(*) AS total,
                       count(*) FILTER (WHERE vip_active) AS vip_active
                FROM v_vip_users
                """
            )
            total, active = cur.fetchone()
        print("✅ v_vip_users 行数: %d（其中当前有效 VIP: %d）" % (total, active))
        return 0
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        print("❌ 执行失败: %s" % exc)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
