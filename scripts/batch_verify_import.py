#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
按 station_import_log 的批次跑「出声验证」，并回写通过率。

这不是另起一套体检：直接 import 生产在用的 verify_audio.py（/home/ubuntu/radio/backend），
复用它的探测、防抖决策与写库逻辑，只是把「待验证样本」换成某一批新导入的台。

判定
  * 存活 = verify_audio 写入 lastcheckok=true（= 真的能解码出声，不是 HTTP 200）
  * 通过率 = 本批 lastcheckok=true / 本批 is_active 总数
  * 通过率 < --min-pass（默认 90%）→ 打印 ROLLBACK，由 scripts/rollback_import_batch.py 下架

用法（在服务器上跑，或本脚本通过 SSH 上传执行）
  python3 batch_verify_import.py --batch step1 --workers 16 --duration 3
"""
import argparse
import asyncio
import sys
from types import SimpleNamespace

sys.path.insert(0, '/home/ubuntu/radio/backend')
import verify_audio as va  # noqa: E402


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--batch', required=True)
    p.add_argument('--workers', type=int, default=16)
    p.add_argument('--duration', type=int, default=3)
    p.add_argument('--timeout', type=int, default=10)
    p.add_argument('--max-run-time', type=int, default=5400)
    p.add_argument('--min-pass', type=float, default=90.0)
    p.add_argument('--only-failed', action='store_true', help='只重测本批中 lastcheckok 非 true 的（复测瞬时失败）')
    p.add_argument('--rollback-failed', action='store_true', help='复测后仍死的逐台下架（is_active=false）')
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args()

    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            # 自己写带别名的 URL 表达式：join station_import_log 后 url 列会歧义，
            # 不能直接复用 va.URL_EXPR（里面是裸列名）。
            url_expr = "COALESCE(NULLIF(BTRIM(s.url_resolved), ''), BTRIM(s.url), '')"
            sql = ("SELECT s.id, s.station_uuid, s.name, {url} AS probe_url, s.audio_rms, "
                   "s.audio_analyzed_at, s.audio_ok, s.lastcheckok "
                   "FROM stations s JOIN station_import_log l ON l.station_uuid = s.station_uuid "
                   "WHERE l.batch = %s AND s.is_active {failed} ORDER BY s.id").format(
                       url=url_expr, failed=("AND s.lastcheckok IS NOT TRUE" if args.only_failed else ""))
            cur.execute(sql, (args.batch,))
            cols = [c.name if hasattr(c, 'name') else c[0] for c in cur.description]
            stations = [dict(zip(cols, r)) for r in cur.fetchall()]
    finally:
        conn.close()

    print(f'[批次 {args.batch}] 待验证 {len(stations)} 条', flush=True)
    if not stations:
        return 0

    vargs = SimpleNamespace(dry_run=args.dry_run, workers=args.workers, reuse_max_age=0,
                            timeout=args.timeout, duration=args.duration, verbose=False,
                            max_run_time=args.max_run_time)
    asyncio.run(va.run_verify(stations, vargs))

    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) AS total, "
                "count(*) FILTER (WHERE s.lastcheckok) AS ok, "
                "count(*) FILTER (WHERE s.audio_ok) AS audio_ok "
                "FROM stations s JOIN station_import_log l ON l.station_uuid = s.station_uuid "
                "WHERE l.batch = %s AND s.is_active", (args.batch,))
            total, ok, audio_ok = cur.fetchone()
            if not args.dry_run:
                cur.execute(
                    "UPDATE station_import_log l SET verified_ok = s.lastcheckok, verified_at = now() "
                    "FROM stations s WHERE s.station_uuid = l.station_uuid AND l.batch = %s",
                    (args.batch,))
                conn.commit()
    finally:
        conn.close()

    rate = (ok * 100.0 / total) if total else 0.0
    print(f'[结果] total={total} lastcheckok={ok} audio_ok={audio_ok} → 通过率 {rate:.1f}%')

    if args.rollback_failed and not args.dry_run:
        conn = va.get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE stations s SET is_active = false, updated_at = now() "
                    "FROM station_import_log l WHERE l.station_uuid = s.station_uuid "
                    "AND l.batch = %s AND s.lastcheckok IS NOT TRUE", (args.batch,))
                n = cur.rowcount
                cur.execute(
                    "UPDATE station_import_log SET rollback_at = now() "
                    "WHERE batch = %s AND verified_ok IS FALSE AND rollback_at IS NULL", (args.batch,))
                conn.commit()
        finally:
            conn.close()
        print(f'[下架] 本批仍无效 {n} 台已 is_active=false（可恢复，未删数据）')

    if rate < args.min_pass:
        print(f'ROLLBACK {args.batch}  通过率 {rate:.1f}% < {args.min_pass}%')
    else:
        print(f'KEEP {args.batch}  通过率 {rate:.1f}%')
    return 0


if __name__ == '__main__':
    sys.exit(main())
