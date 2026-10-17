#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补全 station_icons state=ok 但磁盘缺失的图标文件。"""
import argparse
import os
import sys
import time

sys.path.insert(0, "/home/ubuntu/dev")
from icon_fetcher import icon_abspath, icon_hash, write_png, fetch_icon
from db_config import get_conn

UPSERT = """
INSERT INTO station_icons
    (favicon_url, icon_hash, ext, bytes, state, via, http_status, error)
VALUES %s
ON CONFLICT (favicon_url) DO UPDATE SET
    icon_hash   = EXCLUDED.icon_hash,
    ext         = EXCLUDED.ext,
    bytes       = EXCLUDED.bytes,
    state       = EXCLUDED.state,
    via         = EXCLUDED.via,
    http_status = EXCLUDED.http_status,
    error       = EXCLUDED.error,
    fetched_at  = NOW()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--timeout", type=float, default=8.0)
    ap.add_argument("--proxy-timeout", type=float, default=10.0)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    conn = get_conn()
    cur = conn.cursor()
    cur.execute("SELECT favicon_url FROM station_icons WHERE state='ok'")
    urls = [r[0] for r in cur.fetchall()]
    print(f"台账 OK 共 {len(urls)} 条，开始扫描磁盘...")

    missing = []
    for url in urls:
        if not os.path.exists(icon_abspath(url)):
            missing.append(url)
    print(f"磁盘缺失 {len(missing)} 条，准备补盘")

    if args.dry_run:
        print("dry-run 模式，退出")
        cur.close()
        conn.close()
        return

    os.makedirs(icon_abspath(missing[0]).rsplit("/", 1)[0], exist_ok=True) if missing else None

    from concurrent.futures import ThreadPoolExecutor, as_completed

    t0 = time.time()
    ok_count = 0
    err_count = 0
    batch_size = args.workers * 4
    pending = []

    def handle(url):
        nonlocal ok_count, err_count
        if os.path.exists(icon_abspath(url)):
            return {"url": url, "state": "skip"}
        res = fetch_icon(url, timeout=args.timeout, proxy_timeout=args.proxy_timeout)
        res["url"] = url
        if res.get("state") == "ok" and res.get("data"):
            try:
                write_png(url, res["data"])
                ok_count += 1
            except Exception as e:
                res["state"] = "error"
                res["error"] = f"write_fail:{e}"
                err_count += 1
        else:
            err_count += 1
        return res

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i in range(0, len(missing), batch_size):
            batch = missing[i:i + batch_size]
            futures = {pool.submit(handle, u): u for u in batch}
            for fut in as_completed(futures):
                try:
                    r = fut.result()
                except Exception as e:
                    err_count += 1
                    continue
                url = r["url"]
                if r["state"] == "ok":
                    path = icon_abspath(url)
                    pending.append((url, icon_hash(url), "png",
                                    len(r.get("data") or b""), "ok",
                                    None, None, None))
                elif r["state"] == "skip":
                    pass  # 已存在，无需处理
                done = ok_count + err_count + sum(1 for u in missing[:i] if os.path.exists(icon_abspath(u)))
                if done % 200 == 0:
                    el = time.time() - t0
                    print(f"进度 {done}/{len(missing)} ({done*100/len(missing):.1f}%)  "
                          f"ok={ok_count} err={err_count} {done/el:.1f}/s", flush=True)
                    if pending:
                        execute_values(cur, UPSERT, pending, page_size=len(pending))
                        conn.commit()
                        pending.clear()
            if pending:
                execute_values(cur, UPSERT, pending, page_size=len(pending))
                conn.commit()
                pending.clear()

    el = time.time() - t0
    print(f"完成！耗时 {el:.0f}s，新写盘 ok={ok_count} 失败={err_count}")

    cur.execute("SELECT state, COUNT(*) FROM station_icons GROUP BY state ORDER BY COUNT(*) DESC")
    for row in cur.fetchall():
        print(f"  {row[0]:6s} {row[1]:6d}")

    cur.close()
    conn.close()


if __name__ == "__main__":
    from psycopg2.extras import execute_values
    main()
