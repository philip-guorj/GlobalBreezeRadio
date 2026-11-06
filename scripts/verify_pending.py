#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
补验证：把「从未验证过」和「久未验证」的台按最新优先送进 verify_audio 的出声检测。

为什么需要它
  lastcheckok 的唯一权威写入者是 verify_audio.py，但生产 crontab 里没有它的定时任务，
  导致新入库的台（lastcheckok=false、audio_verified_at=NULL）会一直显示为离线。

选样顺序（重要）
  1. audio_verified_at IS NULL —— 新导入的优先，且 id DESC（最新入库的先验）
  2. 再按 audio_verified_at 最旧的补（防老台饿死）
  3. 跳过 lastcheckok=true 且 7 天内验证过的（不浪费 CPU）

用法（服务器上，cron 每 6 小时）
  python3 verify_pending.py --limit 1200 --workers 10 --duration 2
"""
import argparse
import asyncio
import sys
from types import SimpleNamespace

sys.path.insert(0, '/home/ubuntu/radio/backend')
import verify_audio as va  # noqa: E402


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--limit', type=int, default=1200)
    p.add_argument('--workers', type=int, default=10)
    p.add_argument('--duration', type=int, default=2)
    p.add_argument('--timeout', type=int, default=10)
    p.add_argument('--stale-days', type=int, default=7, help='已验证超过 N 天的重新验')
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args()

    url_expr = "COALESCE(NULLIF(BTRIM(s.url_resolved), ''), BTRIM(s.url), '')"
    sql = (
        "SELECT s.id, s.station_uuid, s.name, {url} AS probe_url, s.audio_rms, "
        "s.audio_analyzed_at, s.audio_ok, s.lastcheckok "
        "FROM stations s "
        "WHERE s.is_active AND {url} <> '' AND NOT (s.lastcheckok IS TRUE "
        "AND s.audio_verified_at >= NOW() - INTERVAL %s) "
        "ORDER BY (s.audio_verified_at IS NOT NULL), s.id DESC LIMIT %s"
    ).format(url=url_expr)

    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(sql, ('%d days' % args.stale_days, args.limit))
            cols = [c.name if hasattr(c, 'name') else c[0] for c in cur.description]
            stations = [dict(zip(cols, r)) for r in cur.fetchall()]
    finally:
        conn.close()

    if not stations:
        print('[verify_pending] 没有待验证的台')
        return 0
    unverified = sum(1 for s in stations if s.get('audio_verified_at') is None)
    print(f'[verify_pending] 待验证 {len(stations)} 条（其中从未验证 {unverified} 条）', flush=True)

    vargs = SimpleNamespace(dry_run=args.dry_run, workers=args.workers, reuse_max_age=0,
                            timeout=args.timeout, duration=args.duration, verbose=False,
                            max_run_time=3300)
    asyncio.run(va.run_verify(stations, vargs))
    return 0


if __name__ == '__main__':
    sys.exit(main())
