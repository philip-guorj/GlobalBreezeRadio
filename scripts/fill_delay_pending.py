#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
给「已通过出声验证、但 delay_ms 还是 0」的台补测 HTTP 延迟。

为什么需要它
  前端主列表请求的是 /stations?status=online，服务端口径是
      lastcheckok = true AND delay_ms > 0
  verify_audio 只写 lastcheckok，check_connectivity 每 6 小时只覆盖一小批，
  新导入的台因此长期 delay_ms=0 —— **能播出声但不出现在 App 列表里**（看起来像"数据没更新"）。

本脚本复用 check_connectivity 的探测与写库逻辑（不改它的权责：只写 delay_ms，
不碰 lastcheckok），把「已出声但无延迟」的台按最新优先补一遍。

用法（服务器，紧跟 verify_pending 之后跑）
  python3 fill_delay_pending.py --limit 8000 --workers 40 --timeout 8
"""
import argparse
import asyncio
import sys

sys.path.insert(0, '/home/ubuntu/radio/backend')
import psycopg2.extras  # noqa: E402
import check_connectivity as cc  # noqa: E402


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--limit', type=int, default=8000)
    p.add_argument('--workers', type=int, default=40)
    p.add_argument('--timeout', type=int, default=8)
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args()

    sql = ("SELECT id, station_uuid, coalesce(url,'') AS url, coalesce(url_resolved,'') AS url_resolved "
           "FROM stations WHERE is_active AND lastcheckok IS TRUE "
           "AND (delay_ms IS NULL OR delay_ms <= 0) AND coalesce(url,'') <> '' "
           "ORDER BY id DESC LIMIT %s")
    conn = cc.get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, (args.limit,))
            rows = cur.fetchall()
    finally:
        conn.close()

    if not rows:
        print('[fill_delay] 没有待补延迟的台')
        return 0
    print('[fill_delay] 待补延迟 %d 条' % len(rows), flush=True)
    asyncio.run(cc.run_checks(rows, args.workers, args.timeout, args.dry_run))
    return 0


if __name__ == '__main__':
    sys.exit(main())
