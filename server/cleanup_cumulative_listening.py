#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""清洗「累计时长」被重复计入的收听记录（2026-11-23）。

根因
----
安卓原生 RadioService.reportListeningHistory() 每次自动上报（每 5 分钟一次）都
现场生成一个新的随机 session_id（UUID 截 10 位），而 2026-11-22 起服务端改为
「按 session_id 合并同一段连续播放」。两者对不上 → 每次上报都新插一行，每行存的
都是「本会话累计时长」，SUM(duration) 于是成倍虚高（实测单用户一天 32.5h，真实
约 3.3h；全库 77 个用户、475 行）。

服务端已改为「session 未命中时回退 6 分钟窗口合并」，本脚本负责清洗存量。

判定规则
--------
同一 (用户, 电台) 按时间排序，若下一行时长 > 上一行，且
「时长增量 ≈ 两行时间间隔」（±TOL 秒），说明是同一次连续播放的累计快照，
折叠成一行（保留时长最大的那行）。真实的新会话时长从头算，增量不会等于间隔，
因此不会被误折叠。

用法
----
  python3 server/cleanup_cumulative_listening.py            # dry-run（默认，只报告）
  python3 server/cleanup_cumulative_listening.py --apply    # 真正删除并重算总时长
"""
import argparse
import os
from collections import defaultdict
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except ImportError:
    pass

MAX_GAP_SEC = 7200     # 只折叠 2 小时内的相邻上报（单会话上限）
TOL_SEC = 120          # 允许的「增量 vs 间隔」抖动（网络延迟/上报排队）
IDLE_MARK = "idle-farm"


def get_conn():
    import psycopg2
    return psycopg2.connect(
        host=os.getenv("BR_DB_HOST", "127.0.0.1"),
        port=int(os.getenv("BR_DB_PORT", "5432")),
        dbname=os.getenv("BR_DB_NAME", "radiobreeze"),
        user=os.getenv("BR_DB_USER", "br_admin"),
        password=os.getenv("BR_DB_PASSWORD", ""),
    )


def _find_continuations(rows):
    """rows: [(id, duration, played_at)] 已按 played_at,id 排序。

    返回 (fold_ids, kept_total_sec, original_total_sec)：
    fold_ids 是被折叠掉的「中间快照」行；kept_total 是折叠后剩余行的时长和。
    """
    if not rows:
        return [], 0, 0
    fold, kept = [], 0
    prev = rows[0]
    for row in rows[1:]:
        gap = (row[2] - prev[2]).total_seconds()
        inc = row[1] - prev[1]
        # 同一段连续播放的累计快照：时长只增，且增长不超墙上时间（缓冲/暂停时增长更慢）；
        # 完全相等的小间隔行是重复心跳，也一并折叠。新会话时长从头算（变小），不会被折叠。
        grew_ok = 0 < inc <= gap + TOL_SEC
        same_ok = inc == 0 and gap <= 360
        if 0 < gap <= MAX_GAP_SEC and (grew_ok or same_ok):
            fold.append(prev[0])
        prev = row
    kept = sum(r[1] for r in rows if r[0] not in set(fold))
    original = sum(r[1] for r in rows)
    return fold, kept, original


def _collect(cur, table):
    """按 (scope, station) 分组读行，返回 {key: [(id, duration, played_at)]}"""
    if table == "user_history":
        cur.execute(
            "SELECT id, user_id::text, station_id::text, duration, played_at "
            "FROM user_history ORDER BY user_id, station_id, played_at, id"
        )
        key_idx = (1, 2)
    else:
        cur.execute(
            "SELECT id, COALESCE(NULLIF(device_id, ''), ip_address), station_id::text, "
            "       duration, played_at "
            "FROM listening_anon_log WHERE merged_user_id IS NULL "
            "ORDER BY 2, 3, played_at, id"
        )
        key_idx = (1, 2)
    groups = defaultdict(list)
    for r in cur.fetchall():
        groups[(r[key_idx[0]], r[key_idx[1]])].append((r[0], int(r[3] or 0), r[4]))
    return groups


def _plan(cur, table):
    groups = _collect(cur, table)
    fold, kept_total, orig_total = [], 0, 0
    details = []
    for key, rows in groups.items():
        f, k, o = _find_continuations(rows)
        if f:
            fold.extend(f)
            kept_total += k
            orig_total += o
            details.append((key, len(rows), len(f), o, k))
    return fold, kept_total, orig_total, details


def _apply_delete(cur, table, ids):
    deleted = 0
    for i in range(0, len(ids), 1000):
        chunk = ids[i:i + 1000]
        cur.execute(f"DELETE FROM {table} WHERE id = ANY(%s)", (chunk,))
        deleted += cur.rowcount
    return deleted


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="真正删除并重算总时长")
    args = ap.parse_args()

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            uf, uk, uo, ud = _plan(cur, "user_history")
            af, ak, ao, ad = _plan(cur, "listening_anon_log")

            print("=" * 66)
            print("  累计时长重复计入 — 清洗计划")
            print("=" * 66)
            print(f"user_history:        折叠 {len(uf):>5} 行 | "
                  f"{uo/3600:8.1f}h → {uk/3600:8.1f}h（少计 {(uo-uk)/3600:6.1f}h）")
            print(f"listening_anon_log:  折叠 {len(af):>5} 行 | "
                  f"{ao/3600:8.1f}h → {ak/3600:8.1f}h（少计 {(ao-ak)/3600:6.1f}h）")

            if ud:
                print("\n折叠最多的用户（按少计时长）:")
                ud.sort(key=lambda x: (x[3] - x[4]), reverse=True)
                for (uid, sid), nrows, nfold, before, after in ud[:10]:
                    cur.execute("SELECT email FROM users WHERE id = %s", (int(uid),))
                    row = cur.fetchone()
                    email = row[0] if row else "?"
                    print(f"  user={uid:<5} {email[:28]:<28} 电台={sid:<7} "
                          f"{nrows} 行 → 折叠 {nfold} 行 | "
                          f"{before/3600:6.1f}h → {after/3600:6.1f}h")

            if not args.apply:
                print("\n[dry-run] 未写库。确认后加 --apply 执行（执行时会迭代到收敛）。")
                conn.rollback()
                return

            total_deleted = 0
            total_click_adj = 0
            for pass_no in range(1, 8):
                uf, uk, uo, ud = _plan(cur, "user_history")
                af, ak, ao, ad = _plan(cur, "listening_anon_log")
                if not uf and not af:
                    if pass_no > 1:
                        print(f"\n✅ 第 {pass_no} 轮已无重复行，清洗收敛")
                    break
                per_station = defaultdict(int)
                for table, ids in (("user_history", uf), ("listening_anon_log", af)):
                    if not ids:
                        continue
                    cur.execute(
                        f"SELECT station_id::text, COUNT(*) FROM {table} "
                        "WHERE id = ANY(%s) GROUP BY 1", (ids,))
                    for sid, n in cur.fetchall():
                        per_station[sid] += int(n)
                n1 = _apply_delete(cur, "user_history", uf) if uf else 0
                n2 = _apply_delete(cur, "listening_anon_log", af) if af else 0
                reduced = 0
                for sid, n in per_station.items():
                    # 2026-12-05：历史行数对应的是「本站会话数」，故回减 local_clicks，
                    # 不再动 clickcount（后者只存 radio-browser 外部基线）
                    cur.execute(
                        "UPDATE stations SET local_clicks = GREATEST(COALESCE(local_clicks, 0) - %s, 0) "
                        "WHERE id::text = %s", (n, sid))
                    reduced += cur.rowcount
                total_deleted += n1 + n2
                total_click_adj += sum(per_station.values())
                print(f"  第 {pass_no} 轮：删 user_history {n1} 行 / anon {n2} 行，"
                      f"local_clicks -{sum(per_station.values())}（{reduced} 个电台）")

            print(f"\n合计删除 {total_deleted} 行，clickcount 回减 {total_click_adj} 次")

            cur.execute(
                """UPDATE users u SET total_listening_duration =
                     COALESCE((SELECT SUM(h.duration) FROM user_history h
                                WHERE h.user_id = u.id
                                  AND h.client IS DISTINCT FROM %s), 0)
                    WHERE COALESCE(u.total_listening_duration, 0) <>
                          COALESCE((SELECT SUM(h.duration) FROM user_history h
                                     WHERE h.user_id = u.id
                                       AND h.client IS DISTINCT FROM %s), 0)""",
                (IDLE_MARK, IDLE_MARK),
            )
            print(f"重算 users.total_listening_duration：{cur.rowcount} 个用户")
        conn.commit()
        print("提交完成。")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
