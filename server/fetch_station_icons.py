#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""电台图标预取 worker：把活跃电台的 favicon 抓回本地并统一转 PNG。

背景（实测依据）：
  - 客户端 <img> 直连第三方 favicon 成功率仅约 57%（模拟 Android WebView 测 170 条），
    upload.wikimedia.org 等源在移动网络完全不可达；
  - 前端把单次失败放大为「整域名 24h 拉黑」，i.ibb.co(884台)/cdn-profiles.tunein.com(481台)
    一挂即牵连同域数百台；
  - 服务器侧同样抽样，三出口最优覆盖率 93%，明显强于客户端。
  故改为「服务端预取 + CDN 静态分发」，前端只请求自家域名。

用法：
  python3 fetch_station_icons.py --limit 40            # 小批试跑
  python3 fetch_station_icons.py --workers 16          # 全量
  python3 fetch_station_icons.py --retry-errors        # 只重跑 error 态
  python3 fetch_station_icons.py --report              # 只看台账统计，不抓取

可安全重复执行：已 ok 的 URL 不会重抓（断点续跑）。
"""

import argparse
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime

sys.path.insert(0, "/home/ubuntu")

from icon_fetcher import (  # noqa: E402
    ICON_ROOT, fetch_icon, icon_abspath, icon_hash, icon_relpath,
    resolve_verdict, write_png,
)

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
    print("[%s] %s" % (datetime.now().strftime("%H:%M:%S"), msg), flush=True)


# ------------------------------------------------------------------ 任务集
def ok_but_missing(cur):
    """台账 state=ok 但磁盘文件不存在 —— 「静默损坏」的条目。

    历史成因：早期第三出口 render（美国）抓成功后落盘，该出口 2026-09 被摘除后
    那批文件在磁盘上丢失（实测 840/845 丢失），台账却仍记 ok。而 ok 是终态，
    正常选择逻辑永不重抓 —— 这些电台只能永远显示默认图标，且没有任何告警。
    因此每次运行都做一次存在性核对（两万次 stat，亚秒级），把丢失的补回。
    """
    cur.execute("SELECT favicon_url FROM station_icons WHERE state = 'ok'")
    out = []
    for (u,) in cur.fetchall():
        if not u:
            continue
        try:
            if not os.path.exists(icon_abspath(u)):
                out.append(u)
        except Exception:  # noqa: BLE001
            continue
    return out


def load_targets(cur, args):
    """待抓 URL：活跃电台中形如 http(s) 的 favicon，去掉 worker 不处理的 SVG。

    台账里 ok / miss / skip 都算终态不再重抓：miss 是「源站已明确拒绝」
    （命中 icon_fetcher.FINAL_4XX 的 402/404/410/451），
    skip 是「内容本来就不是图标」或「该 URL 本身就是个网页」。
    只有 error（网络异常/超时/5xx/403/429）默认不重抓，需显式加 --retry-errors。
    这样断点续跑语义才干净，也不会在第二轮白跑几千条。

    注意：终态证据必须跨三个出口累积。render 代理会把上游任何非 2xx 一律转成
    502，若只用最后一个出口的状态下结论，direct/tencent 拿到的 404 会被 502 盖掉，
    miss 就退化成 error —— 2026-09-20 那轮 2633 条「HTTP 502」白跑重试正是这么来的。
    """
    sql = """
        SELECT DISTINCT s.favicon
        FROM stations s
        LEFT JOIN station_icons i ON i.favicon_url = s.favicon
        WHERE s.is_active = true
          AND s.favicon ~* '^https?://'
          AND s.favicon !~* '\\.svg($|\\?)'
          AND (i.favicon_url IS NULL
               OR (%s AND i.state = 'error'))
        ORDER BY 1
    """
    if args.heal_missing:
        urls = ok_but_missing(cur)
        log("--heal-missing：台账 ok 但文件缺失 %d 条" % len(urls))
        if args.limit:
            urls = urls[:args.limit]
        return urls

    cur.execute(sql, (bool(args.retry_errors),))
    urls = [r[0] for r in cur.fetchall()]

    # 自愈：把「台账 ok 但文件缺失」的追加进来（详见 ok_but_missing 注释）
    missing = ok_but_missing(cur)
    if missing:
        log("⚠️ 台账 ok 但文件缺失 %d 条，已追加到本轮重抓" % len(missing))
        seen = set(urls)
        urls.extend(u for u in missing if u not in seen)

    if args.limit:
        urls = urls[:args.limit]
    return urls


# ------------------------------------------------------------------ 单条处理
def handle(url, args):
    """单条处理。DNS 分三档，避免把「解析超时」误判成「主机不存在」：
      内网/解析不了(host 不存在) → skip(终态)
      解析超时                   → error(可重试)"""
    verdict, detail = resolve_verdict(url)
    if verdict in ("private", "dns_fail"):
        return {"url": url, "state": "skip", "via": None, "http_status": None,
                "error": "%s:%s" % (verdict, detail), "data": None}
    if verdict == "dns_timeout":
        return {"url": url, "state": "error", "via": None, "http_status": None,
                "error": "dns_timeout", "data": None}
    res = fetch_icon(url, timeout=args.timeout, proxy_timeout=args.proxy_timeout)
    res["url"] = url
    return res


# ------------------------------------------------------------------ 主流程
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--timeout", type=float, default=8.0, help="直连超时(秒)")
    ap.add_argument("--proxy-timeout", type=float, default=10.0, dest="proxy_timeout")
    ap.add_argument("--retry-errors", action="store_true", dest="retry_errors")
    ap.add_argument("--heal-missing", action="store_true", dest="heal_missing",
                    help="只重抓「台账 ok 但磁盘文件缺失」的条目（静默损坏修复）")
    ap.add_argument("--dry-run", action="store_true", dest="dry_run",
                    help="只抓不落盘/不写库，用于验证出口与转码")
    ap.add_argument("--report", action="store_true", help="只打印台账统计")
    ap.add_argument("--stall-exit", type=float, default=180.0, dest="stall_exit",
                    help="连续多少秒没有任何一条完成就打印全线程栈并退出(0=关闭)。"
                         "单条最坏约 70s(三出口 8/10/10 ×2 上限 + DNS 3s)，180s 有 "
                         "约 2.5 倍余量，真触发基本可判定为卡死")
    args = ap.parse_args()

    from db_config import get_conn
    from psycopg2.extras import execute_values

    conn = get_conn()
    cur = conn.cursor()

    if args.report:
        report(cur)
        cur.close()
        conn.close()
        return

    urls = load_targets(cur, args)
    log("待抓 URL：%d 条（workers=%d dry_run=%s）" % (len(urls), args.workers, args.dry_run))
    if not urls:
        log("没有待抓任务，退出")
        report(cur)
        cur.close()
        conn.close()
        return

    if not args.dry_run:
        import os
        os.makedirs(ICON_ROOT, exist_ok=True)

    t0 = time.time()
    done = 0
    tally = {"ok": 0, "miss": 0, "error": 0, "skip": 0}
    via_tally = {}
    total_bytes = 0
    pending = []
    failed_sample = []

    def flush():
        if not pending or args.dry_run:
            pending.clear()
            return
        execute_values(cur, UPSERT, pending, page_size=len(pending))
        conn.commit()
        pending.clear()

    def start_watchdog():
        """卡死自曝：连续 stall_exit 秒无任何一条完成，就打印全线程调用栈并退出。

        为什么要有：2 万条要跑 1~1.5h，静默卡死（线程全部堵在 recv 上、控制台干净）
        比直接报错危害大得多 —— 会白等一整轮且无从定位。这里把它变成
        「响亮失败 + 可断点续跑」（台账每 25 条已提交，重跑自动跳过）。
        """
        if args.stall_exit <= 0:
            return
        import os
        import sys as _sys
        import threading
        import traceback

        last = [time.time()]

        def beat():
            last[0] = time.time()

        def guard():
            while True:
                time.sleep(5)
                gap = time.time() - last[0]
                if gap <= args.stall_exit:
                    continue
                log("=" * 62)
                log("❌ 已 %.0f 秒无任何一条完成，判定卡死，打印全线程栈后退出(4)。"
                    % gap)
                frames = _sys._current_frames()
                for th in threading.enumerate():
                    fr = frames.get(th.ident)
                    log("--- 线程 %s (daemon=%s) ---" % (th.name, th.daemon))
                    if fr is not None:
                        traceback.print_stack(fr)
                _sys.stdout.flush()
                os._exit(4)

        threading.Thread(target=guard, name="stall-watchdog", daemon=True).start()
        return beat

    beat = start_watchdog()

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for start in range(0, len(urls), args.workers * 4):
            batch = urls[start:start + args.workers * 4]
            futures = [pool.submit(handle, u, args) for u in batch]
            for fut in as_completed(futures):
                try:
                    r = fut.result()
                except Exception as e:  # noqa: BLE001
                    log("⚠️ 任务异常: %s" % e)
                    continue

                url = r["url"]
                state = r["state"]
                nbytes = 0
                if beat:
                    beat()
                if state == "ok" and not args.dry_run:
                    try:
                        write_png(url, r["data"])
                        nbytes = len(r["data"])
                    except Exception as e:  # noqa: BLE001
                        state, r["state"] = "error", "error"
                        r["error"] = "write_fail: %s" % e
                elif state == "ok":
                    nbytes = len(r["data"])

                if state == "ok":
                    via_tally[r["via"]] = via_tally.get(r["via"], 0) + 1
                    total_bytes += nbytes
                elif state in ("miss", "error") and len(failed_sample) < 12:
                    failed_sample.append((state, r.get("http_status"), (r.get("error") or "")[:60], url))
                tally[state] = tally.get(state, 0) + 1

                pending.append((url, icon_hash(url), "png", nbytes, state,
                                r.get("via"), r.get("http_status"), r.get("error")))
                done += 1

                # 每 25 条打一次心跳：日志静止即代表真的卡住（便于无人值守时判活），
                # 同时顺带提交一次台账，进程被 timeout 杀掉也不丢太多进度。
                if done % 25 == 0:
                    flush()
                    el = time.time() - t0
                    rate = done / el if el else 0
                    eta = (len(urls) - done) / rate if rate else 0
                    log("进度 %d/%d (%.1f%%)  ok=%d miss=%d err=%d skip=%d  "
                        "%.1f/s  已用%.0fs  剩余约%.0fs"
                        % (done, len(urls), done * 100.0 / len(urls), tally["ok"],
                           tally["miss"], tally["error"], tally["skip"],
                           rate, el, eta))
            flush()

    flush()
    el = time.time() - t0
    log("=" * 62)
    log("完成 %d 条，耗时 %.0fs（%.1f/s）" % (done, el, done / el if el else 0))
    log("  ok=%d  miss=%d  error=%d  skip=%d" % (tally["ok"], tally["miss"],
                                                 tally["error"], tally["skip"]))
    log("  出口分布: %s" % (via_tally or "{}"))
    log("  落盘总量: %.1f MB" % (total_bytes / 1048576.0))
    if failed_sample:
        log("  失败样例：")
        for s, code, err, u in failed_sample:
            log("    %-6s http=%-5s %-28s %s" % (s, code, err, u[:76]))

    report(cur)
    cur.close()
    conn.close()


def report(cur):
    log("-" * 62 + "\n台账统计 station_icons:")
    cur.execute("SELECT state, COUNT(*), COALESCE(SUM(bytes),0) FROM station_icons "
                "GROUP BY state ORDER BY 2 DESC")
    for state, n, b in cur.fetchall():
        log("  %-6s %6d 条  %.1f MB" % (state, n, b / 1048576.0))
    cur.execute("SELECT via, COUNT(*) FROM station_icons WHERE state='ok' "
                "GROUP BY via ORDER BY 2 DESC")
    rows = cur.fetchall()
    if rows:
        log("  出口: " + ", ".join("%s=%d" % (v or "?", n) for v, n in rows))
    cur.execute("""SELECT split_part(COALESCE(error,''), ':', 1) AS why, state, COUNT(*)
                   FROM station_icons WHERE state <> 'ok'
                   GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 14""")
    rows = cur.fetchall()
    if rows:
        log("  未成功原因: " + ", ".join("%s/%s=%d" % (w or "?", s, n)
                                       for w, s, n in rows))
    cur.execute("""SELECT COUNT(*) FROM stations s
                   WHERE s.is_active = true AND s.favicon ~* '^https?://'
                     AND s.favicon !~* '\\.svg($|\\?)'""")
    need = cur.fetchone()[0]
    cur.execute("""SELECT COUNT(*) FROM stations s
                   JOIN station_icons i ON i.favicon_url = s.favicon
                   WHERE s.is_active = true AND i.state = 'ok'""")
    cover = cur.fetchone()[0]
    log("  覆盖电台：%d / %d  (%.1f%%)" % (cover, need, cover * 100.0 / max(need, 1)))


if __name__ == "__main__":
    main()
