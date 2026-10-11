#!/usr/bin/env python3
"""
清理 user_history 和 listening_anon_log 中的重复记录
同一用户 + 同一电台 + 同一小时，只保留时长最大的一条

用法：python cleanup_history.py [--dry-run]
  --dry-run: 只统计不删除
"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_conn


def cleanup_user_history(dry_run=False):
    """清理登录用户的重复收听记录"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 统计重复记录
            cur.execute("""
                SELECT COUNT(*) FROM user_history
                WHERE id NOT IN (
                    SELECT DISTINCT ON (user_id, station_id, DATE_TRUNC('hour', played_at))
                        id
                    FROM user_history
                    ORDER BY user_id, station_id, DATE_TRUNC('hour', played_at), duration DESC, played_at DESC
                )
            """)
            dup_count = cur.fetchone()[0]
            print(f"[user_history] 发现 {dup_count} 条重复记录")

            if dup_count > 0 and not dry_run:
                # 删除重复记录（保留每组时长最大的）
                cur.execute("""
                    DELETE FROM user_history
                    WHERE id NOT IN (
                        SELECT DISTINCT ON (user_id, station_id, DATE_TRUNC('hour', played_at))
                            id
                        FROM user_history
                        ORDER BY user_id, station_id, DATE_TRUNC('hour', played_at), duration DESC, played_at DESC
                    )
                """)
                print(f"[user_history] 已删除 {cur.rowcount} 条重复记录")
                conn.commit()
            elif dup_count > 0:
                print("[user_history] --dry-run 模式，未执行删除")
    finally:
        conn.close()


def cleanup_anon_history(dry_run=False):
    """清理匿名用户的重复收听记录"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT COUNT(*) FROM listening_anon_log
                WHERE id NOT IN (
                    SELECT DISTINCT ON (ip_address, station_id, DATE_TRUNC('hour', played_at))
                        id
                    FROM listening_anon_log
                    ORDER BY ip_address, station_id, DATE_TRUNC('hour', played_at), duration DESC, played_at DESC
                )
            """)
            dup_count = cur.fetchone()[0]
            print(f"[listening_anon_log] 发现 {dup_count} 条重复记录")

            if dup_count > 0 and not dry_run:
                cur.execute("""
                    DELETE FROM listening_anon_log
                    WHERE id NOT IN (
                        SELECT DISTINCT ON (ip_address, station_id, DATE_TRUNC('hour', played_at))
                            id
                        FROM listening_anon_log
                        ORDER BY ip_address, station_id, DATE_TRUNC('hour', played_at), duration DESC, played_at DESC
                    )
                """)
                print(f"[listening_anon_log] 已删除 {cur.rowcount} 条重复记录")
                conn.commit()
            elif dup_count > 0:
                print("[listening_anon_log] --dry-run 模式，未执行删除")
    finally:
        conn.close()


def show_stats():
    """显示当前记录统计"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM user_history")
            total = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM user_history WHERE played_at > NOW() - INTERVAL '7 days'")
            recent = cur.fetchone()[0]
            cur.execute("SELECT COUNT(DISTINCT user_id) FROM user_history")
            users = cur.fetchone()[0]
            print(f"\n📊 user_history 统计:")
            print(f"   总记录: {total}")
            print(f"   近7天: {recent}")
            print(f"   独立用户: {users}")

            cur.execute("SELECT COUNT(*) FROM listening_anon_log")
            anon_total = cur.fetchone()[0]
            print(f"\n📊 listening_anon_log 统计:")
            print(f"   总记录: {anon_total}")
    finally:
        conn.close()


if __name__ == "__main__":
    dry_run = "--dry-run" in sys.argv
    if dry_run:
        print("🔍 --dry-run 模式：只统计不删除\n")

    show_stats()
    print()
    cleanup_user_history(dry_run)
    cleanup_anon_history(dry_run)

    if not dry_run:
        print("\n✅ 清理完成！")
        show_stats()
