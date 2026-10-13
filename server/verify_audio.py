#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BR 电台"出声"验证 —— 以"实际能解码出音频"为有效性标准，维护 lastcheckok。

背景: check_connectivity.py 原先以"HTTP 200 且读到>0字节"为在线标准，导致大量
"绿点但无声"的假在线（401/403 还被保守判为在线）。本脚本用 ffmpeg 实际解码，
以是否出声作为唯一判据。

落库字段:
  audio_ok           true=出声 / false=确认无效 / NULL=本轮证据不足
  audio_verified_at  本轮验证时间
  audio_fail_reason  判定原因（便于复盘）
  lastcheckok        同步为出声结论；证据不足(unknown)时保持原值不变

权责: 本脚本是 lastcheckok 的唯一写入者。check_connectivity.py 只采 delay_ms。

用法:
  python3 verify_audio.py --scope precise --workers 12       # 精确打击(假在线+疑似源)
  python3 verify_audio.py --scope all --workers 12           # 全量(跳过7天内已验证)
  python3 verify_audio.py --scope stale --stale-days 7       # 仅超期未验证
  python3 verify_audio.py --scope ok-sample --dry-run        # 自测:对照组应100%出声
  python3 verify_audio.py --scope dead-sample --dry-run      # 自测:已知死源应100%判死
"""

import argparse
import asyncio
import logging
import sys
import time
from collections import Counter
from datetime import datetime

import psycopg2.extras

from db_config import get_conn
from audio_probe import (VERDICT_ALIVE, VERDICT_DEAD, VERDICT_UNKNOWN,
                         probe_and_judge, SAMPLE_DURATION, DEFAULT_TIMEOUT,
                         SILENCE_RMS)

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(message)s",
                    datefmt="%Y-%m-%d %H:%M:%S")
logger = logging.getLogger("verify_audio")

# url_resolved 常为空字符串（非 NULL），必须 nullif 后回退 url —— 否则会把空串喂给 ffmpeg
URL_EXPR = "COALESCE(NULLIF(BTRIM(url_resolved), ''), BTRIM(url), '')"
HAS_URL = URL_EXPR + " <> ''"

# 复用内容分析的解码结果：analyze_audio_content 用 15s@44.1kHz 解码得到 audio_rms，
# 回归实验证明 rms 在 16k/44.1k 之间差异仅 ~1%，且 15s 样本比本脚本的 8s 更长；
# 因此 audio_rms >= SILENCE_RMS 且足够新鲜时，可直接判定"出声"，省掉一次 ffmpeg 解码。
REUSE_MAX_AGE_H = 6

SCOPES = {
    # 精确打击：标在线但"从未解码成功"或"解出来是静音"，以及已知的可疑源
    "precise": (
        "lastcheckok IS TRUE AND (COALESCE(audio_analysis_count,0) = 0 "
        "OR audio_type = 'silence' OR url ILIKE %s OR url ILIKE %s)",
        ["%hamropatro%", "%.nsv"],
    ),
    "all": (None, []),      # 全量（仅按 HAS_URL 过滤）
    "stale": (None, []),    # 全量 + 超期条件（见 build_where）
    "ok-sample": (
        "COALESCE(audio_analysis_count,0) > 0 AND COALESCE(audio_type,'') <> 'silence'",
        [],
    ),
    "dead-sample": ("url ILIKE %s", ["%hamropatro%"]),
}


def build_where(scope, stale_days, skip_verified):
    """返回 (where_sql, params)。全走参数化，避免 % 转义歧义"""
    conds = [HAS_URL]
    params = []
    extra, extra_params = SCOPES[scope]
    if extra:
        conds.append("(%s)" % extra)
        params.extend(extra_params)
    # precise 也支持跳过近期已验证，否则中断重跑会重复验证已完成的样本
    if skip_verified and scope in ("all", "stale", "precise"):
        conds.append("(audio_verified_at IS NULL "
                     "OR audio_verified_at < NOW() - INTERVAL %s)")
        params.append("%d days" % stale_days)
    if scope == "ok-sample":
        conds.append("lastcheckok IS TRUE")
    return " AND ".join(conds), params


def get_stations(scope, limit=None, stale_days=7, skip_verified=True):
    where, params = build_where(scope, stale_days, skip_verified)
    order = "random()" if scope in ("ok-sample", "dead-sample") else "id"
    sql = ("SELECT id, station_uuid, name, %s AS probe_url, "
           "audio_rms, audio_analyzed_at FROM stations "
           "WHERE %s ORDER BY %s" % (URL_EXPR, where, order))
    if limit:
        sql += " LIMIT %d" % limit
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            return cur.fetchall()
    finally:
        conn.close()


def _reuse_verdict(st, max_age_h):
    """若内容分析近期已解出可闻音频，直接复用为 alive，省掉一次 ffmpeg 解码。

    返回 (verdict, ok, reason) 或 None（None = 证据不足，仍走 ffmpeg 探测）。
    保守约束：
      - 只有 rms >= SILENCE_RMS 才复用；疑似静音一律交给 ffmpeg 复测（保留原重试逻辑）
      - 只在 max_age_h 小时内有效（电台随时可能下线，过期数据不作数）
      - 时间戳为 NULL / 解析异常一律不复用
    """
    if max_age_h <= 0:
        return None
    rms = st.get("audio_rms")
    at = st.get("audio_analyzed_at")
    if rms is None or at is None:
        return None
    try:
        rms = float(rms)
    except (TypeError, ValueError):
        return None
    if rms < SILENCE_RMS:
        return None
    now = datetime.now(at.tzinfo) if at.tzinfo is not None else datetime.now()
    age_h = (now - at).total_seconds() / 3600.0
    if age_h < 0 or age_h > max_age_h:
        return None
    return VERDICT_ALIVE, True, "reuse_rms=%.4f(%.1fh)" % (rms, age_h)


def write_batch(conn, rows):
    """rows: [(audio_ok_or_None, reason, lastcheckok_or_None, id), ...]

    必须与下方 SQL 的占位符顺序严格一致：
      audio_ok=%s, audio_fail_reason=%s, lastcheckok=COALESCE(%s,...), WHERE id=%s
    """
    with conn.cursor() as cur:
        psycopg2.extras.execute_batch(cur, """
            UPDATE stations SET
                audio_ok = %s,
                audio_verified_at = NOW(),
                audio_fail_reason = %s,
                lastcheckok = COALESCE(%s, lastcheckok),
                updated_at = NOW()
            WHERE id = %s
        """, rows)
    conn.commit()


async def run_verify(stations, args):
    total = len(stations)
    conn = None if args.dry_run else get_conn()
    sem = asyncio.Semaphore(args.workers)
    stats, reasons = Counter(), Counter()
    reused = 0
    start = time.monotonic()
    done = 0

    async def work(st):
        nonlocal reused
        async with sem:
            got = _reuse_verdict(st, args.reuse_max_age)
            if got is not None:
                reused += 1
                return st, got[0], got[1], got[2]
            verdict, ok, reason, _f, _s = await probe_and_judge(
                st["probe_url"], args.timeout, args.duration)
            return st, verdict, ok, reason

    try:
        for i in range(0, total, args.workers * 2):
            if time.monotonic() - start >= args.max_run_time:
                logger.info("⏰ 达到最大运行时间(%ds)，已处理 %d/%d，下次续跑",
                            args.max_run_time, done, total)
                break
            batch = stations[i:i + args.workers * 2]
            results = await asyncio.gather(*[work(s) for s in batch])

            rows = []
            for st, verdict, ok, reason in results:
                stats[verdict] += 1
                stats["lastcheckok→%s" % ok] += 1
                reasons["ok" if verdict == VERDICT_ALIVE
                        else (reason.split("(")[0] or "unknown")] += 1
                if args.verbose:
                    logger.info("  [%s] %-8s %-16s %s",
                                st["id"], verdict, reason, (st["probe_url"] or "")[:66])
                rows.append((
                    True if verdict == VERDICT_ALIVE else
                    (False if verdict == VERDICT_DEAD else None),
                    (("ok " + reason) if verdict == VERDICT_ALIVE else reason)[:120],
                    ok,
                    st["id"],
                ))
            if conn:
                write_batch(conn, rows)

            done += len(batch)
            elapsed = time.monotonic() - start
            eta = (total - done) / (done / elapsed) if elapsed > 0 and done else 0
            logger.info("  [%5d/%d] 出声=%d 无效=%d 未定=%d 复用=%d (%.1f/s, ETA %.0fs)",
                        done, total, stats[VERDICT_ALIVE], stats[VERDICT_DEAD],
                        stats[VERDICT_UNKNOWN], reused,
                        done / elapsed if elapsed else 0, eta)
    finally:
        if conn:
            conn.close()

    logger.info("=" * 62)
    logger.info("完成 %d 条，耗时 %.0fs%s", done, time.monotonic() - start,
                "  [DRY-RUN 未写库]" if args.dry_run else "")
    logger.info("  出声(alive)=%d  无效(dead)=%d  证据不足(unknown)=%d",
                stats[VERDICT_ALIVE], stats[VERDICT_DEAD], stats[VERDICT_UNKNOWN])
    logger.info("  其中复用内容分析 rms 免解码 = %d 条 (%.0f%%)，实解码 %d 条",
                reused, (reused / done * 100) if done else 0, done - reused)
    logger.info("  原因分布: %s", dict(reasons.most_common(12)))
    return stats


def self_test_check(scope, stats, total):
    """自测断言：对照组应高出声率；已知死源应高判死率"""
    if not total:
        logger.error("❌ 自测失败：未取到样本")
        return False
    if scope == "ok-sample":
        rate = stats[VERDICT_ALIVE] / total
        ok = rate >= 0.80
        logger.info("%s 自测(对照组出声率): %.0f%% (阈值80%%)", "✅" if ok else "❌", rate * 100)
        return ok
    rate = stats[VERDICT_DEAD] / total
    ok = rate >= 0.80
    logger.info("%s 自测(已知死源判死率): %.0f%% (阈值80%%)", "✅" if ok else "❌", rate * 100)
    return ok


def main():
    p = argparse.ArgumentParser(description="BR 电台出声验证（以实际出声为有效标准）")
    p.add_argument("--scope", default="precise", choices=list(SCOPES), help="样本范围")
    p.add_argument("--limit", type=int, default=0, help="数量限制")
    p.add_argument("--workers", type=int, default=12, help="并发数")
    p.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="单次探测超时(秒)")
    p.add_argument("--duration", type=int, default=SAMPLE_DURATION, help="解码秒数")
    p.add_argument("--stale-days", type=int, default=7, help="超过N天未验证则重测")
    p.add_argument("--no-skip-verified", action="store_true", help="不跳过已近期验证的")
    p.add_argument("--max-run-time", type=int, default=3600, help="最大运行秒数")
    p.add_argument("--dry-run", action="store_true", help="不写库")
    p.add_argument("--verbose", action="store_true", help="打印每条明细")
    p.add_argument("--reuse-max-age", type=int, default=REUSE_MAX_AGE_H,
                   help="复用内容分析 rms 的最大时效(小时)，0=禁用复用")
    args = p.parse_args()
    args.reuse_rms = args.reuse_max_age > 0

    logger.info("=" * 62)
    logger.info("BR 电台出声验证 | scope=%s workers=%d duration=%ds%s",
                args.scope, args.workers, args.duration,
                "  [DRY-RUN]" if args.dry_run else "")
    logger.info("rms 复用: %s", ("ON (<=%dh)" % args.reuse_max_age) if args.reuse_rms else "OFF")

    stations = get_stations(args.scope, args.limit or None,
                            args.stale_days, not args.no_skip_verified)
    logger.info("待验证: %d 条", len(stations))
    if not stations:
        logger.info("无数据，退出")
        return 0

    stats = asyncio.run(run_verify(stations, args))

    if args.scope in ("ok-sample", "dead-sample"):
        return 0 if self_test_check(args.scope, stats, len(stations)) else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
