#!/usr/bin/env python3
"""
BR 电台响度检测脚本
使用 ffmpeg volumedetect 测量每个电台音频流的平均响度 (dBFS)，
将结果写入 loudness_db / loudness_measured_at 字段。

客户端收到此数据后可瞬间预置增益，跳过 ~2 秒收敛期。

用法:
  python3 measure_loudness.py                    # 全量检测
  python3 measure_loudness.py --limit 500        # 只检测 500 条
  python3 measure_loudness.py --workers 10       # 10 并发
  python3 measure_loudness.py --timeout 20       # 20 秒超时
  python3 measure_loudness.py --skip-measured    # 跳过已有数据
  python3 measure_loudness.py --dry-run          # 仅测试不写库
"""

import argparse
import asyncio
import logging
import platform
import re
import sys
import time
from datetime import datetime

import psycopg2
import psycopg2.extras

from db_config import get_conn

# ============================================================
# 配置
# ============================================================

DEFAULT_CONCURRENCY = 5          # ffmpeg 比 HTTP 请求开销大，并发不宜太高
DEFAULT_TIMEOUT = 20             # 秒
SAMPLE_DURATION = 10             # 采样秒数

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("loudness")

NULL_DEVICE = "NUL" if platform.system() == "Windows" else "/dev/null"


# ============================================================
# ffmpeg 可用性检查
# ============================================================

def check_ffmpeg():
    """检查 ffmpeg 是否可用，不可用则退出"""
    import shutil
    if shutil.which("ffmpeg") is None:
        logger.error("❌ ffmpeg 未安装，请先安装 ffmpeg")
        logger.error("   Ubuntu/Debian: sudo apt install ffmpeg")
        logger.error("   CentOS/RHEL:   sudo yum install ffmpeg")
        logger.error("   macOS:         brew install ffmpeg")
        sys.exit(1)


# ============================================================
# 数据库操作
# ============================================================

def get_rotate_stations(pct=5):
    """获取已测量活跃电台的随机样本用于轮换检测

    Args:
        pct: 百分比 (0-100)，如 5 表示取 5%
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 先获取总数
            cur.execute("""
                SELECT COUNT(*) FROM stations
                WHERE loudness_db IS NOT NULL
                  AND is_active = TRUE
            """)
            total = cur.fetchone()["count"]
            if total == 0:
                return [], 0

            count = max(1, round(total * pct / 100))
            cur.execute("""
                SELECT id, url, url_resolved FROM stations
                WHERE loudness_db IS NOT NULL
                  AND is_active = TRUE
                ORDER BY RANDOM()
                LIMIT %s
            """, (count,))
            rows = cur.fetchall()
            return rows, total
    finally:
        conn.close()


def get_stations(limit=None, skip_measured=False, smart=False):
    """获取待检测的电台列表

    Args:
        limit: 最多检测条数
        skip_measured: 跳过已有数据的电台
        smart: 智能筛选 — 英语前500 + 其它语种前100（按点击量排序）
    """
    conn = get_conn()
    try:
        if smart:
            # 智能筛选：英语 top 500，其它语种 top 100
            where_extra = ""
            if skip_measured:
                where_extra = ("AND (loudness_db IS NULL OR loudness_measured_at IS NULL "
                               "OR loudness_measured_at < NOW() - INTERVAL '7 days')")

            sql = f"""
                SELECT id, url, url_resolved FROM (
                    SELECT id, url, url_resolved, language,
                        ROW_NUMBER() OVER (
                            PARTITION BY language
                            ORDER BY clickcount DESC NULLS LAST
                        ) AS rn
                    FROM stations
                    WHERE url IS NOT NULL AND url != ''
                    {where_extra}
                ) ranked
                WHERE (LOWER(language) IN ('english', 'en') AND rn <= 500)
                   OR (LOWER(language) NOT IN ('english', 'en') AND rn <= 100)
                ORDER BY rn, language
            """
            if limit:
                sql += f" LIMIT {limit}"

            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(sql)
                rows = cur.fetchall()
            return rows
        else:
            # 原始逻辑：顺序扫描
            conditions = ["url IS NOT NULL", "url != ''"]
            params = []

            if skip_measured:
                conditions.append(
                    "(loudness_db IS NULL OR loudness_measured_at IS NULL "
                    "OR loudness_measured_at < NOW() - INTERVAL '7 days')"
                )

            where = "WHERE " + " AND ".join(conditions)
            sql = f"SELECT id, url, url_resolved FROM stations {where} ORDER BY id DESC"
            if limit:
                sql += f" LIMIT {limit}"

            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(sql, params)
                rows = cur.fetchall()
            return rows
    finally:
        conn.close()


def update_loudness(conn, results):
    """批量更新响度检测结果，同步计算 gain_db = -13 - loudness_db"""
    now = datetime.now()
    with conn.cursor() as cur:
        for r in results:
            if r["loudness_db"] is not None:
                gain_db = round(-13.0 - r["loudness_db"], 1)
                cur.execute(
                    """UPDATE stations
                       SET loudness_db = %s,
                           loudness_measured_at = %s,
                           gain_db = %s,
                           updated_at = NOW()
                       WHERE id = %s""",
                    (r["loudness_db"], now, gain_db, r["id"]),
                )
    conn.commit()


# ============================================================
# 单个电台响度测量
# ============================================================

async def measure_one(station, timeout):
    """使用 ffmpeg volumedetect 测量单个电台的响度"""
    url = station.get("url_resolved") or station.get("url") or ""
    sid = station["id"]

    result = {"id": sid, "loudness_db": None}

    if not url:
        return result

    cmd = [
        "ffmpeg", "-y",
        "-t", str(SAMPLE_DURATION),
        "-i", url,
        "-af", "volumedetect",
        "-f", "null", NULL_DEVICE,
    ]

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        try:
            _, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return result

        output = stderr.decode("utf-8", errors="replace")

        # 解析 mean_volume: -15.3 dB
        match = re.search(r"mean_volume:\s*([-\d.]+)\s*dB", output)
        if match:
            result["loudness_db"] = round(float(match.group(1)), 1)
    except FileNotFoundError:
        logger.error("ffmpeg 不可用，请先安装")
        raise
    except asyncio.CancelledError:
        pass
    except Exception as e:
        logger.debug(f"  [{sid}] ffmpeg 异常: {e}")

    return result


# ============================================================
# 并发执行
# ============================================================

async def run_measurements(stations, concurrency, timeout, dry_run=False):
    """并发测量所有电台的响度"""
    total = len(stations)
    ok_count = 0
    fail_count = 0
    results = []

    conn = None if dry_run else get_conn()
    semaphore = asyncio.Semaphore(concurrency)

    async def bounded_measure(station):
        async with semaphore:
            return await measure_one(station, timeout)

    start_time = time.monotonic()

    for i in range(0, total, concurrency):
        batch = stations[i : i + concurrency]
        tasks = [bounded_measure(s) for s in batch]
        batch_results = await asyncio.gather(*tasks)

        batch_ok = sum(1 for r in batch_results if r["loudness_db"] is not None)
        ok_count += batch_ok
        fail_count += len(batch) - batch_ok

        # 入库
        if not dry_run and conn:
            update_loudness(conn, batch_results)

        elapsed = time.monotonic() - start_time
        rate = (i + len(batch)) / elapsed if elapsed > 0 else 0
        eta = (total - i - len(batch)) / rate if rate > 0 else 0

        logger.info(
            f"  [{i + len(batch):>5}/{total}] "
            f"OK={batch_ok:>3} FAIL={len(batch) - batch_ok:>3} "
            f"({rate:.1f}/s, ETA {eta:.0f}s)"
        )

    if conn:
        conn.close()

    elapsed = time.monotonic() - start_time
    logger.info(f"完成: {ok_count} 成功, {fail_count} 失败, 耗时 {elapsed:.0f}s")
    return ok_count, fail_count


# ============================================================
# 主流程
# ============================================================

def main():
    parser = argparse.ArgumentParser(description="BR 电台响度检测 (ffmpeg volumedetect)")
    parser.add_argument("--limit", type=int, default=0, help="检测数量限制")
    parser.add_argument("--workers", type=int, default=DEFAULT_CONCURRENCY, help="并发数")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="单次超时秒数")
    parser.add_argument("--skip-measured", action="store_true", help="跳过已有响度数据的")
    parser.add_argument("--smart", action="store_true",
                        help="智能筛选：英语点击量前500 + 其它语种前100")
    parser.add_argument("--rotate-pct", type=float, default=0,
                        help="对已有数据的活跃电台按百分比随机轮换检测 (0-100)")
    parser.add_argument("--dry-run", action="store_true", help="仅测试不写库")
    args = parser.parse_args()

    # 检查 ffmpeg 是否安装
    check_ffmpeg()

    logger.info("=" * 60)
    logger.info("BR 电台响度检测")
    logger.info(f"  并发: {args.workers}  超时: {args.timeout}s  采样: {SAMPLE_DURATION}s"
                f"  {'[SMART]' if args.smart else ''}"
                f"  {'[DRY-RUN]' if args.dry_run else ''}")

    # 获取待检测电台
    stations = get_stations(
        limit=args.limit or None,
        skip_measured=args.skip_measured,
        smart=args.smart,
    )

    # 如果有 --rotate-pct，额外获取已测量电台的随机样本
    rotate_stations = []
    rotate_total = 0
    if args.rotate_pct > 0:
        rotate_stations, rotate_total = get_rotate_stations(pct=args.rotate_pct)
        if rotate_stations:
            existing_ids = {s["id"] for s in stations}
            for s in rotate_stations:
                if s["id"] not in existing_ids:
                    stations.append(s)
            logger.info(f"  轮换检测: {len(rotate_stations)}/{rotate_total} ({args.rotate_pct}%)")

    logger.info(f"  待检测总计: {len(stations)} 条")

    if not stations:
        logger.info("无数据，退出")
        return 0

    # 执行检测
    asyncio.run(run_measurements(stations, args.workers, args.timeout, args.dry_run))

    return 0


if __name__ == "__main__":
    sys.exit(main())
