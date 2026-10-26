#!/usr/bin/env python3
"""
语音转写服务 —— 调 SiliconFlow 的 OpenAI 兼容音频接口。

选型实测（2026-10-23，同一段 3 秒中文「想听半夜不吵能睡着的电台」）
  Qwen/Qwen3-ASR-1.7B            0.63~0.73s   ✅ 主用
  XingChenAGI/XingChenASR-V3.2   0.76~1.04s   ✅ 备选
  XingChenAGI/XingChenASR-V3.2-Ultra  1.30s
  FunAudioLLM/SenseVoiceSmall    6.56s（冷启动慢，不选）

产品约束（来自需求）
  - 只做逐字转写：不翻译、不改写、不补全
  - 听不清 / 静音 / 噪声 → 返回空字符串，由前端提示用户重说
  - 音频不落盘，只在内存里处理

环境变量
  BR_ASR_PROVIDER_ORDER   默认 "xingchen,qwen3"（免费模型优先，收费 qwen3 仅兜底）
  BR_ASR_MODEL_QWEN3      默认 Qwen/Qwen3-ASR-1.7B（收费 ¥0.00022/秒）
  BR_ASR_MODEL_XINGCHEN   默认 XingChenAGI/XingChenASR-V3.2
  BR_ASR_BASE_URL         默认 https://api.siliconflow.cn/v1
  BR_ASR_API_KEY          留空则复用 BR_SILICONFLOW_API_KEY
  BR_ASR_TIMEOUT          默认 20（秒）
"""
from __future__ import annotations

import logging
import os

logger = logging.getLogger("transcribe")

DEFAULT_BASE_URL = "https://api.siliconflow.cn/v1"

PROVIDER_MODELS = {
    "qwen3": os.getenv("BR_ASR_MODEL_QWEN3", "Qwen/Qwen3-ASR-1.7B"),
    "xingchen": os.getenv("BR_ASR_MODEL_XINGCHEN", "XingChenAGI/XingChenASR-V3.2"),
}

# ASR 链顺序：免费模型（xingchen）优先，收费的 qwen3 仅兜底。
# 根治「按音频秒数扣费（¥0.00022/s）烧穿余额 → 欠费态连免费模型一起 402」的事故：
# 默认路径不再产生任何付费调用；xingchen 失败才落到 qwen3（那才花钱）。
PROVIDER_ORDER = [
    p.strip() for p in os.getenv("BR_ASR_PROVIDER_ORDER", "xingchen,qwen3").split(",")
    if p.strip()
]


class TranscribeError(Exception):
    """转写失败。status 直接映射成 HTTP 状态码。"""

    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(message)
        self.code = code
        self.status = status


def _api_key() -> str:
    return os.getenv("BR_ASR_API_KEY") or os.getenv("BR_SILICONFLOW_API_KEY") or ""


def _base_url() -> str:
    return (os.getenv("BR_ASR_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")


def _clean(text: str) -> str:
    """只做最小清洗：去首尾空白。不做任何改写/纠错。"""
    return (text or "").strip()


def available() -> bool:
    return bool(_api_key()) and bool(PROVIDER_ORDER)


def transcribe(audio: bytes, filename: str = "audio.wav",
               content_type: str = "audio/wav", timeout: int | None = None) -> dict:
    """把一段音频转成文字。

    返回 {"text": str, "provider": str, "confident": bool}
    text 为空表示没听清/静音（不是异常）。
    所有 provider 都失败才抛 TranscribeError。
    """
    if not audio:
        raise TranscribeError("EMPTY_AUDIO", "没有收到音频", status=400)

    key = _api_key()
    if not key:
        raise TranscribeError("ASR_UNAVAILABLE", "语音识别未配置", status=503)

    try:
        import requests
    except ImportError:  # pragma: no cover
        raise TranscribeError("ASR_UNAVAILABLE", "服务端缺少 requests 依赖", status=503)

    url = _base_url() + "/audio/transcriptions"
    timeout = timeout or int(os.getenv("BR_ASR_TIMEOUT", "20"))

    last_err = None
    for name in PROVIDER_ORDER:
        model = PROVIDER_MODELS.get(name)
        if not model:
            continue
        try:
            resp = requests.post(
                url,
                headers={"Authorization": "Bearer " + key},
                files={"file": (filename or "audio.wav", audio, content_type or "audio/wav")},
                data={"model": model},
                timeout=timeout,
            )
            if resp.status_code != 200:
                last_err = f"{name} HTTP {resp.status_code}: {resp.text[:120]}"
                logger.warning("[transcribe] %s", last_err)
                continue

            text = _clean(resp.json().get("text", ""))
            # 空结果不算失败：静音/听不清本来就该返回空
            return {"text": text, "provider": name, "confident": bool(text)}

        except Exception as e:  # 网络/超时/解析
            last_err = f"{name} 异常: {e}"
            logger.warning("[transcribe] %s", last_err)
            continue

    raise TranscribeError("TRANSCRIBE_FAILED", f"语音识别失败（{last_err or '无可用 provider'}）", status=502)
