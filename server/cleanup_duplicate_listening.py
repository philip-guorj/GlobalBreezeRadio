#!/usr/bin/env python3
"""清洗收听历史重复记录（2026-11-22 起）。

背景：
  api_server.log_anonymous_listen / record_history 的合并键原先按
  (ip_address / user_id, station_id, 6 分钟窗口) 匹配。出口 IP 一变（移动网络、
  多网卡、CF 边缘 IP 轮转）或自动上报间隔超过 6 分钟，同一 session 的
  多次上报会被拆成新行，时长被重复累计。

  本脚本一次性清洗：
    1. user_history：按 (user_id, session_id, station_id) 取 MAX(duration) 合并
       同 session 多行（仅 session_id 非空的老数据/脏数据；session_id 为空的
       保持原样，与 get_listening_hourly 的兜底一致）
    2. listening_anon_log：按 (device_id, session_id, station_id) 取 MAX(duration)
       合并（merged_user_id IS NULL 的活跃行；已并入账号的冻结快照不动）
    3. 重算 users.total_listening_duration（按清洗后 user_history 全量 SUM），
       避免累计时长仍带旧重复

幂等：
  - 可重复运行，每次都是「取 MAX(duration) 合并同键多行」，没有副作用
  - 重算 total_listening_duration 是覆盖式（SUM 全量 user_history），不会累加

生产侧调用方式：
  python3 cleanup_duplicate_listening.py --dry-run
  python3 cleanup_duplicate_listening.py
  # 在服务器本地运行（psql 127.0.0.1）；脚本读 .env 的 BR_DB_*

用法：
  python3 server/cleanup_duplicate_listening.py [--dry-run]

注意：
  - 本脚本只做 DELETE 与 UPDATE，不改表结构
  - DELETE 前自动打印将被删的行样本（前 50 行），便于人工核对
"""
import argparse
import os
import sys
from pathlib import Path

# 加载 .env（本地开发）；服务器走 systemd env
try:
    from dotenv import load_dotenv
    # 项目根 = 本文件上两级
    _repo = Path(__file__).resolve().parent.parent
    load_dotenv(_repo / ".env")
except ImportError:
    pass


def get_conn():
    import psycopg2
    host = os.getenv("BR_DB_HOST", "127.0.0.1")
    port = int(os.getenv("BR_DB_PORT", "5432"))
    dbname = os.getenv("BR_DB_NAME", "radiobreeze")
    user = os.getenv("BR_DB_USER", "br_admin")
    password = os.getenv("BR_DB_PASSWORD", "")
    return psycopg2.connect(host=host, port=port, dbname=dbname, user=user, password=password)


def _print_sample(cur, sql, params, label):
    cur.execute(sql, params)
    rows = cur.fetchall()
    total = len(rows)
    print(f"--- {label}：将删 {total} 行（前 50 行样本）---")
    for r in rows[:50]:
        print("  ", r)
    return total


def dry_run_summary(cur, label, sql):
    cur.execute(sql)
    n = cur.fetchone()[0]
    print(f"[dry-run] {label}：将影响 {n} 行")
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="只统计，不写库")
    args = ap.parse_args()

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1) user_history：合并 (user_id, session_id, station_id) 多行
            #    保留每组的 MAX(duration) 行，DELETE 其余
            dup_sql = """
                DELETE FROM user_history u
                WHERE u.id IN (
                  SELECT id FROM (
                    SELECT id,
                           ROW_NUMBER() OVER (
                             PARTITION BY user_id, session_id, station_id
                             ORDER BY duration DESC, played_at DESC
                           ) AS rn
                      FROM user_history
                     WHERE session_id IS NOT NULL AND session_id <> ''
                  ) ranked WHERE ranked.rn > 1
                )
            """
            sample_sql = """
                SELECT id, user_id, session_id, station_id, played_at, duration
                  FROM user_history u
                 WHERE u.id IN (
                   SELECT id FROM (
                     SELECT id,
                            ROW_NUMBER() OVER (
                              PARTITION BY user_id, session_id, station_id
                              ORDER BY duration DESC, played_at DESC
                            ) AS rn
                       FROM user_history
                      WHERE session_id IS NOT NULL AND session_id <> ''
                   ) ranked WHERE ranked.rn > 1
                 )
                 ORDER BY u.user_id, u.session_id, u.station_id, u.played_at
                 LIMIT 50
            """
            if args.dry_run:
                print("[dry-run] user_history 将删行（前 50）：")
                cur.execute(sample_sql)
                for r in cur.fetchall():
                    print("  ", r)
                cur.execute("SELECT COUNT(*) FROM user_history u WHERE u.id IN (" +
                            sample_sql.split("LIMIT")[0].replace("SELECT id, user_id, session_id, station_id, played_at, duration", "SELECT 1").replace("FROM user_history u", "FROM user_history") + ")")
                # 简化：直接 count
                cur.execute("""SELECT COUNT(*) FROM (
                  SELECT id FROM (
                    SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id, session_id, station_id
                           ORDER BY duration DESC, played_at DESC) AS rn
                      FROM user_history WHERE session_id IS NOT NULL AND session_id <> '') r
                  WHERE r.rn > 1) x""")
                print(f"[dry-run] user_history：将删 {cur.fetchone()[0]} 行")
            else:
                cur.execute(sample_sql)
                sample = cur.fetchall()
                if sample:
                    print("--- user_history 将被删的样本行（前 50）---")
                    for r in sample:
                        print("  ", r)
                cur.execute(dup_sql)
                print(f"[user_history] DELETE 完成，影响 {cur.rowcount} 行")

            # 2) listening_anon_log：合并 (device_id, session_id, station_id) 多行
            dup_sql_anon = """
                DELETE FROM listening_anon_log l
                WHERE l.id IN (
                  SELECT id FROM (
                    SELECT id,
                           ROW_NUMBER() OVER (
                             PARTITION BY COALESCE(NULLIF(device_id,''), ip_address),
                                          session_id, station_id
                             ORDER BY duration DESC, played_at DESC
                           ) AS rn
                      FROM listening_anon_log
                     WHERE merged_user_id IS NULL
                       AND session_id IS NOT NULL AND session_id <> ''
                  ) ranked WHERE ranked.rn > 1
                )
            """
            if args.dry_run:
                cur.execute("""SELECT COUNT(*) FROM (
                  SELECT id FROM (
                    SELECT id, ROW_NUMBER() OVER (
                      PARTITION BY COALESCE(NULLIF(device_id,''), ip_address), session_id, station_id
                      ORDER BY duration DESC, played_at DESC) AS rn
                      FROM listening_anon_log
                     WHERE merged_user_id IS NULL AND session_id IS NOT NULL AND session_id <> '') r
                  WHERE r.rn > 1) x""")
                print(f"[dry-run] listening_anon_log：将删 {cur.fetchone()[0]} 行")
            else:
                cur.execute("""SELECT id, COALESCE(NULLIF(device_id,''), ip_address), session_id,
                                      station_id, played_at, duration, ip_address
                                 FROM listening_anon_log l
                                WHERE l.id IN (
                                  SELECT id FROM (
                                    SELECT id, ROW_NUMBER() OVER (
                                      PARTITION BY COALESCE(NULLIF(device_id,''), ip_address), session_id, station_id
                                      ORDER BY duration DESC, played_at DESC) AS rn
                                      FROM listening_anon_log
                                     WHERE merged_user_id IS NULL AND session_id IS NOT NULL AND session_id <> '') r
                                   WHERE r.rn > 1)
                                ORDER BY l.id LIMIT 50""")
                sample = cur.fetchall()
                if sample:
                    print("--- listening_anon_log 将被删的样本行（前 50）---")
                    for r in sample:
                        print("  ", r)
                cur.execute(dup_sql_anon)
                print(f"[listening_anon_log] DELETE 完成，影响 {cur.rowcount} 行")

            # 3) 重算 users.total_listening_duration（按清洗后 user_history 全量）
            if args.dry_run:
                cur.execute("""SELECT COUNT(*) FROM users u WHERE
                  COALESCE(u.total_listening_duration,0) <>
                  COALESCE((SELECT SUM(h.duration) FROM user_history h WHERE h.user_id=u.id),0)""")
                print(f"[dry-run] users.total_listening_duration 需重算 {cur.fetchone()[0]} 个用户")
            else:
                cur.execute("""
                  UPDATE users u SET total_listening_duration =
                    COALESCE((SELECT SUM(h.duration) FROM user_history h WHERE h.user_id = u.id), 0)
                   WHERE COALESCE(u.total_listening_duration,0) <>
                         COALESCE((SELECT SUM(h.duration) FROM user_history h WHERE h.user_id = u.id), 0)
                """)
                print(f"[users] total_listening_duration 重算完成，影响 {cur.rowcount} 行")

        if args.dry_run:
            print("[dry-run] 未写库；去掉 --dry-run 才真正执行。")
            conn.rollback()
        else:
            conn.commit()
            print("提交完成。")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
