#!/usr/bin/env python3
"""
标记延迟在 95% 分位数以上的电台为不可用 (is_active = false)
延迟改善后可自动复用 (恢复 is_active = true)

用法:
    python server/flag_slow_stations.py          # 普通模式，默认 95%
    python server/flag_slow_stations.py --p99    # 使用 99% 分位数（更严格）
    python server/flag_slow_stations.py --dry-run  # 预览，不实际修改
"""

import argparse
import sys
from collections import Counter

# 添加 server 目录到 sys.path（兼容直接运行）
sys.path.insert(0, __file__.rsplit("/", 1)[0] if "/" in __file__ else ".")

from db_config import get_conn


def ensure_column(conn):
    """确保 stations 表存在 is_active 列"""
    with conn.cursor() as cur:
        cur.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_name = 'stations' AND column_name = 'is_active'
        """)
        if not cur.fetchone():
            print("📦 添加 is_active 列到 stations 表...")
            cur.execute("ALTER TABLE stations ADD COLUMN is_active BOOLEAN DEFAULT true")
            conn.commit()
            print("✅ is_active 列已添加")
        else:
            print("✅ is_active 列已存在")


def compute_percentile(values, p):
    """计算百分位数"""
    if not values:
        return 0
    sorted_vals = sorted(values)
    idx = int(len(sorted_vals) * p / 100)
    return sorted_vals[min(idx, len(sorted_vals) - 1)]


def get_delay_stats(conn):
    """获取所有有延迟数据的电台"""
    with conn.cursor() as cur:
        cur.execute("""
            SELECT id, delay_ms, is_active
            FROM stations
            WHERE delay_ms > 0 AND delay_ms IS NOT NULL
            ORDER BY delay_ms ASC
        """)
        rows = cur.fetchall()

    delays = [r[1] for r in rows]
    if not delays:
        print("⚠️ 没有延迟数据，跳过")
        return [], 0

    p95 = compute_percentile(delays, 95)
    print(f"📊 有延迟数据的电台: {len(delays)} 个")
    print(f"📊 延迟范围: {delays[0]}ms ~ {delays[-1]}ms")
    print(f"📊 P95 分位数: {p95}ms")

    # 延迟分布概览
    bins = [0, 200, 500, 1000, 2000, 5000, 10000, float("inf")]
    labels = ["0-200ms", "200-500ms", "500-1s", "1-2s", "2-5s", "5-10s", ">10s"]
    counts = Counter()
    for d in delays:
        for i, bound in enumerate(bins[1:]):
            if d < bound:
                counts[labels[i]] += 1
                break
    print("📊 延迟分布:")
    for label in labels:
        c = counts.get(label, 0)
        bar = "█" * min(c, 40)
        print(f"   {label:>10s}: {c:>4d} {bar}")

    return rows, p95


def flag_slow_stations(conn, percentile=95, dry_run=False):
    """
    标记高延迟电台为不可用，恢复低延迟电台
    - 在分位数阈值之上的  → is_active = false
    - 已在分位数之下且在阈值以下的 → is_active = true（复用）
    """
    rows, threshold = get_delay_stats(conn)
    if not rows or threshold == 0:
        return

    # 需要标记为不可用的电台 (delay >= threshold)
    slow_ids = [r[0] for r in rows if r[1] >= threshold]

    # 需要恢复可用的电台: 之前是 inactive，但现在延迟 < threshold
    with conn.cursor() as cur:
        cur.execute("""
            SELECT id, delay_ms FROM stations
            WHERE is_active = false AND delay_ms > 0 AND delay_ms IS NOT NULL AND delay_ms < %s
        """, (threshold,))
        recoverable = cur.fetchall()

    recover_ids = [r[0] for r in recoverable]

    print(f"\n⚡ P{percentile} 阈值: {threshold}ms")
    print(f"🔴 需标记不可用 (>= {threshold}ms): {len(slow_ids)} 个")
    print(f"🟢 可恢复 (已改善, < {threshold}ms): {len(recover_ids)} 个")

    if dry_run:
        print("\n🔍 预览模式（未实际修改）")
        if slow_ids:
            print(f"   将标记不可用: {slow_ids[:10]}{'...' if len(slow_ids) > 10 else ''}")
        if recover_ids:
            print(f"   将恢复可用: {recover_ids[:10]}{'...' if len(recover_ids) > 10 else ''}")
        return

    with conn.cursor() as cur:
        # 标记高延迟为不可用
        if slow_ids:
            cur.execute(
                "UPDATE stations SET is_active = false, updated_at = NOW() WHERE id = ANY(%s)",
                (slow_ids,),
            )
            flagged = cur.rowcount
            print(f"✅ 已标记 {flagged} 个电台为不可用")

        # 恢复已改善的电台
        if recover_ids:
            cur.execute(
                "UPDATE stations SET is_active = true, updated_at = NOW() WHERE id = ANY(%s)",
                (recover_ids,),
            )
            recovered = cur.rowcount
            print(f"✅ 已恢复 {recovered} 个电台为可用")

        if not slow_ids and not recover_ids:
            print("✓ 无需更新")

    conn.commit()


def flag_stopped_stations(conn, dry_run=False):
    """
    标记名称中含有"停播"及相关关键词的电台为不可用 (is_active = false)

    支持多语言关键词：
    - 中文：停播、已停播、停止播出、停运
    - 英文：off air、off-air、closed、defunct、ceased、shutdown、no longer
    - 其他常见：stopped、terminated
    """
    keywords = [
        "停播", "已停播", "停止播出", "停运",
        "off air", "off-air",
        "closed", "defunct", "ceased", "shutdown",
        "no longer", "stopped", "terminated",
    ]

    conditions = " OR ".join(f"name ILIKE '%{kw}%'" for kw in keywords)

    with conn.cursor() as cur:
        cur.execute(f"""
            SELECT id, station_uuid, name, is_active
            FROM stations
            WHERE ({conditions})
            ORDER BY name
        """)
        rows = cur.fetchall()

    if not rows:
        print("\n📭 没有找到名称含停播关键词的电台")
        return

    print(f"\n📋 找到 {len(rows)} 个名称含停播关键词的电台:")
    for r in rows:
        status = "✅ 可用" if r[3] else "❌ 已标记"
        print(f"   {r[1][:8]}... | {status} | {r[2][:50]}")

    # 只处理当前 is_active = true 的
    to_flag = [r[0] for r in rows if r[3]]
    if not to_flag:
        print("\n✓ 所有含停播关键词的电台已被标记为不可用")
        return

    print(f"\n🔴 需标记为不可用: {len(to_flag)} 个")

    if dry_run:
        print("\n🔍 预览模式（未实际修改）")
        return

    with conn.cursor() as cur:
        cur.execute(
            "UPDATE stations SET is_active = false, updated_at = NOW() WHERE id = ANY(%s)",
            (to_flag,),
        )
        flagged = cur.rowcount
    conn.commit()
    print(f"✅ 已标记 {flagged} 个电台为不可用")


def print_summary(conn):
    """打印最终状态摘要"""
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM stations WHERE is_active = true")
        active = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM stations WHERE is_active = false")
        inactive = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM stations")
        total = cur.fetchone()[0]
    print(f"\n{'='*40}")
    print(f"📊 电台状态汇总:")
    print(f"   总计:     {total}")
    print(f"   可用:     {active}")
    print(f"   不可用:   {inactive}")
    print(f"   不可用率: {inactive/total*100:.1f}%" if total else "")
    print(f"{'='*40}")


def main():
    parser = argparse.ArgumentParser(description="标记高延迟电台为不可用")
    parser.add_argument("--p95", action="store_true", default=True, help="使用 P95 阈值 (默认)")
    parser.add_argument("--p99", action="store_true", help="使用 P99 阈值（更严格）")
    parser.add_argument("--p90", action="store_true", help="使用 P90 阈值（更宽松）")
    parser.add_argument("--stopped-only", action="store_true", help="仅基于名称标记停播电台，不执行延迟标记")
    parser.add_argument("--dry-run", action="store_true", help="预览模式，不实际修改")
    args = parser.parse_args()

    percentile = 95
    if args.p99:
        percentile = 99
    elif args.p90:
        percentile = 90

    conn = get_conn()
    try:
        ensure_column(conn)
        if args.stopped_only:
            flag_stopped_stations(conn, dry_run=args.dry_run)
        else:
            flag_slow_stations(conn, percentile, dry_run=args.dry_run)
            flag_stopped_stations(conn, dry_run=args.dry_run)
        print_summary(conn)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
