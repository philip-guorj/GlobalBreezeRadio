#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在服务器上执行「7天免费 VIP 体验」建表脚本并校验结果。

为什么不用 psql CLI：
    服务器 .env / systemd 里都没有配置 BR_DB_PASSWORD，psql 会停在
    "Password:" 交互提示。这里直接复用 db_config.get_conn()，与线上
    API 使用同一套连接配置。

用法（服务器上）：
    python3 apply_trial_sql.py

⚠️ 建表 = 改数据库结构（沙箱与生产共用 radiobreeze 库），属「发放」动作，
    须用户明确指令后再执行。本脚本幂等（CREATE TABLE IF NOT EXISTS +
    种子 ON CONFLICT DO NOTHING），可安全重跑。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn

SQL_NAME = "migrate_trial.sql"

# 依次尝试：同目录 / 部署目录（生产 /home/ubuntu、沙箱 /home/ubuntu/dev）
CANDIDATES = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), SQL_NAME),
    os.path.join("/home/ubuntu", SQL_NAME),
    os.path.join("/home/ubuntu/dev", SQL_NAME),
]

TABLES = ("trial_grants", "trial_blocked_domains")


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

        # 顺带报一下种子黑名单条数，便于确认
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM trial_blocked_domains")
            print("✅ trial_blocked_domains 域名数: %d" % cur.fetchone()[0])
        return 0
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        print("❌ 执行失败: %s" % exc)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
