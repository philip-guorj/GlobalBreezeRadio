#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
音频分类采样率回归验证（只读，不写库）

问题:
  verify_audio.py（出声判定）以 16kHz/8s 解码，analyze_audio_content.py（内容分类）
  以 44.1kHz/15s 解码 —— 同一段音频被下载、解码两遍（实测 35287 条电台重复）。
  融合的前提是统一采样率与时长。

风险:
  _FRAME_SIZE=2048 / _HOP_LENGTH=1024 是"采样点数"常量，帧时长 = 帧长 / 采样率。
    44.1kHz → 2048/44100 = 46.4ms 帧
    16kHz   → 2048/16000 = 128.0ms 帧（膨胀 2.76 倍）
  帧一变长，std_centroid（最强判据，阈值 1500/1000/600）等"帧间变化"特征会被平滑，
  可能把 speech 误判成 music。因此不能只降采样率，必须同步重算帧长。

方法:
  单个电台只跑一次 ffmpeg，用 filter_complex 同时产出 44.1k / 16k 两份 PCM
  （同源、同段、抗混叠由 swresample 保证），排除直播流两次采样时序错位造成的
  "假不一致"，再用同一套分类器跑多组帧参数做对照。

用法:
  python3 regress_sample_rate.py --per-class 20 --workers 5
  python3 regress_sample_rate.py --per-class 2 --probe 2 --workers 1   # 冒烟测试
"""

import argparse
import asyncio
import json
import logging
import os
import shutil
import sys
import tempfile
import time

import psycopg2.extras

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402

import analyze_audio_content as aac  # noqa: E402
from db_config import get_conn  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("regress")

URL_EXPR = "COALESCE(NULLIF(BTRIM(url_resolved), ''), BTRIM(url), '')"

# (代号, 采样率, 帧长, 帧移, 用哪份 PCM)
# 帧时长 = 帧长 / 采样率 * 1000 ms
CONFIGS = (
    ("A",   44100, 2048, 1024, "44", None),   # 生产基线：44.1kHz/46.4ms/15s
    ("B",   16000, 2048, 1024, "16", None),   # 天真降采样：128.0ms
    ("C",   16000, 1024,  512, "16", None),   # 64.0ms
    ("D",   16000,  768,  384, "16", None),   # 48.0ms（最接近基线帧长）
    ("E",   16000,  512,  256, "16", None),   # 32.0ms
    ("T12", 44100, 2048, 1024, "44", 12),     # 时长缩到 12s
    ("T8",  44100, 2048, 1024, "44", 8),      # 时长缩到 8s
)
BASELINE = "A"
RATE_GROUP = ("B", "C", "D", "E")   # 采样率对照组
DUR_GROUP = ("T12", "T8")           # 时长对照组
TYPES = ("speech", "music", "mixed")

_SAMPLE_DURATION = 15
_DEFAULT_TIMEOUT = 25

# 一次解码双输出：同源同段
_SPLIT_FC = (
    "[0:a]asplit=2[a1][a2];"
    "[a1]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono[s1];"
    "[a2]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[s2]"
)


# ============================================================
# 取样本（按 DB 中已有的主导类型分层）
# ============================================================
def pick_samples(per_class, region=None):
    """按 audio_type 分层抽样，保证 speech/music/mixed 都覆盖到"""
    conn = get_conn()
    try:
        out = []
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            for t in TYPES:
                sql = (
                    "SELECT id, " + URL_EXPR + " AS url, audio_type, "
                    "audio_analysis_count, audio_content_stats, countrycode "
                    "FROM stations "
                    "WHERE lastcheckok IS TRUE AND audio_type = %s "
                    "AND " + URL_EXPR + " <> '' AND audio_analysis_count >= 1"
                )
                params = [t]
                if region:
                    sql += " AND countrycode = %s"
                    params.append(region.upper())
                # md5 伪随机：确定性可复现，且避免只挑到"结论最稳"的头部电台
                sql += " ORDER BY md5(id::text) LIMIT %s"
                params.append(per_class)
                cur.execute(sql, params)
                rows = cur.fetchall()
                logger.info("  分层 %-7s 取到 %d 条", t, len(rows))
                out.extend(rows)
        return out
    finally:
        conn.close()


# ============================================================
# 解码：一次 ffmpeg 双输出
# ============================================================
async def _exec(cmd, timeout):
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
    try:
        _, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        return proc.returncode, (err or b"").decode("utf-8", "ignore")
    except asyncio.TimeoutError:
        try:
            proc.kill()
            await proc.wait()
        except Exception:  # noqa: BLE001
            pass
        return None, "timeout"
    except Exception as e:  # noqa: BLE001
        return -1, str(e)[:80]


def _slurp(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError:
        return b""


async def decode_one(url, tmpdir, tag, duration, timeout):
    """返回 (pcm44, pcm16, mode, err)"""
    p44 = os.path.join(tmpdir, "%s_44.pcm" % tag)
    p16 = os.path.join(tmpdir, "%s_16.pcm" % tag)

    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
        "-t", str(duration),
        "-i", url,
        "-filter_complex", _SPLIT_FC,
        "-map", "[s1]", "-f", "s16le", p44,
        "-map", "[s2]", "-f", "s16le", p16,
    ]
    rc, err = await _exec(cmd, timeout)
    d44, d16 = _slurp(p44), _slurp(p16)
    if len(d44) >= 3200 and len(d16) >= 3200:
        return d44, d16, "split", ""

    # 回退：两次独立解码（时序可能错开，仅用于拿到数据）
    cmd44 = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
             "-t", str(duration), "-i", url,
             "-vn", "-ac", "1", "-ar", "44100", "-f", "s16le", p44]
    cmd16 = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
             "-t", str(duration), "-i", url,
             "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", p16]
    await _exec(cmd44, timeout)
    await _exec(cmd16, timeout)
    d44, d16 = _slurp(p44), _slurp(p16)
    return d44, d16, "dual", (err or "")[:120]


# ============================================================
# 分类：monkey-patch 帧参数后调用生产分类器
# ============================================================
def _diag(pcm_bytes, sample_rate):
    """提取分类器内部的关键判据（生产返回值里看不到，但决定分类结果）"""
    samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if len(samples) < aac._FRAME_SIZE:
        return {"n_frames": 0}
    frames = aac._frame_audio(samples)
    feat = aac._frame_fft_features(frames, sample_rate)
    n = feat["centroid"].shape[0]
    return {
        "n_frames": int(n),
        "rms": round(float(np.sqrt(np.mean(samples ** 2))), 5),
        "std_centroid": round(float(np.std(feat["centroid"])), 1) if n > 1 else 0.0,
        "mean_centroid": round(float(np.mean(feat["centroid"])), 1),
        "mean_high": round(float(np.mean(feat["high_ratio"])), 4),
        "mean_bandwidth": round(float(np.mean(feat["bandwidth"])), 1),
        "mean_voice": round(float(np.mean(feat["voice_ratio"])), 4),
        "flux": round(float(aac._compute_spectral_flux(feat["mags"])), 6),
    }


def classify(pcm_bytes, sample_rate, frame_size, hop_length):
    """在指定帧参数下跑生产分类器（临时改模块常量，用完立即还原）"""
    old = (aac._FRAME_SIZE, aac._HOP_LENGTH)
    aac._FRAME_SIZE, aac._HOP_LENGTH = frame_size, hop_length
    try:
        res = dict(aac.analyze_pcm(pcm_bytes, sample_rate))
        res.update(_diag(pcm_bytes, sample_rate))
        res["frame_ms"] = round(frame_size / sample_rate * 1000.0, 1)
        return res
    finally:
        aac._FRAME_SIZE, aac._HOP_LENGTH = old


def classify_all(pcm44, pcm16):
    out = {}
    for name, sr, frame, hop, src, secs in CONFIGS:
        pcm = pcm44 if src == "44" else pcm16
        if not pcm:
            out[name] = None
            continue
        if secs:
            pcm = pcm[: int(sr * secs) * 2]   # s16le 单声道：每采样 2 字节
        out[name] = classify(pcm, sr, frame, hop)
    return out


# ============================================================
# 主流程
# ============================================================
async def run(samples, workers, duration, timeout, tmpdir):
    sem = asyncio.Semaphore(workers)
    results = []
    counter = {"n": 0}
    total = len(samples)

    async def one(st):
        async with sem:
            tag = "s%s" % st["id"]
            try:
                p44, p16, mode, err = await decode_one(
                    st["url"], tmpdir, tag, duration, timeout)
                cfgs = classify_all(p44, p16)
            except Exception as e:  # noqa: BLE001
                p44, p16, mode, err, cfgs = b"", b"", "error", str(e)[:80], {}
            finally:
                for suf in ("_44.pcm", "_16.pcm"):
                    try:
                        os.remove(os.path.join(tmpdir, tag + suf))
                    except OSError:
                        pass

            counter["n"] += 1
            stats = st.get("audio_content_stats") or {}
            tot = stats.get("total") or 0
            dom = (stats.get(st["audio_type"], 0) / tot) if tot else None
            brief = " ".join(
                "%s=%s" % (k, (v or {}).get("audio_type") or "-")
                for k, v in sorted(cfgs.items())
            )
            logger.info("  [%d/%d] id=%s db=%-6s dom=%-5s %s %s",
                        counter["n"], total, st["id"], st["audio_type"],
                        ("%.2f" % dom) if dom is not None else "-", brief,
                        ("[%s]" % mode) if mode != "split" else "")
            return {
                "id": st["id"], "db_type": st["audio_type"],
                "analysis_count": st.get("audio_analysis_count"),
                "dominance": round(dom, 3) if dom is not None else None,
                "countrycode": st.get("countrycode"),
                "mode": mode, "err": err, "configs": cfgs,
            }

    tasks = [one(s) for s in samples]
    for coro in asyncio.as_completed(tasks):
        results.append(await coro)
    results.sort(key=lambda r: r["id"])
    return results


def _avg(rows, cfg, field):
    vals = [r["configs"][cfg].get(field) for r in rows
            if r["configs"].get(cfg) and isinstance(r["configs"][cfg].get(field), (int, float))]
    return sum(vals) / len(vals) if vals else 0.0


def summarize(results):
    usable = [r for r in results if r["configs"].get(BASELINE)
              and r["configs"][BASELINE].get("audio_type")]
    lines = []
    add = lines.append

    add("")
    add("=" * 78)
    add("采样率 / 帧长 回归验证结果")
    add("=" * 78)
    add("可用样本: %d / %d 条（解码失败或 PCM 过短的已剔除）"
        % (len(usable), len(results)))
    if not usable:
        add("无可用样本，无法判定。")
        return "\n".join(lines), {"usable": 0}

    # 解码模式统计
    modes = {}
    for r in results:
        modes[r["mode"]] = modes.get(r["mode"], 0) + 1
    add("解码模式: " + ", ".join("%s=%d" % (k, v) for k, v in sorted(modes.items())))

    # ---- 参数表 ----
    add("")
    add("-- 对照参数 --")
    for name, sr, frame, hop, src, secs in CONFIGS:
        add("  %-3s %5d Hz  帧长=%-5d 帧移=%-5d  帧时长=%5.1fms  hop=%5.1fms  "
            "PCM=%skHz  截断=%s"
            % (name, sr, frame, hop, frame / sr * 1000.0, hop / sr * 1000.0,
               "44.1" if src == "44" else "16",
               ("%ss" % secs) if secs else "全用"))

    # ---- 一致率 ----
    base = [r["configs"][BASELINE]["audio_type"] for r in usable]
    rates = {}
    for name, sr, frame, hop, src, secs in CONFIGS:
        if name == BASELINE:
            continue
        got = [(r["configs"].get(name) or {}).get("audio_type") for r in usable]
        same = sum(1 for a, b in zip(base, got) if a == b and a is not None)
        n_ok = sum(1 for b in got if b is not None)
        rates[name] = same / n_ok if n_ok else 0.0

    for title, group in (("[采样率组] 降采样能否替代 44.1kHz", RATE_GROUP),
                         ("[时长组] 缩短时长能否替代 15s", DUR_GROUP)):
        add("")
        add("-- %s（对照基线 %s）--" % (title, BASELINE))
        for name in group:
            if name not in rates:
                continue
            fms = dict((c[0], c[2] / c[1] * 1000.0) for c in CONFIGS)[name]
            sv = dict((c[0], c[5]) for c in CONFIGS)[name]
            add("  %-3s (%5.1fms%s)  一致 %6.2f%%   %s"
                % (name, fms, (", %ss" % sv) if sv else "", rates[name] * 100.0,
                   "PASS" if rates[name] >= 0.95 else
                   ("WARN" if rates[name] >= 0.90 else "FAIL")))

    # ---- 混淆矩阵 ----
    add("")
    add("-- 混淆矩阵（行=基线 %s，列=各配置）--" % BASELINE)
    order = ["speech", "music", "mixed", "silence", None]
    for name in RATE_GROUP + DUR_GROUP:
        if name not in rates:
            continue
        add("  %s:" % name)
        for a in order:
            row = [(r["configs"].get(name) or {}).get("audio_type") for r in usable
                   if r["configs"][BASELINE]["audio_type"] == a]
            if not row:
                continue
            cnt = {}
            for b in row:
                cnt[b] = cnt.get(b, 0) + 1
            detail = "  ".join("%s=%d" % (k or "None", v)
                               for k, v in sorted(cnt.items(), key=lambda x: -x[1]))
            add("      %-8s(n=%-3d) → %s" % (a or "None", len(row), detail))

    # ---- 关键特征偏移 ----
    add("")
    add("-- 关键判据均值（退化机制）--")
    add("  %-3s %12s %12s %12s %12s %10s" %
        ("配置", "std_centroid", "mean_high", "mean_bandw", "mean_voice", "rms"))
    b_std = _avg(usable, BASELINE, "std_centroid")
    for name, sr, frame, hop, src, secs in CONFIGS:
        std = _avg(usable, name, "std_centroid")
        delta = ("%+.0f%%" % ((std - b_std) / b_std * 100)) if b_std else "-"
        add("  %-3s %12.1f %12.4f %12.1f %12.4f %10.4f  std%s"
            % (name, std, _avg(usable, name, "mean_high"),
               _avg(usable, name, "mean_bandwidth"), _avg(usable, name, "mean_voice"),
               _avg(usable, name, "rms"), delta))

    # ---- 不一致明细（对照采样率组最优）----
    best = max(RATE_GROUP, key=lambda k: rates.get(k, 0)) if rates else None
    if best:
        # 按历史主导占比分段：越"边缘"的台越容易因特征偏移而翻转
        add("")
        add("-- 按历史主导占比分段的一致率（对照 %s）--" % best)
        add("  说明: 主导占比 = audio_content_stats 中该类型占比，越接近 0.5 越边缘") 
        for lo, hi, label in ((0.0, 0.65, "边缘  <0.65"),
                              (0.65, 0.80, "中等  0.65-0.80"),
                              (0.80, 1.01, "稳固  >0.80")):
            seg = [r for r in usable
                   if r.get("dominance") is not None and lo <= r["dominance"] < hi]
            if not seg:
                continue
            same = n = 0
            for r in seg:
                b = (r["configs"].get(best) or {}).get("audio_type")
                if b is None:
                    continue
                n += 1
                if b == r["configs"][BASELINE]["audio_type"]:
                    same += 1
            add("      %-16s n=%-4d 一致 %3d/%3d  %6.2f%%"
                % (label, len(seg), same, n, (same / n * 100) if n else 0.0))

        add("")
        add("-- 与基线不一致的样本（对照最优非基线配置 %s）--" % best)
        bad = []
        for r in usable:
            a = r["configs"][BASELINE]["audio_type"]
            b = (r["configs"].get(best) or {}).get("audio_type")
            if a != b:
                bad.append((r, a, b))
        if not bad:
            add("  无（完全一致）")
        for r, a, b in bad[:25]:
            ba = r["configs"][BASELINE]
            bb = r["configs"].get(best) or {}
            add("  id=%-7s db=%-6s  %s: %-7s → %s: %-7s | std %7.1f→%7.1f  high %.3f→%.3f"
                % (r["id"], r["db_type"], BASELINE, a, best, b,
                   ba.get("std_centroid") or 0, bb.get("std_centroid") or 0,
                   ba.get("mean_high") or 0, bb.get("mean_high") or 0))
        if len(bad) > 25:
            add("  ...（共 %d 条不一致）" % len(bad))

    # ---- 结论 ----
    add("")
    add("=" * 78)
    if best:
        add("结论 A（采样率）: 最优降采样 = %s，一致率 %.2f%% → %s"
            % (best, rates[best] * 100,
               "可降采样" if rates[best] >= 0.95
               else "不可降采样，内容分类必须保留 44.1kHz"))
    d_best = max(DUR_GROUP, key=lambda k: rates.get(k, 0)) if rates else None
    if d_best:
        add("结论 B（时长）  : 最优缩短   = %s，一致率 %.2f%% → %s"
            % (d_best, rates[d_best] * 100,
               "可缩短时长" if rates[d_best] >= 0.95
               else "不可缩短，内容分类需保留 15s"))
    if best and d_best and rates[best] < 0.95:
        add("")
        add("融合建议: 出声/响度可用 16kHz（rms 几乎无偏差）；内容分类必须 44.1kHz/15s。")
        add("          融合方向应统一到 44.1kHz 单次解码（省一次解码），而非统一到 16kHz。")
    add("=" * 78)

    summary = {
        "usable": len(usable),
        "modes": modes,
        "rates": rates,
        "best": best,
        "best_rate": rates.get(best) if best else None,
        "verdict": bool(best and rates[best] >= 0.95),
        "duration_rates": {k: rates.get(k) for k in DUR_GROUP},
        "feature_means": {
            name: {f: _avg(usable, name, f)
                   for f in ("std_centroid", "mean_high", "mean_bandwidth", "rms")}
            for name, _s, _f, _h, _c, _sec in CONFIGS
        },
    }
    return "\n".join(lines), summary


def main():
    ap = argparse.ArgumentParser(description="音频分类采样率回归验证（只读不写库）")
    ap.add_argument("--per-class", type=int, default=20, help="每类抽样条数")
    ap.add_argument("--workers", type=int, default=5, help="并发数（注意勿与生产任务叠加过载）")
    ap.add_argument("--duration", type=int, default=_SAMPLE_DURATION, help="解码秒数")
    ap.add_argument("--timeout", type=int, default=_DEFAULT_TIMEOUT, help="单条超时")
    ap.add_argument("--region", help="仅测某国家代码，如 GB")
    ap.add_argument("--probe", type=int, default=0, help="只跑前 N 条做冒烟测试")
    ap.add_argument("--out", default="/tmp/regress_result.json", help="结果 JSON 输出路径")
    args = ap.parse_args()

    logger.info("=" * 60)
    logger.info("采样率回归验证  并发=%d  解码=%ds  每类=%d 条",
                args.workers, args.duration, args.per_class)

    # 注意：不要调用 aac.check_ffmpeg()，它无返回值且内部直接 sys.exit(1)
    if shutil.which("ffmpeg") is None:
        logger.error("ffmpeg 不可用，请先安装")
        return 1

    samples = pick_samples(args.per_class, args.region)
    if args.probe:
        samples = samples[: args.probe]
    logger.info("  样本合计: %d 条", len(samples))
    if not samples:
        logger.error("无样本")
        return 1

    tmpdir = tempfile.mkdtemp(prefix="regress_")
    t0 = time.monotonic()
    try:
        results = asyncio.run(
            run(samples, args.workers, args.duration, args.timeout, tmpdir))
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    report, summary = summarize(results)
    print(report, flush=True)

    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"summary": summary, "results": results}, f,
                  ensure_ascii=False, indent=1)
    logger.info("耗时 %.0fs，明细已写入 %s", time.monotonic() - t0, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
