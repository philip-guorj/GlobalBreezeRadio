#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BR 电台"出声"探测原语 —— 用 ffmpeg 实际解码，判断流里是否真的有音频。

设计原则:
  - 只做两件事: 探测单个 URL + 判定结果。不碰数据库、不管并发调度（由 verify_audio.py 负责）
  - 分级判定（保守优先）: 只有证据充分才判死；证据不足（超时/未知错误）返回 unknown，
    调用方保留电台原状态，避免网络抖动误杀好电台
  - 每个结论都带 reason，便于落库复盘

静音阈值与 analyze_audio_content.py 的 silence 判定保持一致（RMS < 0.005）。
依赖: ffmpeg（服务器已装）+ numpy（可选，缺失时纯 Python 兜底）
"""

import asyncio
import re
import time
from dataclasses import dataclass

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None

# ---------------- 可调参数 ----------------
SAMPLE_DURATION = 8        # 解码秒数
SAMPLE_RATE = 16000        # 16k 足够做能量判定，流量仅为 44.1k 的 36%
DEFAULT_TIMEOUT = 20       # 单次探测总超时（秒）；好流实测 8s 内完成，超时仅表示证据不足
SILENCE_RMS = 0.005        # 静音阈值（与 analyze_audio_content 一致）
MIN_PCM_BYTES = SAMPLE_RATE * 2   # 至少解出 1 秒音频才算"解出了音频"

STATUS_DECODED = "decoded"
STATUS_NO_PCM = "no_pcm"
STATUS_TIMEOUT = "timeout"
STATUS_EMPTY_URL = "empty_url"
STATUS_ERROR = "error"

VERDICT_ALIVE = "alive"
VERDICT_DEAD = "dead"
VERDICT_UNKNOWN = "unknown"


@dataclass
class ProbeResult:
    status: str
    reason: str = ""
    rms: float = 0.0
    pcm_bytes: int = 0
    cost_s: float = 0.0


# ---------------- ffmpeg stderr → 失败原因 ----------------
_REASON_PATTERNS = (
    (re.compile(r"Server returned (\d{3})"), lambda m: "http_%s" % m.group(1)),
    (re.compile(r"HTTP error (\d{3})"), lambda m: "http_%s" % m.group(1)),
    (re.compile(r"End of file"), lambda m: "stream_eof"),
    (re.compile(r"Input/output error"), lambda m: "io_error"),
    (re.compile(r"does not contain any stream"), lambda m: "no_audio_stream"),
    (re.compile(r"Connection refused"), lambda m: "conn_refused"),
    (re.compile(r"(?:Operation|Connection) timed out"), lambda m: "conn_timeout"),
    (re.compile(r"Invalid data found"), lambda m: "invalid_data"),
    (re.compile(r"Protocol not found"), lambda m: "protocol_not_found"),
    (re.compile(r"No such file or directory"), lambda m: "not_found"),
    (re.compile(r"Name or service not known|Temporary failure in name resolution"),
     lambda m: "dns_error"),
)

# 判死的硬证据（HTTP 4xx/5xx 单独按状态码处理）
_DEAD_REASONS = frozenset({
    "stream_eof", "io_error", "no_audio_stream", "invalid_data",
    "protocol_not_found", "conn_refused", "conn_timeout", "not_found",
    "dns_error", "empty_url",
})


def parse_reason(stderr_text):
    """从 ffmpeg stderr 提取结构化失败原因"""
    for line in reversed((stderr_text or "").splitlines()):
        line = line.strip()
        if not line:
            continue
        # 去掉 "http://xxx: " 前缀，避免 URL 里的数字被误匹配
        body = line.split(": ", 1)[-1] if ": " in line else line
        for pat, fn in _REASON_PATTERNS:
            m = pat.search(body)
            if m:
                return fn(m)
    return ""


def _rms(pcm):
    """计算 PCM(s16le) 的 RMS（0.0~1.0）"""
    if not pcm:
        return 0.0
    if np is not None:
        a = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        return float(np.sqrt(np.mean(a * a)))
    import array
    a = array.array("h")
    a.frombytes(pcm[: len(pcm) // 2 * 2])
    if not a:
        return 0.0
    return (sum((v / 32768.0) ** 2 for v in a) / len(a)) ** 0.5


async def probe(url, timeout=DEFAULT_TIMEOUT, duration=SAMPLE_DURATION):
    """解码 url 的 duration 秒音频，返回 ProbeResult"""
    start = time.monotonic()
    url = (url or "").strip()
    if not url:
        return ProbeResult(STATUS_EMPTY_URL, "empty_url")

    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
        "-t", str(duration),
        "-i", url,
        "-vn",                     # 只要音频；纯视频流会因此判为无音频（正确）
        "-ac", "1", "-ar", str(SAMPLE_RATE),
        "-f", "s16le", "-",
    ]
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    except FileNotFoundError:
        return ProbeResult(STATUS_ERROR, "ffmpeg_missing")
    except Exception as e:  # noqa: BLE001
        return ProbeResult(STATUS_ERROR, "spawn_error:%s" % str(e)[:40])

    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
            await proc.wait()
        except Exception:  # noqa: BLE001
            pass
        return ProbeResult(STATUS_TIMEOUT, "timeout", cost_s=time.monotonic() - start)

    cost = time.monotonic() - start
    err_text = (err or b"").decode("utf-8", "ignore")
    if len(out) < MIN_PCM_BYTES:
        return ProbeResult(STATUS_NO_PCM, parse_reason(err_text) or "no_pcm",
                           pcm_bytes=len(out), cost_s=cost)
    return ProbeResult(STATUS_DECODED, "", rms=_rms(out),
                       pcm_bytes=len(out), cost_s=cost)


def _is_hard_dead(reason):
    if reason.startswith("http_"):
        try:
            code = int(reason[5:])
        except ValueError:
            return False
        return 400 <= code < 600
    return reason in _DEAD_REASONS


def judge(first, second=None):
    """分级判定 → (verdict, ok, reason)

    verdict=alive   → 有效（能出声）
    verdict=dead    → 无效
    verdict=unknown → 证据不足，调用方保留原状态
    """
    if first.status == STATUS_EMPTY_URL:
        return VERDICT_DEAD, False, "empty_url"

    if first.status == STATUS_ERROR:
        return VERDICT_UNKNOWN, None, first.reason  # 探测工具自身异常，不判死

    if first.status == STATUS_DECODED:
        if first.rms >= SILENCE_RMS:
            return VERDICT_ALIVE, True, "rms=%.4f" % first.rms
        # 解出音频但静音 → 复测一次（可能恰好撞上静音间隙）
        if second is not None and second.status == STATUS_DECODED:
            if second.rms >= SILENCE_RMS:
                return VERDICT_ALIVE, True, "rms=%.4f(复测)" % second.rms
            return VERDICT_DEAD, False, "silence(rms=%.4f/%.4f)" % (first.rms, second.rms)
        return VERDICT_UNKNOWN, None, "silence_pending_retry"

    if first.status == STATUS_NO_PCM:
        if _is_hard_dead(first.reason):
            return VERDICT_DEAD, False, first.reason
        return VERDICT_UNKNOWN, None, first.reason or "no_pcm"

    if first.status == STATUS_TIMEOUT:
        if second is None:
            return VERDICT_UNKNOWN, None, "timeout"
        if second.status == STATUS_DECODED and second.rms >= SILENCE_RMS:
            return VERDICT_ALIVE, True, "rms=%.4f(复测)" % second.rms
        if second.status == STATUS_NO_PCM and _is_hard_dead(second.reason):
            return VERDICT_DEAD, False, second.reason
        return VERDICT_UNKNOWN, None, "timeout_retry"

    return VERDICT_UNKNOWN, None, first.reason or "unknown"


async def probe_and_judge(url, timeout=DEFAULT_TIMEOUT, duration=SAMPLE_DURATION):
    """探测并按需复测一次（静音 / 超时两种情形）"""
    first = await probe(url, timeout, duration)
    need_retry = (
        (first.status == STATUS_DECODED and first.rms < SILENCE_RMS)
        or first.status == STATUS_TIMEOUT
    )
    second = await probe(url, timeout, duration) if need_retry else None
    verdict, ok, reason = judge(first, second)
    return verdict, ok, reason, first, second
