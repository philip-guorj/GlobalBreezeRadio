#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
prefetch_icons.py — 补采「有 favicon 但磁盘无图」的电台图标（**在服务器上执行**）。

为什么需要它（2026-12-05）
  现有两个补采脚本都覆盖不到这批台：
    - warmup_icons.py / warmup_missing_ok.py 只扫 station_icons.state='ok'
      的记录，补「台账 OK 但磁盘缺文件」；
    - backfill_favicons.py 只处理 favicon 为空的台（去探测 host 找图）。
  而实测 66,425 台 active 里，有 11,603 台「favicon 有值、但根本没进过台账」
  —— 从未被抓取过，页面上只能落单字 monogram 兜底。

筛选口径
  is_active
  AND favicon 非空
  且满足任一：
    · favicon_url 不在 station_icons 台账里（首要目标，占绝大多数）
    · 台账 state <> 'ok'
    · 台账 state='ok' 但磁盘文件缺失
  同一 favicon_url 多台共用时只抓一次（按 URL 去重）。

幂等
  已落盘的直接跳过，可反复跑。抓取失败的写台账（state/error），
  下次跑会重试（因为 state<>'ok'），不会无限累积无用请求。

用法（服务器上，生产库）
  cd /home/ubuntu && PYTHONPATH=/home/ubuntu python3 prefetch_icons.py --dry-run
  cd /home/ubuntu && PYTHONPATH=/home/ubuntu nohup python3 prefetch_icons.py \
      --workers 12 >> /home/ubuntu/logs/br-prefetch-icons.log 2>&1 &

注意
  · 会真实写图标文件到 ICON_ROOT（/var/www/breezeradio/icons）并写台账；
  · 并发别开太大：源站多为小站，12 并发已足够，同时避免触发对方限流。
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.environ.get("BR_SERVER_ROOT", "/home/ubuntu"))

from icon_fetcher import fetch_icon, icon_abspath, icon_hash, write_png  # noqa: E402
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

QUERY = """
SELECT s.favicon, COALESCE(i.state, '(none)') AS st
FROM stations s
LEFT JOIN station_icons i ON i.favicon_url = s.favicon
WHERE s.is_active
  AND s.favicon IS NOT NULL
  AND s.favicon <> ''
GROUP BY s.favicon, COALESCE(i.state, '(none)')
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--timeout", type=float, default=6.0)
    ap.add_argument("--proxy-timeout", type=float, default=8.0)
    ap.add_argument("--limit", type=int, default=0, help="只处理前 N 条（调试用）")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    conn = get_conn()
    cur = conn.cursor()
    cur.execute(QUERY)
    rows = cur.fetchall()

    # 按 URL 归并：只要有任意一条不是 ok，就纳入待办
    state_of = {}
    for favicon, st in rows:
        if not favicon:
            continue
        prev = state_of.get(favicon)
        # ok 优先级最低：只有全部记录都 ok 才算真 ok
        if prev is None or prev == "ok":
            state_of[favicon] = st

    todo = []
    for url, st in state_of.items():
        if st == "ok" and os.path.exists(icon_abspath(url)):
            continue
        if st == "skip":
            # SVG 等被设计性跳过（icon_fetcher 不落盘），不必再试
            continue
        todo.append(url)

    if args.limit:
        todo = todo[: args.limit]

    print(f"台账共 {len(state_of)} 个 favicon URL，待补采 {len(todo)} 个", flush=True)
    from collections import Counter
    print("待办来源分布:", dict(Counter(state_of[u] for u in todo)), flush=True)

    if args.dry_run:
        print("dry-run，未抓取。样例前 5 条：", flush=True)
        for u in todo[:5]:
            print("  ", u[:110], flush=True)
        cur.close()
        conn.close()
        return

    if not todo:
        print("无需补采", flush=True)
        cur.close()
        conn.close()
        return

    from concurrent.futures import ThreadPoolExecutor, as_completed

    t0 = time.time()
    ok_n = err_n = skip_n = 0
    done = 0
    pending = []
    total = len(todo)
    batch_size = max(args.workers * 4, 32)

    def flush():
        """提交待写台账。整批失败时降级逐条写，避免一条脏数据毁掉整轮补采。"""
        if not pending:
            return
        rows_local = list(pending)
        pending.clear()
        try:
            execute_values(cur, UPSERT, rows_local, page_size=len(rows_local))
            conn.commit()
            return
        except Exception as e:
            conn.rollback()
            print(f"  [warn] 批量写台账失败，降级逐条：{str(e)[:120]}", flush=True)
        good = bad = 0
        for row in rows_local:
            try:
                execute_values(cur, UPSERT, [row], page_size=1)
                conn.commit()
                good += 1
            except Exception as e2:
                conn.rollback()
                bad += 1
                if bad <= 3:
                    print(f"  [warn] 单条写台账失败 {row[0][:70]}: {str(e2)[:100]}", flush=True)
        print(f"  [warn] 逐条写完 good={good} bad={bad}", flush=True)

    def handle(url):
        if os.path.exists(icon_abspath(url)):
            return {"url": url, "state": "skip", "via": "disk"}
        res = fetch_icon(url, timeout=args.timeout, proxy_timeout=args.proxy_timeout)
        res["url"] = url
        if res.get("state") == "ok" and res.get("data"):
            try:
                write_png(url, res["data"])
            except Exception as e:
                res["state"] = "error"
                res["error"] = "write_fail:%s" % e
        return res

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i in range(0, total, batch_size):
            batch = todo[i : i + batch_size]
            futures = {pool.submit(handle, u): u for u in batch}
            for fut in as_completed(futures):
                done += 1
                try:
                    r = fut.result()
                except Exception as e:
                    err_n += 1
                    continue
                url = r["url"]
                st = r.get("state") or "error"
                if st == "ok":
                    ok_n += 1
                    pending.append((url, icon_hash(url), "png",
                                    len(r.get("data") or b""), "ok",
                                    r.get("via"), r.get("http_status"), None))
                elif st == "skip":
                    skip_n += 1
                    # skip 也写台账，避免下次重复尝试 SVG 之类。
                    # 注意 ext/bytes 是 NOT NULL：必须显式给值（传 None 会整批回滚）。
                    pending.append((url, icon_hash(url), "png", 0, "skip",
                                    r.get("via"), r.get("http_status"),
                                    (r.get("error") or "")[:200] or None))
                else:
                    err_n += 1
                    pending.append((url, icon_hash(url), "png", 0, "error",
                                    r.get("via"), r.get("http_status"),
                                    (r.get("error") or "unknown")[:200]))
                if done % 200 == 0:
                    el = time.time() - t0
                    print(f"进度 {done}/{total} ({done*100.0/total:.1f}%) "
                          f"ok={ok_n} err={err_n} skip={skip_n} {done/max(el,1):.1f}/s",
                          flush=True)
                    flush()
            flush()

    el = time.time() - t0
    print(f"完成！耗时 {el:.0f}s，新落盘 ok={ok_n} 失败={err_n} 跳过={skip_n}", flush=True)

    cur.execute("SELECT state, COUNT(*) FROM station_icons GROUP BY state ORDER BY COUNT(*) DESC")
    for st, n in cur.fetchall():
        print(f"  台账 {st:6s} {n:6d}", flush=True)

    cur.close()
    conn.close()


if __name__ == "__main__":
    main()
