#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""验证「一次解码同时产出 内容特征 + rms + 响度」是否成立（只读，绝不写库）。

⚠ 设计要点：直播流每次连接拿到的都是"当下那一段"音频，两次独立解码的 PCM
   天然不同。所以等价性比对必须在**同一份固定音频文件**上做，否则测的是
   流的时间漂移，不是 ffmpeg 参数的影响。

Stage 1（决定性证据，固定文件）：
  把真实电台的 15s 音频原样落盘，再对同一文件反复解码：
    B = 无滤镜 → s16le        （analyze_audio_content 现状口径）
    C = volumedetect → s16le   （融合后口径）
    → md5(B) 必须 == md5(C)：证明 volumedetect 不改变样本
    → 分类结果必须完全一致：证明内容分类不受影响
    D = -t 10 volumedetect → null（measure_loudness 现状口径，原生声道）
    E = -t 15 volumedetect → null（只变时长）
    → D vs E 只差"时长"，E vs C 只差"重采样/单声道"
Stage 2（线上统计，仅参考）：
  对随机样本跑融合命令，统计 rms 可取率、与存量 loudness_db/audio_type 的偏差
  （存量数据是过去测的，流内容已漂移，只能定性参考）

用法:
  python3 validate_fused_probe.py --sources 3 --samples 24 --workers 6 \
      --out /tmp/fuse_check.json
"""

import argparse
import asyncio
import hashlib
import json
import logging
import os
import re
import statistics
import sys
import time

import psycopg2.extras

from db_config import get_conn
from audio_probe import SILENCE_RMS
import analyze_audio_content as aac

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(message)s",
                    datefmt="%H:%M:%S")
logger = logging.getLogger("fuse_check")

_MEAN_VOL = re.compile(r"mean_volume:\s*([-\d.]+)\s*dB")
URL_EXPR = "COALESCE(NULLIF(BTRIM(url_resolved), ''), BTRIM(url), '')"
SRC_DIR = "/tmp/fuse_src"
SAMPLE_DURATION = 15


# ---------------------------------------------------------------- DB 取样
def _query(sql, params=()):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            return cur.fetchall()
    finally:
        conn.close()


def pick_sources(limit):
    """挑有代表性的源做固定文件实验（按 audio_type 分层，避开只有音乐的极端样本）"""
    return _query(
        "SELECT id, %s AS url, audio_type, loudness_db FROM stations "
        "WHERE %s <> '' AND lastcheckok IS TRUE AND audio_analyzed_at IS NOT NULL "
        "  AND audio_type IN ('speech', 'mixed', 'music') "
        "ORDER BY random() LIMIT %%s" % (URL_EXPR, URL_EXPR), (limit,))


def pick_samples(limit):
    """线上抽样：不查 audio_rms（该列迁移后才有，验证必须在迁移前可跑）"""
    return _query(
        "SELECT id, %s AS url, loudness_db, audio_type FROM stations "
        "WHERE %s <> '' AND loudness_db IS NOT NULL "
        "  AND audio_analyzed_at IS NOT NULL AND lastcheckok IS TRUE "
        "ORDER BY random() LIMIT %%s" % (URL_EXPR, URL_EXPR), (limit,))


# ---------------------------------------------------------------- ffmpeg
async def ffmpeg(args, timeout):
    """跑一条 ffmpeg 命令，返回 (pcm_bytes, stderr_text, cost_s)"""
    start = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return b"", "", time.monotonic() - start
    return out, err.decode("utf-8", "ignore"), time.monotonic() - start


def _loud(err):
    m = _MEAN_VOL.search(err or "")
    return round(float(m.group(1)), 2) if m else None


def _md5(b):
    return hashlib.md5(b).hexdigest() if b else None


# ---------------------------------------------------------------- Stage 1
async def download_source(st, timeout, idx):
    """把真实音频落盘为无损 WAV（保留原生采样率/声道，pcm_f32le），作为确定性实验输入。

    注意不能用 -c:a copy：AAC/MP3 裸流没有容器，ffmpeg 无法直接 mux 到裸文件。
    """
    os.makedirs(SRC_DIR, exist_ok=True)
    path = "%s/src_%d.wav" % (SRC_DIR, idx)
    _o, err, cost = await ffmpeg(
        ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
         "-t", str(SAMPLE_DURATION), "-i", st["url"], "-vn",
         "-c:a", "pcm_f32le", "-f", "wav", path], timeout)
    size = os.path.getsize(path) if os.path.exists(path) else 0
    return (path, size, cost, err) if size > 1024 else (None, size, cost, err)


async def stage1_one(st, idx, timeout):
    src, size, dl_cost, dl_err = await download_source(st, timeout, idx)
    row = {"id": st["id"], "url_type": st["audio_type"], "src_bytes": size,
           "download_s": round(dl_cost, 1)}
    if not src:
        row["error"] = "download_failed"
        row["dl_err"] = (dl_err or "").strip().replace("\n", " | ")[-300:]
        return row

    base = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "info", "-y"]
    # B/C: 是否改变 PCM（同文件、同参数，唯一差异 = -af volumedetect）
    pcm_b, _, _ = await ffmpeg(base + ["-i", src, "-t", "15",
                                       "-ac", "1", "-ar", "44100",
                                       "-f", "s16le", "-"], timeout)
    pcm_c, err_c, _ = await ffmpeg(base + ["-i", src, "-t", "15",
                                           "-af", "volumedetect",
                                           "-ac", "1", "-ar", "44100",
                                           "-f", "s16le", "-"], timeout)
    row["pcm_len_b"], row["pcm_len_c"] = len(pcm_b), len(pcm_c)
    row["pcm_identical"] = _md5(pcm_b) == _md5(pcm_c) if (pcm_b and pcm_c) else None

    # 分类是否受影响（同文件，所以差异只可能来自 volumedetect）
    if len(pcm_b) >= 256 and len(pcm_c) >= 256:
        row["type_no_vf"] = aac.analyze_pcm(pcm_b, 44100)["audio_type"]
        row["type_with_vf"] = aac.analyze_pcm(pcm_c, 44100)["audio_type"]
        row["type_same"] = row["type_no_vf"] == row["type_with_vf"]
        row["rms"] = round(aac.pcm_rms(pcm_c), 5)

    # 响度三种口径（同文件，只变时长 / 只变重采样）
    _o, err_d, _ = await ffmpeg(base + ["-t", "10", "-i", src,
                                        "-af", "volumedetect",
                                        "-f", "null", os.devnull], timeout)
    _o, err_e, _ = await ffmpeg(base + ["-t", "15", "-i", src,
                                        "-af", "volumedetect",
                                        "-f", "null", os.devnull], timeout)
    row["loud_10s_native"] = _loud(err_d)
    row["loud_15s_native"] = _loud(err_e)
    row["loud_15s_fused"] = _loud(err_c)
    if None not in (row["loud_10s_native"], row["loud_15s_native"]):
        row["d_duration"] = round(row["loud_15s_native"] - row["loud_10s_native"], 2)
    if None not in (row["loud_15s_native"], row["loud_15s_fused"]):
        row["d_resample"] = round(row["loud_15s_fused"] - row["loud_15s_native"], 2)
    try:
        os.remove(src)
    except OSError:
        pass
    return row


async def run_stage1(sources, timeout, workers):
    sem = asyncio.Semaphore(max(1, workers // 3))

    async def one(st, i):
        async with sem:
            return await stage1_one(st, i, timeout)

    return list(await asyncio.gather(*[one(s, i) for i, s in enumerate(sources)]))


# ---------------------------------------------------------------- Stage 2
async def stage2_one(st, timeout, sem):
    async with sem:
        pcm, err, cost = await ffmpeg(
            ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "info", "-y",
             "-t", str(SAMPLE_DURATION), "-i", st["url"], "-af", "volumedetect",
             "-ac", "1", "-ar", "44100", "-f", "s16le", "-"], timeout)
    row = {"id": st["id"], "cost_s": round(cost, 1),
           "loudness_db_stored": st["loudness_db"],
           "audio_type_stored": st["audio_type"]}
    row["loud_now"] = _loud(err)
    if len(pcm) >= 256:
        row["rms"] = round(aac.pcm_rms(pcm), 5)
        row["rms_ge_silence"] = row["rms"] >= SILENCE_RMS
        row["audio_type_probe"] = aac.analyze_pcm(pcm, 44100)["audio_type"]
        row["type_same"] = row["audio_type_probe"] == st["audio_type"]
    else:
        row["rms"] = None
    return row


async def run_stage2(samples, timeout, workers):
    sem = asyncio.Semaphore(workers)
    return list(await asyncio.gather(*[stage2_one(s, timeout, sem) for s in samples]))


# ---------------------------------------------------------------- 汇总
def _stats(vals):
    if not vals:
        return {}
    return {"n": len(vals), "mean": round(statistics.mean(vals), 3),
            "p50": round(statistics.median(vals), 3),
            "min": round(min(vals), 3), "max": round(max(vals), 3),
            "max_abs": round(max(abs(v) for v in vals), 3)}


def summarize(s1, s2):
    ok = [r for r in s1 if r.get("pcm_identical") is not None]
    same = [r for r in ok if r["pcm_identical"]]
    typed = [r for r in s1 if "type_same" in r]
    d_dur = [r["d_duration"] for r in s1 if r.get("d_duration") is not None]
    d_res = [r["d_resample"] for r in s1 if r.get("d_resample") is not None]
    s2_rms = [r for r in s2 if r.get("rms") is not None]
    s2_type = [r for r in s2 if "type_same" in r]
    return {
        "stage1_sources": len(s1),
        "stage1_pcm_identical_rate": round(len(same) / len(ok), 4) if ok else None,
        "stage1_pcm_compared": len(ok),
        "stage1_classify_same_rate": round(
            sum(1 for r in typed if r["type_same"]) / len(typed), 4) if typed else None,
        "stage1_loud_delta_duration": _stats(d_dur),
        "stage1_loud_delta_resample": _stats(d_res),
        "stage2_samples": len(s2),
        "stage2_rms_ok": len(s2_rms),
        "stage2_rms_ge_silence_rate": round(
            sum(1 for r in s2_rms if r["rms_ge_silence"]) / len(s2_rms), 4) if s2_rms else None,
        "stage2_type_same_rate": round(
            sum(1 for r in s2_type if r["type_same"]) / len(s2_type), 4) if s2_type else None,
        "stage1_rows": s1,
        "stage2_rows": s2,
    }


def main():
    p = argparse.ArgumentParser(description="融合解码可行性验证（只读）")
    p.add_argument("--sources", type=int, default=3, help="Stage1 固定文件实验源数")
    p.add_argument("--samples", type=int, default=24, help="Stage2 线上抽样数")
    p.add_argument("--workers", type=int, default=6)
    p.add_argument("--timeout", type=int, default=40)
    p.add_argument("--out", default="/tmp/fuse_check.json")
    args = p.parse_args()

    sources = pick_sources(args.sources)
    logger.info("Stage1 固定文件源 %d 条", len(sources))
    s1 = asyncio.run(run_stage1(sources, args.timeout, args.workers)) if sources else []

    samples = pick_samples(args.samples)
    logger.info("Stage2 线上抽样 %d 条", len(samples))
    s2 = asyncio.run(run_stage2(samples, args.timeout, args.workers)) if samples else []

    rep = summarize(s1, s2)
    with open(args.out, "w") as f:
        json.dump(rep, f, ensure_ascii=False, indent=2)

    logger.info("=" * 62)
    logger.info("[Stage1] 同文件 PCM 逐字节一致率 : %s (%d/%d)",
                rep["stage1_pcm_identical_rate"], len(
                    [r for r in s1 if r.get("pcm_identical")]), rep["stage1_pcm_compared"])
    logger.info("[Stage1] 分类结果一致率          : %s", rep["stage1_classify_same_rate"])
    logger.info("[Stage1] 响度差异-仅时长(10s→15s): %s", rep["stage1_loud_delta_duration"])
    logger.info("[Stage1] 响度差异-仅重采样单声道 : %s", rep["stage1_loud_delta_resample"])
    logger.info("[Stage2] rms 可取率              : %d/%d",
                rep["stage2_rms_ok"], rep["stage2_samples"])
    logger.info("[Stage2] rms>=0.005 比例        : %s", rep["stage2_rms_ge_silence_rate"])
    logger.info("[Stage2] 分类与存量一致率(参考)  : %s", rep["stage2_type_same_rate"])
    logger.info("明细已写入 %s", args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
