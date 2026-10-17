#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补全 station_icons state=ok 但磁盘缺失的图标文件。

用法（在服务器上执行）：
  cd /home/ubuntu && PYTHONPATH=/home/ubuntu python3 /tmp/warmup_missing_ok.py [--sandbox]
  cd /home/ubuntu/dev && PYTHONPATH=/home/ubuntu/dev python3 /tmp/warmup_missing_ok.py --sandbox

逻辑：遍历所有 state=ok 的记录，检查磁盘是否已有对应 PNG，缺失则重新抓取+写盘。
"""
import argparse
import os
import sys
import time

sys.path.insert(0, "/home/ubuntu" if not "--sandbox" in sys.argv else "/home/ubuntu/dev")
from icon_fetcher import (  # noqa: E402
    ICON_ROOT, fetch_icon, icon_abspath, icon_hash, write_png,
)

from db_config import get_conn  # noqa: E402
from psycopg2.extras import execute_values  # noqa: E402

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


def log(msg):
    print("[WARMUP] [%s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--timeout", type=float, default=8.0)
    ap.add_argument("--proxy-timeout", type=float, default=10.0, dest="proxy_timeout")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    conn = get_conn()
    cur = conn.cursor()

    # 取所有 state=ok 的 URL
    cur.execute("SELECT favicon_url FROM station_icons WHERE state='ok'")
    urls = [r[0] for r in cur.fetchall()]
    log(f"state=ok 记录共 {len(urls)} 条，开始检查磁盘...")

    missing = []
    for url in urls:
        if not os.path.exists(icon_abspath(url)):
            missing.append(url)

    log(f"磁盘缺失：{len(missing)} 条（已有 {len(urls)-len(missing)} 条）")
    if not missing:
        log("全部已覆盖，退出")
        cur.close()
        conn.close()
        return

    os.makedirs(ICON_ROOT, exist_ok=True)

    from concurrent.futures import ThreadPoolExecutor, as_completed

    t0 = time.time()
    done = 0
    ok_count = 0
    err_count = 0
    existing_count = 0
    pending = []

    def handle(url):
        nonlocal ok_count, err_count, existing_count
        path = icon_abspath(url)
        if os.path.exists(path):
            existing_count += 1
            return {"url": url, "state": "skip", "via": None,
                    "http_status": None, "error": "already_on_disk", "data": None}
        res = fetch_icon(url, timeout=args.timeout, proxy_timeout=args.proxy_timeout)
        res["url"] = url
        if res.get("state") == "ok" and res.get("data"):
            try:
                if not args.dry_run:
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
        batches = [missing[i:i + args.workers * 4]
                   for i in range(0, len(missing), args.workers * 4)]
        for batch_idx, batch in enumerate(batches):
            futures = {pool.submit(handle, u): u for u in batch}
            for fut in as_completed(futures):
                try:
                    r = fut.result()
                except Exception as e:
                    log(f"⚠️ 任务异常: {e}")
                    continue
                url = r["url"]
                state = r["state"]
                if state == "ok":
                    pending.append((url, icon_hash(url), "png",
                                    len(r["data"]) if r.get("data") else 0,
                                    state, r.get("via"), r.get("http_status"),
                                    r.get("error")))
                elif state == "skip":
                    # 已存在，不需要更新台账
                    pass
                else:
                    err_count += 1
                done += 1
                if done % 50 == 0:
                    el = time.time() - t0
                    log(f"进度 {done}/{len(missing)} ({done*100/len(missing):.1f}%)  "
                        f"ok+补盘={ok_count} 已有={existing_count} 仍缺={err_count}  "
                        f"{done/el:.1f}/s  已用{el:.0f}s")
                    if not args.dry_run and pending:
                        execute_values(cur, UPSERT, pending, page_size=len(pending))
                        conn.commit()
                        pending.clear()
            # 批次末尾提交
            if not args.dry_run and pending:
                execute_values(cur, UPSERT, pending, page_size=len(pending))
                conn.commit()
                pending.clear()

    el = time.time() - t0
    log(f"补盘完成：{done} 条，耗时 {el:.0f}s（{done/el:.1f}/s）")
    log(f"  新写盘 ok={ok_count}  已有 skip={existing_count}  仍失败={err_count}")

    # 最终统计
    cur.execute("SELECT state, COUNT(*), COALESCE(SUM(bytes),0) FROM station_icons GROUP BY state ORDER BY 2 DESC")
    for row in cur.fetchall():
        log(f"  台账: {row[0]:6s} {row[1]:6d} 条  {row[2]/1048576:.1f} MB")

    # 磁盘复核
    still_missing = sum(1 for url in urls
                        if not os.path.exists(icon_abspath(url)))
    log(f"  磁盘仍缺失: {still_missing}/{len(urls)} 条")

    cur.close()
    conn.close()


if __name__ == "__main__":
    main()
