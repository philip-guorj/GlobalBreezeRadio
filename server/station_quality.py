# -*- coding: utf-8 -*-
"""
电台音质归一化分级（服务端权威实现）
================================================================
口径与前端 www/quality-tiers.js 完全一致（阈值常量相同，对齐用例见 quality_tier 单测）。

档位：
  lossless → 徽章 LOSSLESS
  hq       → 徽章 HQ
  standard / low / unknown → 不显示徽章

判定顺序（自上而下，先命中先得）：
  1. codec 含视频特征（H.264/FLV/MP4/WebM…）         → unknown（避免视频台被标音质）
  2. 0 < bitrate < 64                                 → low（低码语音/弱网流，即使 AAC 也不标 HQ）
  3. bitrate ≥ 320                                   → lossless
  4. codec ∈ {FLAC, WAV, ALAC}                       → lossless
  5. codec ∈ {AAC, AAC+, OPUS}                       → hq（编码效率高）
  6. bitrate ≥ 192                                   → hq
  7. bitrate ≥ 128                                   → standard
  8. bitrate > 0                                     → low
  9. 其余（两者皆缺）                                 → unknown
"""

import re

# codec 字段中若出现这些特征则视为视频/不可用流
_VIDEO_HINTS = ("H.264", "H264", "AVC", "FLV", "WEBM", "VP9", "AV1", "MP4", "WMA", "3GP")
# 可识别音频 codec → 规范化名称
_AUDIO_CODEC_ALIAS = (
    ("AAC+", "AAC+"),
    ("AAC", "AAC"),
    ("OPUS", "OPUS"),
    ("FLAC", "FLAC"),
    ("ALAC", "ALAC"),
    ("WAV", "WAV"),
    ("MP3", "MP3"),
    ("MPEG", "MP3"),
    ("OGG", "OGG"),
    ("VORBIS", "OGG"),
)
_LOSSLESS_CODECS = {"FLAC", "WAV", "ALAC"}
_HQ_CODECS = {"AAC", "AAC+", "OPUS"}
_BITRATE_LOSSLESS = 320
_BITRATE_HQ = 192
_BITRATE_STANDARD = 128


def _has_video_hint(codec: str | None) -> bool:
    if not codec:
        return False
    c = codec.upper()
    return any(h in c for h in _VIDEO_HINTS)


def audio_codec(codec: str | None) -> str | None:
    """返回规范化音频 codec；无法识别/含视频特征返回 None"""
    if not codec:
        return None
    c = codec.upper()
    if _has_video_hint(codec):
        return None
    for alias, canon in _AUDIO_CODEC_ALIAS:
        if alias in c:
            return canon
    return None


def quality_tier(bitrate, codec: str | None) -> str:
    """统一音质档位（与前端 mirror 完全一致）"""
    if _has_video_hint(codec):
        return "unknown"
    bitrate = int(bitrate) if bitrate is not None else None
    # 低码语音/弱网流：< 64kbps 一律 low（即使编码是 AAC 也不标 HQ）
    if bitrate is not None and 0 < bitrate < 64:
        return "low"
    if bitrate is not None and bitrate >= _BITRATE_LOSSLESS:
        return "lossless"
    canon = audio_codec(codec)
    if canon in _LOSSLESS_CODECS:
        return "lossless"
    if canon in _HQ_CODECS:
        return "hq"
    if bitrate is not None and bitrate >= _BITRATE_HQ:
        return "hq"
    if bitrate is not None and bitrate >= _BITRATE_STANDARD:
        return "standard"
    if bitrate is not None and bitrate > 0:
        return "low"
    return "unknown"


def quality_badge(tier: str) -> str:
    """档位 → 徽章文本（仅 lossless/hq 有徽章，其余为空）"""
    return {"lossless": "LOSSLESS", "hq": "HQ"}.get(tier, "")
