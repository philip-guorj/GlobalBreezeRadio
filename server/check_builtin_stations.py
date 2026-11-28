#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
备用电台每日可播放性巡检 —— 检查 builtin_stations.json 中的备用电台，
以 HTTP 方式实测延迟并更新 stations.delay_ms（不写 lastcheckok，
lastcheckok 的维护权仍在 verify_audio.py，与本脚本的权责划分一致），
最后输出分类汇总报告并发送邮件。

样本选择:
  1. 从 builtin_stations.json 按语言分组，每组随机抽取 1/3（英语 40→13，
     其他 20→7，合计约 94 条）
  2. 补足：从数据库取未抽到、且距上次检测 >=24h 的 active 电台，
     直到达到 --limit（默认 200）

延迟分级（与 hourly_health 的健康线一致）:
  ok(<=800ms)  warn(800~3000ms)  fail(>3000ms 或超时/连接失败)

用法:
  python3 check_builtin_stations.py                 # 默认 200 条
  python3 check_builtin_stations.py --limit 100     # 只测 100 条
  python3 check_builtin_stations.py --dry-run        # 只探测，不写库不发邮件
"""

import argparse
import asyncio
import json
import logging
import random
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone, timedelta

import aiohttp
import psycopg2.extras

from db_config import get_conn
from check_connectivity import check_one, update_stations

# 服务器端路径（与 crontab 中的脚本路径保持一致）
BUILTIN_FILE = "/var/www/breezeradio/www/builtin_stations.json"
MAIL_SCRIPT = "/home/ubuntu/send_mail.py"
MAIL_TO = "philip.guorj@gmail.com"
BJ = timezone(timedelta(hours=8))

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(message)s",
                    datefmt="%Y-%m-%d %H:%M:%S")
logger = logging.getLogger("check_builtin")


# ============================================================
# 样本选择
# ============================================================

def load_builtin_ids(path):
    """返回备用电台的 (language, station_uuid) 列表"""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for st in data.get("data", []):
        out.append((str(st.get("languagecodes") or st.get("language") or "?").strip().lower(),
                    st.get("station_uuid")))
    return out


def pick_builtin_sample(builtin_list, take_ratio=1.0 / 3.0):
    """每个语言组内随机取 take_ratio，返回 station_uuid 集合"""
    groups = defaultdict(list)
    for lang, uuid in builtin_list:
        if uuid:
            groups[lang].append(uuid)
    picked = set()
    for lang, uuids in groups.items():
        k = max(1, int(len(uuids) * take_ratio))
        picked.update(random.sample(uuids, min(k, len(uuids))))
    return picked


def fetch_candidates(limit, picked_uuids, days=1):
    """
    从数据库取候选:
      A: builtin 抽中的 uuid
      B: 补足——active、有 url、24h 内未检测、未被抽中
    返回行列表 [{id, station_uuid, name, url, url_resolved, languagecodes}, ...]
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            where_extra = ""
            params = []
            if picked_uuids:
                where_extra = ("WHERE is_active = true AND url IS NOT NULL AND url != '' "
                               "AND (station_uuid = ANY(%s::uuid[]) "
                               "OR lastchecktime IS NULL "
                               "OR lastchecktime < NOW() - INTERVAL %s)")
                params = [sorted(picked_uuids), "%d days" % days]
            else:
                where_extra = ("WHERE is_active = true AND url IS NOT NULL AND url != '' "
                               "AND (lastchecktime IS NULL OR lastchecktime < NOW() - INTERVAL %s)")
                params = ["%d days" % days]
            cur.execute(
                "SELECT id, station_uuid, name, url, url_resolved, languagecodes, delay_ms "
                "FROM stations " + where_extra + " LIMIT %s",
                params + [int(limit * 3)],
            )
            rows = cur.fetchall()
        # 抽中优先 + 随机打乱补足，确保样本混合
        rows.sort(key=lambda r: 0 if r["station_uuid"] in picked_uuids else 1)
        random.shuffle(rows)
        return rows[:limit]
    finally:
        conn.close()


def run_checks(stations, concurrency, timeout, dry_run=False):
    """并发检测，返回结果列表 [{id, station_uuid, name, ok, delay_ms}, ...]。

    写库通过 update_stations（只写 delay_ms + user_delay_reports，不碰 lastcheckok，
    与 check_connectivity 的权责划分保持一致——lastcheckok 归 verify_audio.py）。
    """
    total = len(stations)
    conn = None if dry_run else get_conn()
    sem = asyncio.Semaphore(concurrency)
    all_results = []

    async def bounded(session, st):
        async with sem:
            r = await check_one(session, st, timeout)
            r["name"] = st.get("name")  # 报告需要电台名
            return r

    async def main():
        nonlocal all_results
        connector = aiohttp.TCPConnector(limit=concurrency + 10, force_close=True)
        async with aiohttp.ClientSession(connector=connector) as session:
            t0 = time.monotonic()
            for i in range(0, total, 100):
                batch = stations[i:i + 100]
                results = await asyncio.gather(*[bounded(session, s) for s in batch])
                all_results.extend(results)
                b_ok = sum(1 for r in results if r["ok"])
                if not dry_run and conn:
                    update_stations(conn, results)  # 写 delay_ms + user_delay_reports
                elapsed = time.monotonic() - t0
                rate = (i + len(batch)) / elapsed if elapsed > 0 else 0
                eta = (total - i - len(batch)) / rate if rate > 0 else 0
                logger.info("  [%5d/%d] OK=%d FAIL=%d (%.0f/s, ETA %.0fs)",
                            i + len(batch), total, b_ok, len(batch) - b_ok, rate, eta)
                await asyncio.sleep(0.2)  # 批间小憩，降低源站瞬时压力
        if conn:
            conn.close()

    asyncio.run(main())
    ok_count = sum(1 for r in all_results if r["ok"])
    logger.info("完成: %d 在线, %d 离线", ok_count, len(all_results) - ok_count)
    return all_results


# ============================================================
# 报告
# ============================================================

def build_report(results, by_lang, lang_groups):
    """results: 探测结果列表; by_lang: uuid->languagecodes 映射"""
    total = len(results)
    ok = sum(1 for r in results if r["ok"])
    fail = total - ok

    lines = []
    lines.append("─" * 44)
    lines.append(f"📡 备用电台可播放性巡检 {datetime.now(BJ).strftime('%Y-%m-%d %H:%M CST')}")
    lines.append(f"📊 总样本 {total} | 在线 {ok} ({ok * 100 // total if total else 0}%) "
                 f"| 离线 {fail} ({fail * 100 // total if total else 0}%)")
    lines.append("")

    # 延迟分级
    delays = [r["delay_ms"] for r in results if r["ok"] and r["delay_ms"] > 0]
    if delays:
        delays.sort()
        p50 = delays[len(delays) // 2]
        p95 = delays[min(int(len(delays) * 0.95), len(delays) - 1)]
        bins = [(0, 800, "ok"), (800, 3000, "warn"), (3000, 10 ** 9, "fail")]
        dist = Counter()
        for d in delays:
            for lo, hi, name in bins:
                if lo <= d < hi:
                    dist[name] += 1
                    break
        lines.append(f"⏱ 延迟: P50={p50}ms P95={p95}ms | "
                     f"ok(≤800)={dist['ok']} warn(800~3s)={dist['warn']} fail(>3s)={dist['fail']}")
    else:
        lines.append("⏱ 无有效延迟数据")
    lines.append("")

    # 分语种统计
    lines.append("🌐 分语种:")
    # by_lang 为 uuid->lang 映射，语种须取其 values；
    # 旧实现遍历 keys(uuid) 再与 uuid 比对，恒为空集（分语种永远 0/0）
    for lang in sorted(set(by_lang.values())):
        rs = [r for r in results if by_lang.get(r.get("station_uuid") or "") == lang]
        r_ok = sum(1 for r in rs if r["ok"])
        ds = [r["delay_ms"] for r in rs if r["ok"] and r["delay_ms"] > 0]
        avg = int(sum(ds) / len(ds)) if ds else -1
        name = lang if lang in lang_groups.get("lang_names", {}) else lang
        lines.append(f"   {name:<8s} {r_ok:>3d}/{len(rs):<3d} "
                     f"在线率 {r_ok * 100 // len(rs) if rs else 0:>3d}%  平均 {avg if avg >= 0 else '—'}ms")
    lines.append("")

    # 离线名单
    if fail > 0:
        lines.append(f"❌ 离线电台（{fail} 个，最多列 20 个）:")
        for r in [x for x in results if not x["ok"]][:20]:
            nm = r.get("name") or "?"
            lc = by_lang.get(r.get("station_uuid") or "", "?")
            lines.append(f"   · {lc:<6s} {nm}")
        lines.append("")

    # 慢速电台（在线但 >3s，需重点关注）
    slow = [r for r in results if r["ok"] and r["delay_ms"] > 3000]
    if slow:
        lines.append(f"🐢 慢速电台（在线但 >3s，{len(slow)} 个）:")
        for r in sorted(slow, key=lambda x: -x["delay_ms"])[:10]:
            nm = r.get("name") or "?"
            lc = by_lang.get(r.get("station_uuid") or "", "?")
            lines.append(f"   · {lc:<6s} {nm}  {r['delay_ms']}ms")

    return "\n".join(lines)


def send_report(report):
    """调用服务器端 send_mail.py 发送（与 hourly_health 同一机制）"""
    import subprocess
    subject = f"备用电台可播放性巡检 {datetime.now(BJ).strftime('%Y-%m-%d')}"
    try:
        proc = subprocess.run(
            [sys.executable, MAIL_SCRIPT, subject, report,
             "--to", MAIL_TO],
            timeout=60, capture_output=True, text=True)
        if proc.returncode == 0:
            logger.info("📧 巡检报告已邮件发送")
        else:
            logger.warning("⚠️ 邮件发送失败: %s", (proc.stderr or proc.stdout)[:200])
    except Exception as e:
        logger.warning("⚠️ 邮件发送异常: %s", e)



# ============================================================
# 改进闭环：死台连续失败登记 → 自动下线
# ============================================================

def record_failures(conn, results, auto_offline_threshold=3, dry_run=False):
    """每次巡检后，把「本轮离线」的台往 station_fail_log 里 +1（在线则清零）。
    连续失败达到 auto_offline_threshold 次的台自动置 is_active=false 并写进报告。

    设计取舍（奥卡姆）：
      - 只登记备用电台 + 普通台，统一一张表；
      - 连续 3 次巡检都失败才下线（避免瞬时抖动误杀）；
      - 已下线的台不再重复动作（幂等）。
    返回 (auto_offlined, fail_log_count) 供报告引用。"""
    cur = conn.cursor()
    failed = [r for r in results if not r["ok"]]
    succeeded_ids = {r["id"] for r in results if r["ok"]}
    auto_offlined = []
    if failed:
        for r in failed:
            sid = r["id"]
            cur.execute("SELECT consecutive_fail FROM station_fail_log WHERE station_id=%s", (sid,))
            row = cur.fetchone()
            prev = (row[0] or 0) if row else 0
            new_cnt = prev + 1
            if row:
                cur.execute(
                    "UPDATE station_fail_log SET consecutive_fail=%s, last_fail_time=NOW() "
                    "WHERE station_id=%s", (new_cnt, sid))
            else:
                cur.execute(
                    "INSERT INTO station_fail_log (station_id, station_uuid, name, consecutive_fail, "
                    "last_fail_time, first_fail_time) VALUES (%s,%s,%s,%s,NOW(),NOW())",
                    (sid, r.get("station_uuid"), r.get("name"), new_cnt))
            if new_cnt >= auto_offline_threshold:
                cur.execute("UPDATE stations SET is_active=false WHERE id=%s AND is_active=true", (sid,))
                if cur.rowcount:
                    auto_offlined.append((sid, r.get("name") or "?", new_cnt))
    # 在线的台：连续失败计数清零
    if succeeded_ids:
        placeholders = ",".join(["%s"] * len(succeeded_ids))
        cur.execute(
            f"DELETE FROM station_fail_log WHERE station_id IN ({placeholders})",
            list(succeeded_ids))
    if not dry_run:
        conn.commit()
    else:
        conn.rollback()
    n = 0
    cur.execute("SELECT COUNT(*) FROM station_fail_log")
    n = cur.fetchone()[0]
    cur.close()
    return auto_offlined, n


def list_dead_candidates(conn, threshold=3):
    """返回连续失败 ≥ threshold 的台（供人工复核 / 报告）。"""
    cur = conn.cursor()
    cur.execute(
        "SELECT fl.station_id, s.name, fl.consecutive_fail "
        "FROM station_fail_log fl JOIN stations s ON s.id=fl.station_id "
        "WHERE fl.consecutive_fail >= %s ORDER BY fl.consecutive_fail DESC", (threshold,))
    rows = cur.fetchall(); cur.close()
    return rows

# ============================================================
# 主流程
# ============================================================

def _host_of(url):
    """从 stream URL 取 hostname（小写、去协议/端口）。防御式，异常返回 ''。"""
    if not url:
        return ""
    u = str(url).split("://", 1)
    rest = u[1] if len(u) == 2 else str(url)
    hostport = rest.split("/", 1)[0]
    return hostport.split(":", 1)[0].strip().lower()


def recompute_fastest_exit(conn, dry_run=False, window_days=7, min_samples=5, min_gap=0.7):
    """补环·聚合：按 host 聚合 audio_rum 最近 window_days 天「各出口加权 TTFB」，
    挑最快出口写 stations.fastest_exit（供前端冷启动 seed 出口起点）。

    规则（防噪声）：
      - 加权 TTFB：SUM(ttfb_ms*samples)/SUM(samples)，样本多的出口权重更大；
      - 该 host 总样本 < min_samples 不写；
      - 最快出口 TTFB 必须 ≤ 最慢出口 * min_gap（差距 ≥30%）才写，避免 0.7/0.8 的噪声翻转。
    host → stations 按 stream URL 的 hostname 匹配（同一源站的多个电台共享最优出口）。
    best-effort：audio_rum 表不存在（迁移未跑）时记日志返回 0，不影响巡检。
    返回更新到的 stations 行数。
    """
    cur = conn.cursor()
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(days=window_days)
        cur.execute(
            """
            SELECT host, exit,
                   SUM(ttfb_ms * samples)::float / GREATEST(SUM(samples), 1) AS w_ttfb,
                   SUM(samples) AS n
            FROM audio_rum
            WHERE reported_at > %s
              AND exit BETWEEN 0 AND 3 AND ttfb_ms >= 0
            GROUP BY host, exit
            """,
            (cutoff,),
        )
        by_host = defaultdict(list)
        for host, ex, w_ttfb, n in cur.fetchall():
            if not host:
                continue
            by_host[str(host).strip().lower()].append((float(w_ttfb), int(n or 0), int(ex)))

        if not by_host:
            logger.info("recompute_fastest_exit: 无 audio_rum 数据，跳过")
            return 0

        host_best = {}
        for host, rows in by_host.items():
            rows.sort(key=lambda r: r[0])
            best_ttfb, _best_n, best_exit = rows[0]
            worst_ttfb = rows[-1][0]
            total_n = sum(r[1] for r in rows)
            if total_n < min_samples:
                continue
            # 多出口才做「差距门槛」（最快需比最慢快 ≥(1-min_gap)，避免 0.7/0.8 噪声翻转）；
            # 单出口没有对比，样本够即写（它是该 host 唯一已知出口，同样有价值）。
            if len(rows) >= 2 and worst_ttfb > 0 and best_ttfb > worst_ttfb * min_gap:
                continue
            host_best[host] = (best_exit, total_n)

        if not host_best:
            logger.info("recompute_fastest_exit: 无 host 达写入阈值（样本≥%d 且差距≥%.0f%%），跳过",
                        min_samples, round((1 - min_gap) * 100))
            return 0

        # host → station id（按 stream URL hostname）
        cur.execute(
            "SELECT id, url, url_resolved FROM stations "
            "WHERE url IS NOT NULL OR url_resolved IS NOT NULL"
        )
        station_by_host = defaultdict(list)
        for sid, url, url_res in cur.fetchall():
            h = _host_of(url_res) or _host_of(url)
            if h:
                station_by_host[h].append(sid)

        updated = 0
        for host, (best_exit, total_n) in host_best.items():
            sids = station_by_host.get(host)
            if not sids:
                continue
            if dry_run:
                logger.info("[dry-run] host=%s → exit=%d 覆盖 %d 台", host, best_exit, len(sids))
                updated += len(sids)
                continue
            cur.execute(
                "UPDATE stations SET fastest_exit=%s, fastest_exit_samples=%s, fastest_exit_at=NOW() "
                "WHERE id = ANY(%s)",
                (best_exit, total_n, sids),
            )
            updated += cur.rowcount

        if not dry_run:
            conn.commit()
        logger.info("recompute_fastest_exit: 写入 %d 台（%d 个 host 命中，dry_run=%s）",
                    updated, len(host_best), dry_run)
        return updated
    except Exception as e:
        try:
            conn.rollback()
        except Exception:
            pass
        logger.warning("recompute_fastest_exit 失败（audio_rum 表可能未建）: %s", e)
        return 0
    finally:
        cur.close()


def main():
    p = argparse.ArgumentParser(description="备用电台每日可播放性巡检")
    p.add_argument("--limit", type=int, default=200, help="本次检测总数(默认200)")
    p.add_argument("--workers", type=int, default=20, help="并发数")
    p.add_argument("--timeout", type=int, default=8, help="单次探测超时(秒)")
    p.add_argument("--no-email", action="store_true", help="不发邮件(只写日志)")
    p.add_argument("--dry-run", action="store_true", help="不写库不发邮件")
    p.add_argument("--fastest-only", action="store_true", help="只跑最快出口聚合(audio_rum→stations.fastest_exit)，不巡检")
    p.add_argument("--no-fastest", action="store_true", help="巡检时跳过最快出口聚合")
    args = p.parse_args()

    logger.info("=" * 62)
    logger.info("备用电台可播放性巡检 | limit=%d workers=%d%s",
                args.limit, args.workers, "  [DRY-RUN]" if args.dry_run else "")

    if args.fastest_only:
        logger.info("→ --fastest-only：仅跑最快出口聚合（audio_rum → stations.fastest_exit）")
        cconn = get_conn()
        try:
            n = recompute_fastest_exit(cconn, dry_run=args.dry_run)
            logger.info("最快出口聚合更新 %d 台", n)
        finally:
            cconn.close()
        return 0

    # 1. 样本
    try:
        builtin = load_builtin_ids(BUILTIN_FILE)
        picked = pick_builtin_sample(builtin)
        logger.info("备用电台共 %d 条，按语种抽中 %d 条作为优先样本", len(builtin), len(picked))
    except Exception as e:
        logger.warning("读取 builtin_stations.json 失败(%s)，退化为纯数据库随机", e)
        picked = set()

    stations = fetch_candidates(args.limit, picked, days=1)
    if not stations:
        logger.info("无可检测样本，退出")
        return 0
    logger.info("本次待测 %d 条", len(stations))

    # 2. 探测（直接返回结果，报告基于本轮实测数据，不依赖事后查库）
    t0 = time.monotonic()
    results = run_checks(stations, args.workers, args.timeout, dry_run=args.dry_run)

    # 2.5 改进闭环：连续失败的台自动下线（避免每天反复探测死台 + 客户端继续推死台）
    conn2 = None if args.dry_run else get_conn()
    auto_offlined, fail_log_count = record_failures(conn2, results, auto_offline_threshold=3, dry_run=args.dry_run)
    if conn2: conn2.close()
    if auto_offlined:
        logger.info("⚙️ 自动下线 %d 台（连续 3 次巡检失败）: %s", len(auto_offlined),
                    ", ".join(f"{n}({c}连)" for _, n, c in auto_offlined))
    elif not args.dry_run:
        logger.info("改进闭环：本轮无台达到自动下线阈值")

    # 3. 汇总报告
    # 注意：uuid 为空/None 的行映射为空串，避免与结果里的 None key 在匹配时互相污染
    by_lang = {}
    for s in stations:
        lc = str(s.get("languagecodes") or "?").strip().lower()
        by_lang[s.get("station_uuid") or ""] = lc

    report = build_report(results, by_lang, {})

    # 4b. 报告补充：本轮自动下线清单（改进动作可见；fail_log 为审计账本）
    if auto_offlined:
        extra = ["", "⚙️ 本轮自动下线（连续 3 次巡检失败）:"] + \
                [f"   · {n}（id={sid}，{c} 连败）" for sid, n, c in auto_offlined]
        report += "\n" + "\n".join(extra)
    if fail_log_count:
        report += f"\n\n📋 死台登记簿 station_fail_log 现存 {fail_log_count} 条（连续失败计数，在线即清零）"

    print()
    print(report)

    # 4. 邮件（仅异常时发送：离线率 ≥10% 或探测本身异常；正常不发信）
    if not args.dry_run and not args.no_email:
        total = len(results)
        ok = sum(1 for r in results if r["ok"])
        offline_rate = ((total - ok) * 100 // total) if total else 0
        if offline_rate >= 10:
            send_report(report)
        else:
            logger.info("⏭️ 离线率 %d%%（<10%%），跳过邮件（仅异常时发送）", offline_rate)

    # 5. 补环·最快出口聚合（audio_rum → stations.fastest_exit，best-effort）
    if not args.no_fastest and not args.dry_run:
        try:
            cconn = get_conn()
            try:
                n = recompute_fastest_exit(cconn, dry_run=False)
                logger.info("最快出口聚合更新 %d 台", n)
            finally:
                cconn.close()
        except Exception as e:
            logger.warning("最快出口聚合失败（不影响巡检）: %s", e)

    logger.info("巡检结束，耗时 %.0fs", time.monotonic() - t0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
