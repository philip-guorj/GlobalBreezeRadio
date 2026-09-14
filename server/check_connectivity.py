#!/usr/bin/env python3
"""
BR 连通性检测脚本
异步并发检测电台流地址的连通状态和延迟，更新 delay_ms

注意: lastcheckok（电台是否有效）已改由 verify_audio.py 以"实际能否解码出声"
为准独占维护，本脚本不再写入，只负责采集 HTTP 延迟。

用法:
  python3 check_connectivity.py                   # 检测所有电台（全量）
  python3 check_connectivity.py --limit 500        # 只检测 500 条
  python3 check_connectivity.py --workers 30       # 30 并发
  python3 check_connectivity.py --timeout 8        # 8 秒超时
  python3 check_connectivity.py --country CN       # 仅检测某国家
  python3 check_connectivity.py --dry-run          # 仅测试不写库
"""

import argparse
import asyncio
import logging
import sys
import time
from datetime import datetime

import aiohttp
import psycopg2
import psycopg2.extras

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn

DEFAULT_CONCURRENCY = 20
DEFAULT_TIMEOUT = 8  # 秒
DEFAULT_BATCH = 5000

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("check")


# ============================================================
# 数据库操作
# ============================================================

def get_stations(limit=None, country=None, skip_checked=False):
    """从数据库获取待检测的电台列表"""
    conn = get_conn()
    try:
        conditions = ["url IS NOT NULL", "url != ''"]
        params = []

        if country:
            conditions.append("countrycode = %s")
            params.append(country.upper())

        if skip_checked:
            conditions.append("(lastchecktime IS NULL OR lastchecktime < NOW() - INTERVAL '24 hours')")

        where = "WHERE " + " AND ".join(conditions)
        sql = f"SELECT id, station_uuid, url, url_resolved FROM stations {where} ORDER BY id DESC"
        if limit:
            sql += f" LIMIT {limit}"

        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = cur.fetchall()
        return rows
    finally:
        conn.close()


def update_stations(conn, results):
    """批量更新检测结果，同时写入 user_delay_reports 纳入用户聚合

    注意: 本脚本【不再维护 lastcheckok】。
    lastcheckok 是"电台是否有效"的唯一权威标记，已改由 verify_audio.py 以
    "实际能否解码出声"为准独占写入。此处只采集 HTTP 延迟（delay_ms），
    否则 HTTP 200 会覆盖掉出声判定，导致"绿点但无声"回归。
    """
    with conn.cursor() as cur:
        for r in results:
            # server_check 的结果也写入 user_delay_reports，作为中位数计算的一份子
            suid = r.get("station_uuid")
            if suid:
                cur.execute(
                    """INSERT INTO user_delay_reports (station_uuid, delay_ms, success, source, client_ip, reported_at)
                       VALUES (%s, %s, %s, 'server_check', '127.0.0.1', NOW())""",
                    (suid, r["delay_ms"], r["ok"]),
                )
            cur.execute(
                """UPDATE stations 
                   SET delay_ms = %s, lastchecktime = NOW(), updated_at = NOW()
                   WHERE id = %s""",
                (r["delay_ms"], r["id"]),
            )
    conn.commit()


# ============================================================
# 异步检测
# ============================================================

async def check_one(session, station, timeout):
    """检测单个电台的连通性和延迟"""
    url = station.get("url_resolved") or station.get("url") or ""
    sid = station["id"]

    result = {"id": sid, "station_uuid": station.get("station_uuid"), "ok": False, "delay_ms": 0}

    if not url:
        return result

    start = time.monotonic()
    try:
        timeout_obj = aiohttp.ClientTimeout(total=timeout, connect=timeout * 0.6)
        async with session.get(
            url,
            timeout=timeout_obj,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Icy-MetaData": "0",  # 不要元数据，减少数据量
            },
            # 只读一点数据就断开，节省带宽
        ) as resp:
            if resp.status == 200:
                # 读取前 8KB 确认真的在传输音频数据
                chunk = await resp.content.read(8192)
                if len(chunk) > 0:
                    elapsed = (time.monotonic() - start) * 1000
                    result["ok"] = True
                    result["delay_ms"] = int(elapsed)
            elif resp.status in (401, 403):
                # 需要认证/禁止访问 — 流可能还在但是隐藏了
                elapsed = (time.monotonic() - start) * 1000
                result["ok"] = True  # 保守标记为在线
                result["delay_ms"] = int(elapsed)
    except asyncio.TimeoutError:
        pass
    except aiohttp.ClientConnectorError:
        # 连接失败 — 确实不可用
        pass
    except Exception:
        pass

    return result


async def run_checks(stations, concurrency, timeout, dry_run=False):
    """并发检测所有电台"""
    total = len(stations)
    ok_count = 0
    fail_count = 0
    results = []

    conn = None if dry_run else get_conn()

    semaphore = asyncio.Semaphore(concurrency)
    batch_results = []

    async def bounded_check(station):
        async with semaphore:
            return await check_one(session, station, timeout)

    connector = aiohttp.TCPConnector(limit=concurrency + 10, force_close=True)
    async with aiohttp.ClientSession(connector=connector) as session:
        start_time = time.monotonic()

        for i in range(0, total, 100):
            batch = stations[i : i + 100]
            tasks = [bounded_check(s) for s in batch]

            batch_results = await asyncio.gather(*tasks)

            # 统计
            batch_ok = sum(1 for r in batch_results if r["ok"])
            ok_count += batch_ok
            fail_count += len(batch) - batch_ok

            # 入库
            if not dry_run and conn:
                update_stations(conn, batch_results)

            elapsed = time.monotonic() - start_time
            rate = (i + len(batch)) / elapsed if elapsed > 0 else 0
            eta = (total - i - len(batch)) / rate if rate > 0 else 0

            logger.info(
                f"  [{i + len(batch):>5}/{total}] "
                f"OK={batch_ok:>3} FAIL={len(batch) - batch_ok:>3} "
                f"({rate:.0f}/s, ETA {eta:.0f}s)"
            )

    if conn:
        conn.close()

    elapsed = time.monotonic() - start_time
    logger.info(f"完成: {ok_count} 在线, {fail_count} 离线, 耗时 {elapsed:.0f}s")
    return ok_count, fail_count


# ============================================================
# 主流程
# ============================================================

def main():
    parser = argparse.ArgumentParser(description="BR 电台连通性检测")
    parser.add_argument("--limit", type=int, default=0, help="检测数量限制")
    parser.add_argument("--workers", type=int, default=DEFAULT_CONCURRENCY, help="并发数")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="超时秒数")
    parser.add_argument("--country", help="仅检测某国家")
    parser.add_argument("--skip-checked", action="store_true", help="跳过24h内已检测的")
    parser.add_argument("--dry-run", action="store_true", help="仅测试不写库")
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 电台连通性检测")
    logger.info(f"  并发: {args.workers}  超时: {args.timeout}s  {'[DRY-RUN]' if args.dry_run else ''}")

    # 获取待检测电台
    stations = get_stations(
        limit=args.limit or None,
        country=args.country,
        skip_checked=args.skip_checked,
    )
    logger.info(f"  待检测: {len(stations)} 条")

    if not stations:
        logger.info("无数据，退出")
        return 0

    # 执行检测
    asyncio.run(run_checks(stations, args.workers, args.timeout, args.dry_run))

    # 统计汇总
    if not args.dry_run:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) FROM stations WHERE lastcheckok = true")
                online = cur.fetchone()[0]
                cur.execute("SELECT count(*) FROM stations")
                total = cur.fetchone()[0]
                cur.execute(
                    "SELECT avg(delay_ms)::int, min(delay_ms), max(delay_ms) FROM stations WHERE delay_ms > 0"
                )
                avg_delay, min_delay, max_delay = cur.fetchone()
            logger.info(
                f"  汇总: {online}/{total} 在线 ({online*100//total if total else 0}%) "
                f"延迟 avg={avg_delay}ms min={min_delay}ms max={max_delay}ms"
            )
        finally:
            conn.close()

    return 0


if __name__ == "__main__":
    sys.exit(main())
