#!/usr/bin/env python3
"""
BR 电台音频内容分析脚本 v2（2026-05 优化版）
使用 ffmpeg 下载 15s 音频采样 → numpy 帧级 FFT 时序分析：

改进 vs v1:
  - 帧级分析（~46ms 窗口，50% 重叠），提取时序变化特征
  - 频谱谱通量 (spectral flux)：帧间频谱变化率（作为辅助特征）
  - 人声频段 300~2500Hz（覆盖 F1~F3 共振峰），排除乐器泛音干扰
  - 谐波集中度分析：音乐的频谱峰更集中，言语更分散
  - 基于真实 16 站数据的多特征决策树评分，优先使用 std_centroid（质心标准差）

v2.1 改进（累计统计模式）:
  - audio_type 不再由单次 15s 采样决定
  - 每次分析累加 audio_content_stats（JSONB），SQL 写入时自动取主导类型
  - 分析次数越多，分类越准确，混合内容电台的自然收敛
  - audio_analysis_count 记录累计分析次数
  - 配合 --daily-pct 每日扫描，7 天覆盖一轮 ~4 次分析

v2.2 改进（语速检测）:
  - 新增 audio_speech_rate（SPM 音节/分钟）：能量包络音节检测法
  - 原理：人说话每个音节对应一个能量脉冲，平滑包络后峰值计数
  - 仅对 speech/mixed 类型计算（音乐节拍会误检）
  - 分档参考: 慢 <180 SPM / 中 180~240 SPM / 快 >240 SPM
  - 纯 numpy 实现，无新增依赖

输出特征:
  - audio_type:          speech / music / mixed / silence（累计主导类型）
  - audio_content_stats: JSONB 累计类型计数（如 {"speech":5, "music":2, "total":7}）
  - audio_analysis_count: 累计分析次数
  - audio_energy:        RMS 能量 (0.0~1.0)
  - audio_pitch:         频谱质心 (Hz)
  - audio_speech_ratio:  人声频段能量占比 (0.0~1.0)
  - audio_tempo:         过零率 (粗略节奏指标)
  - audio_flux:          频谱谱通量 (帧间频谱变化率)
  - audio_rms:           本次解码的全局 RMS (0.0~1.0)，供 verify_audio 复用判活
  - audio_probe_loudness_db: 同一次解码顺带取得的 ffmpeg volumedetect 平均响度 (dBFS)
      说明: -af volumedetect 是直通滤镜，音频不经二次解码、不产生额外流量，
      仅把 mean_volume 打到 stderr。落库到独立列，不改动 loudness_db 原路径。

默认启用自适应并发 (--adaptive)：
  - 根据服务器 CPU 负载自动调整并发数
  - 目标负载 ~70%，确保留足资源给 API 服务
  - 最大并发 12（避免资源抢占）

运行时间限制：
  - 默认最长运行 1 小时（可自定义 --max-run-time）
  - 超时自动停止，下次运行继续
  - 避免长时间占用服务器资源

仅依赖: ffmpeg + numpy (已安装)

用法:
  python3 analyze_audio_content.py                          # 自适应全量分析
  python3 analyze_audio_content.py --limit 500              # 只分析 500 条
  python3 analyze_audio_content.py --priority               # 按点击量排序，优先分析高人气
  python3 analyze_audio_content.py --daily-pct 15           # 每日扫 15% 最久未分析的电台
  python3 analyze_audio_content.py --skip-analyzed          # 跳过 7 天内已分析的数据
  python3 analyze_audio_content.py --no-skip-invalid        # 不过滤无效电台
  python3 analyze_audio_content.py --workers 5              # 初始并发数
  python3 analyze_audio_content.py --max-workers 12         # 最大并发数
  python3 analyze_audio_content.py --max-run-time 1800      # 最长30分钟
  python3 analyze_audio_content.py --no-adaptive            # 关闭自动调整
  python3 analyze_audio_content.py --timeout 25             # 25 秒超时
  python3 analyze_audio_content.py --dry-run                # 仅测试不写库
"""

import argparse
import asyncio
import logging
import os as os_module
import platform
import re
import sys
import time
from datetime import datetime

import numpy as np
import psycopg2
import psycopg2.extras

from db_config import get_conn

# ============================================================
# 配置
# ============================================================

DEFAULT_CONCURRENCY = 3          # 初始并发数（降低：避免影响正常服务）
DEFAULT_MIN_WORKERS = 1
DEFAULT_MAX_WORKERS = 40         # 最大并发数（从12提升到40，充分利用CPU）
DEFAULT_TIMEOUT = 25             # 首次连接可能较慢，给多一点时间
SAMPLE_DURATION = 15             # 采样秒数
TARGET_LOAD = 0.75               # 目标 CPU 负载（保留25%资源给API服务）
MAX_RUN_TIME = 3600              # 最大运行时间（1小时，避免长时间占用资源）

# 人声频段 (Hz) — 覆盖主要共振峰 F1~F3 范围
_VOICE_FREQ_LOW = 300
_VOICE_FREQ_HIGH = 2500

# 时区 → 国家代码映射（用于 --region 过滤）
REGION_MAP = {
    "china": ["CN", "HK", "TW", "MO"],
    "uk": ["GB", "IE"],
    "us": ["US", "CA"],
}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("audio_analysis")

NULL_DEVICE = "NUL" if platform.system() == "Windows" else "/dev/null"


# ============================================================
# 自适应并发 — CPU 负载检测
# ============================================================

def _get_cpu_count():
    """获取 CPU 核心数"""
    try:
        return os_module.cpu_count() or 1
    except Exception:
        return 1


def _get_cpu_load() -> float | None:
    """
    获取当前 CPU 使用率 (0.0~1.0)。
    Linux/Mac 用 os.getloadavg()，其他平台返回 None。
    """
    try:
        load_1, _, _ = os_module.getloadavg()
        return load_1 / _get_cpu_count()
    except (AttributeError, OSError):
        return None


def _adjust_workers(current: int, target_load: float,
                    min_w: int, max_w: int) -> int:
    """根据当前 CPU 负载调整并发数"""
    load = _get_cpu_load()
    if load is None:
        return current  # 非 Linux 平台不动

    # 安全阈值：如果负载已 > 0.98，立即减半
    if load > 0.98:
        return max(min_w, current // 2)

    # 超过目标太多 → 减少 1~2
    if load > target_load + 0.05:
        return max(min_w, current - max(1, int((load - target_load) * 20)))
    # 低于目标较多 → 增加 1~2
    if load < target_load - 0.10:
        return min(max_w, current + max(1, int((target_load - load) * 10)))
    # 在目标附近不动
    return current


# ============================================================
# ffmpeg 可用性检查
# ============================================================

def check_ffmpeg():
    import shutil
    if shutil.which("ffmpeg") is None:
        logger.error("ffmpeg 未安装，请先安装 ffmpeg")
        sys.exit(1)


_MEAN_VOLUME_RE = re.compile(r"mean_volume:\s*([-\d.]+)\s*dB")


def parse_mean_volume(stderr_text):
    """从 ffmpeg stderr 提取 volumedetect 的 mean_volume (dBFS)，取不到返回 None"""
    if not stderr_text:
        return None
    m = _MEAN_VOLUME_RE.search(stderr_text)
    if not m:
        return None
    try:
        return round(float(m.group(1)), 1)
    except ValueError:
        return None


def pcm_rms(raw_bytes: bytes) -> float:
    """计算 s16le PCM 的全局 RMS (0.0~1.0)；口径与 audio_probe._rms 一致"""
    samples = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(samples ** 2)))


# ============================================================
# 数据库操作
# ============================================================

def get_stations(limit=None, skip_analyzed=False, skip_invalid=True,
                 priority=False, stale_first=False, region=None):
    """获取待分析的电台列表

    Args:
        limit: 最多取多少条
        skip_analyzed: 跳过 7 天内已分析过的
        skip_invalid: 跳过标注无效的电台 (lastcheckok=false)
        priority: 保留参数兼容，排序统一为新收录优先（id DESC）
        stale_first: 最久未分析的排最前（用于每日滚动扫描，防老电台饿死）
        region: 区域过滤，如 "china" / "uk" / "us"，使用 REGION_MAP
    """
    conn = get_conn()
    try:
        conditions = ["url IS NOT NULL", "url != ''"]
        if skip_analyzed:
            conditions.append(
                "(audio_analyzed_at IS NULL "
                "OR audio_analyzed_at < NOW() - INTERVAL '7 days')"
            )
        if skip_invalid:
            conditions.append(
                "(lastcheckok = true OR lastcheckok IS NULL)"
            )
        if region and region in REGION_MAP:
            codes = [f"'{c}'" for c in REGION_MAP[region]]
            conditions.append(f"countrycode IN ({','.join(codes)})")
        where = "WHERE " + " AND ".join(conditions)

        if stale_first:
            order_by = "audio_analyzed_at ASC NULLS FIRST, id ASC"
        else:
            # 新收录优先（--skip-analyzed 已过滤近期分析过的，剩下的按 id DESC 新的先测）
            order_by = "id DESC"
        sql = f"SELECT id, url, url_resolved FROM stations {where} ORDER BY {order_by}"
        if limit:
            sql += f" LIMIT {limit}"
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql)
            return cur.fetchall()
    finally:
        conn.close()


def get_valid_station_count(region=None) -> int:
    """获取当前有效电台总数（用于按比例计算每日扫描量）

    Args:
        region: 区域过滤（可选），如 "china" / "uk" / "us"
    """
    conn = get_conn()
    try:
        conditions = ["url IS NOT NULL", "url != ''",
                       "(lastcheckok = true OR lastcheckok IS NULL)"]
        if region and region in REGION_MAP:
            codes = [f"'{c}'" for c in REGION_MAP[region]]
            conditions.append(f"countrycode IN ({','.join(codes)})")
        sql = "SELECT count(*) FROM stations WHERE " + " AND ".join(conditions)
        with conn.cursor() as cur:
            cur.execute(sql)
            return cur.fetchone()[0]
    finally:
        conn.close()


def update_analysis(conn, results):
    """批量更新分析结果（累计统计模式）

    每次更新不覆盖 audio_type，而是累加计数到 audio_content_stats（JSONB），
    再从中计算主导类型写入 audio_type。分析次数越多，分类越准确。
    """
    import json

    now = datetime.now()
    ids = [r["id"] for r in results]

    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 一次性读取所有电台的当前统计
        cur.execute(
            "SELECT id, audio_content_stats, audio_analysis_count "
            "FROM stations WHERE id = ANY(%s)",
            (ids,),
        )
        cur_stats = {row["id"]: row for row in cur.fetchall()}

    with conn.cursor() as cur:
        for r in results:
            sid = r["id"]
            audio_type = r.get("audio_type")
            if audio_type is None:
                continue

            # 读取或初始化累计统计
            existing = cur_stats.get(sid, {})
            if existing.get("audio_content_stats"):
                stats = dict(existing["audio_content_stats"])
            else:
                stats = {"speech": 0, "music": 0, "mixed": 0, "silence": 0, "total": 0}

            # 累加
            stats[audio_type] = stats.get(audio_type, 0) + 1
            stats["total"] += 1

            # 语速累计均值（多轮采样平滑，稀释单次瞬时波动/误检）
            sr_now = r.get("audio_speech_rate")
            sr_sum = float(stats.get("speech_rate_sum", 0.0) or 0.0)
            sr_count = int(stats.get("speech_rate_count", 0) or 0)
            if isinstance(sr_now, (int, float)) and 90 <= sr_now <= 500:
                sr_sum += sr_now
                sr_count += 1
            stats["speech_rate_sum"] = round(sr_sum, 1)
            stats["speech_rate_count"] = sr_count
            audio_speech_rate = round(sr_sum / sr_count, 1) if sr_count > 0 else None

            # 计算主导类型（取累加次数最多的）
            type_counts = {k: v for k, v in stats.items()
                           if k not in ("total", "speech_rate_sum", "speech_rate_count")}
            dominant_type = max(type_counts, key=type_counts.get)

            # 语速概念只适用于语音类电台（speech/mixed）；
            # 音乐台即使个别采样段有人声，主导类型为 music/silence 时语速置空
            if dominant_type in ("music", "silence"):
                audio_speech_rate = None

            # 同一路解码顺带产出的 rms / 响度：只在本次取到值时更新，
            # 避免解析失败时把上一轮的有效值冲成 NULL
            probe_rms = r.get("audio_rms")
            probe_loud = r.get("probe_loudness_db")
            probe_at = now if probe_rms is not None else None

            cur.execute(
                """UPDATE stations
                   SET audio_type = %s,
                       audio_energy = %s,
                       audio_pitch = %s,
                       audio_speech_ratio = %s,
                       audio_tempo = %s,
                       audio_flux = %s,
                       audio_speech_rate = %s,
                       audio_content_stats = %s::jsonb,
                       audio_analysis_count = %s,
                       audio_analyzed_at = %s,
                       audio_rms = COALESCE(%s, audio_rms),
                       audio_probe_loudness_db = COALESCE(%s, audio_probe_loudness_db),
                       audio_probe_at = COALESCE(%s, audio_probe_at),
                       updated_at = NOW()
                   WHERE id = %s""",
                (
                    dominant_type,
                    r.get("audio_energy"),
                    r.get("audio_pitch"),
                    r.get("audio_speech_ratio"),
                    r.get("audio_tempo"),
                    r.get("audio_flux"),
                    audio_speech_rate,
                    json.dumps(stats),
                    stats["total"],
                    now,
                    probe_rms,
                    probe_loud,
                    probe_at,
                    sid,
                ),
            )
    conn.commit()


# ============================================================
# 音频分析核心 — 帧级时序分析 + 多特征分类
# ============================================================

# 帧参数：2048 采样点 ≈ 46ms @ 44100Hz，50% 重叠
_FRAME_SIZE = 2048
_HOP_LENGTH = 1024

# 人声频段 (Hz) — 覆盖 F1~F3 共振峰范围
_VOICE_FREQ_LOW = 300
_VOICE_FREQ_HIGH = 2500

# 低频段 (Hz) — 音乐特征的标志性频段（贝斯/底鼓）
_LOW_FREQ_CUTOFF = 200

# 高频段 (Hz) — 高于此频率的能量通常来自音乐的高频泛音
_HIGH_FREQ_CUTOFF = 4000


def _frame_audio(samples: np.ndarray) -> np.ndarray:
    """将音频信号切分为重叠帧，返回 (n_frames, frame_size) 数组"""
    n = len(samples)
    n_frames = max(1, (n - _FRAME_SIZE) // _HOP_LENGTH + 1)
    frames = np.zeros((n_frames, _FRAME_SIZE), dtype=np.float32)
    for i in range(n_frames):
        start = i * _HOP_LENGTH
        frames[i] = samples[start:start + _FRAME_SIZE]
    return frames


def _frame_fft_features(frames: np.ndarray, sample_rate: int):
    """对每一帧进行加窗 FFT 并提取特征，返回各特征数组"""
    n_frames = frames.shape[0]
    window = np.hanning(_FRAME_SIZE)
    freqs = np.fft.rfftfreq(_FRAME_SIZE, d=1.0 / sample_rate)

    # 加窗 + FFT 一次性完成
    windowed = frames * window[np.newaxis, :]
    mags = np.abs(np.fft.rfft(windowed))  # (n_frames, n_bins)

    with np.errstate(invalid='ignore', divide='ignore'):
        total_mag = np.sum(mags, axis=1)  # (n_frames,)
        safe_total = np.where(total_mag > 1e-10, total_mag, 1.0)

        # ---- 频谱质心 ----
        centroid = np.where(total_mag > 1e-10,
                            np.sum(freqs[np.newaxis, :] * mags, axis=1) / safe_total,
                            0.0)

        # ---- 频谱质心方差（= spectral bandwidth） ----
        bandwidth = np.where(total_mag > 1e-10,
                             np.sqrt(np.sum(((freqs[np.newaxis, :] - centroid[:, np.newaxis]) ** 2) * mags, axis=1) / safe_total),
                             0.0)

        # ---- 各频段能量比 ----
        total_energy = np.sum(mags ** 2, axis=1)
        safe_energy = np.where(total_energy > 1e-10, total_energy, 1.0)

        # 低频 (< 200Hz)
        low_mask = freqs <= _LOW_FREQ_CUTOFF
        low_energy = np.sum(mags[:, low_mask] ** 2, axis=1)
        low_ratio = np.where(total_energy > 1e-10, low_energy / safe_energy, 0.0)

        # 人声频段 (300~2500Hz — 共振峰 F1~F3 范围)
        voice_mask = (freqs >= _VOICE_FREQ_LOW) & (freqs <= _VOICE_FREQ_HIGH)
        voice_energy = np.sum(mags[:, voice_mask] ** 2, axis=1)
        voice_ratio = np.where(total_energy > 1e-10, voice_energy / safe_energy, 0.0)

        # 高频段 (> 4000Hz) — 音乐的高频泛音
        high_mask = freqs >= _HIGH_FREQ_CUTOFF
        high_energy = np.sum(mags[:, high_mask] ** 2, axis=1)
        high_ratio = np.where(total_energy > 1e-10, high_energy / safe_energy, 0.0)

        # ---- 85% 频谱滚降点（Spectral Rolloff） ----
        cumsum = np.cumsum(mags, axis=1)
        total_cum = cumsum[:, -1:]
        rolloff_idx = np.argmax(cumsum >= 0.85 * total_cum, axis=1)
        rolloff = freqs[rolloff_idx]

        # ---- 过零率 ----
        signs = np.sign(frames)
        zcr = np.sum(np.abs(np.diff(signs, axis=1)), axis=1) / (2 * _FRAME_SIZE)

        # ---- 谐波峰值比：音乐有更清晰的谐波峰 ----
        sorted_mags = np.sort(mags, axis=1)[:, ::-1]
        top_n = max(5, mags.shape[1] // 20)
        top_energy = np.sum(sorted_mags[:, :top_n] ** 2, axis=1)
        harmonic_ratio = np.where(total_energy > 1e-10, top_energy / safe_energy, 0.0)

    return {
        "centroid": centroid,         # (n_frames,) 频谱质心
        "bandwidth": bandwidth,       # (n_frames,) 频谱带宽
        "low_ratio": low_ratio,       # (n_frames,) 低频占比
        "voice_ratio": voice_ratio,   # (n_frames,) 人声频段占比
        "high_ratio": high_ratio,     # (n_frames,) 高频占比
        "rolloff": rolloff,           # (n_frames,) 滚降点
        "zcr": zcr,                   # (n_frames,) 过零率
        "harmonic_ratio": harmonic_ratio,  # (n_frames,) 谐波集中度
        "mags": mags,                 # (n_frames, n_bins) 用于 flux 计算
    }


def _compute_spectral_flux(mags: np.ndarray) -> float:
    """计算频谱谱通量（帧间频谱变化的平均值）"""
    if mags.shape[0] < 2:
        return 0.0
    # 帧间 L2 距离均值
    diff = mags[1:] - mags[:-1]
    # 只取正变化（onset）— 更鲁棒
    pos_diff = np.maximum(diff, 0)
    flux_per_frame = np.sqrt(np.sum(pos_diff ** 2, axis=1)) / mags.shape[1]
    return float(np.mean(flux_per_frame))


def _estimate_speech_rate(frames: np.ndarray, sample_rate: int) -> float | None:
    """
    基于能量包络的音节检测估算语速 (SPM = 音节/分钟)。

    原理：人说话时每个音节对应一个能量脉冲（元音核）。对帧能量包络
    平滑后检测局部峰值（音节核心），统计单位时间内的峰值数即为语速。

    分档参考（供前端展示）:
      慢速 < 180 SPM（适合初级听众/语言学习者）
      中速 180~240 SPM（标准播音语速）
      快速 > 240 SPM（母语/高级听众）

    仅对语音类内容调用（speech/mixed）；纯音乐/静音返回 None。
    不依赖 scipy，手工实现峰值检测（numpy-only）。
    """
    n_frames = frames.shape[0]
    if n_frames < 10:
        return None

    # 帧 RMS 能量包络
    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)

    # 平滑包络（约 3 帧 ≈ 70ms 窗口，消除帧间毛刺）
    kernel = np.ones(3) / 3.0
    env = np.convolve(rms, kernel, mode="same")

    peak_val = float(env.max())
    if peak_val < 0.03:
        # 能量太低（静音/极弱信号）
        return None

    # 动态阈值：均值 + 0.6×标准差，且不低于峰值的 20%
    thr = max(float(np.mean(env) + 0.6 * np.std(env)), 0.2 * peak_val, 0.02)

    # 峰间最小间隔：150ms（两个音节不可能更近）
    min_dist = max(2, int(0.150 * sample_rate / _HOP_LENGTH))

    # 局部峰值检测（上升沿→下降沿，且高度超过阈值）
    peak_positions = []
    for i in range(1, n_frames - 1):
        if env[i] > thr and env[i] >= env[i - 1] and env[i] > env[i + 1]:
            if not peak_positions or i - peak_positions[-1] >= min_dist:
                peak_positions.append(i)

    n_peaks = len(peak_positions)
    # 峰值过少（15s 内少于 5 个音节）→ 该采样段语音内容不足（广告/间隙/静音），
    # 语速不可靠，返回 None 不参与统计
    if n_peaks < 5:
        return None

    # 间隔规律性校验：真实语音的音节间隔不规律（CV≈0.1~0.6），
    # 而音乐节拍/机械音高度规律（CV<0.04，鼓机/MIDI 完全为 0）。
    # 间隔过于规律 → 疑似节拍器/音乐节拍，跳过。
    if n_peaks >= 3:
        intervals = np.diff(np.asarray(peak_positions, dtype=np.float64))
        cv = float(intervals.std() / (intervals.mean() + 1e-9))
        if cv < 0.05:
            return None

    duration = n_frames * _HOP_LENGTH / sample_rate
    spm = n_peaks / duration * 60.0
    # 人类正常说话 >90 SPM；<90 说明该采样段语音比例过低（低估），不可靠。
    # >500 SPM 明显误检。超出区间返回 None。
    if spm < 90 or spm > 500:
        return None
    return round(spm, 1)


def analyze_pcm(raw_bytes: bytes, sample_rate: int = 44100) -> dict:
    """
    对原始 PCM s16le 数据进行帧级时序 FFT 分析，返回特征字典。

    改进点 vs 旧版：
    - 帧级分析（~46ms 窗口，50% 重叠），获取时序变化信息
    - 频谱质心标准差 (std_centroid)：言语的语调/音素变化远大于音乐的稳定音高
    - 高频比 (>4kHz)：言语的摩擦音产生丰富高频，音乐经压缩后高频较少
    - 带宽/质心比：音乐的频谱宽但变化小，言语以窄频段变化为主
    - 基于 16 个真实电台测试数据的决策树分类
    """

    # 解析 PCM → float32
    samples = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if len(samples) < _FRAME_SIZE:
        return {
            "audio_type": "silence",
            "audio_energy": 0.0,
            "audio_pitch": 0.0,
            "audio_speech_ratio": 0.0,
            "audio_tempo": 0.0,
            "audio_flux": 0.0,
            "audio_speech_rate": None,
            "audio_rms": 0.0,
        }

    # 全局 RMS 能量
    rms = float(np.sqrt(np.mean(samples ** 2)))
    energy = min(rms * 10.0, 1.0)

    # 全局过零率（保留作为兼容特征）
    global_zcr = float(np.sum(np.abs(np.diff(np.sign(samples)))) / (2 * (len(samples) - 1)))

    # ---- 帧级分析 ----
    frames = _frame_audio(samples)
    feat = _frame_fft_features(frames, sample_rate)

    n_frames = feat["centroid"].shape[0]

    # ---- 时序聚合 ----
    # mean: 整体平均特征
    mean_centroid = float(np.mean(feat["centroid"]))
    mean_voice = float(np.mean(feat["voice_ratio"]))
    mean_low = float(np.mean(feat["low_ratio"]))
    mean_high = float(np.mean(feat["high_ratio"]))
    mean_rolloff = float(np.mean(feat["rolloff"]))
    mean_harmonic = float(np.mean(feat["harmonic_ratio"]))
    mean_bandwidth = float(np.mean(feat["bandwidth"]))
    mean_zcr = float(np.mean(feat["zcr"]))

    # std: 帧间变化 — 言语变化大，音乐变化小
    std_centroid = float(np.std(feat["centroid"])) if n_frames > 1 else 0.0
    std_voice = float(np.std(feat["voice_ratio"])) if n_frames > 1 else 0.0
    std_low = float(np.std(feat["low_ratio"])) if n_frames > 1 else 0.0
    std_high = float(np.std(feat["high_ratio"])) if n_frames > 1 else 0.0
    std_harmonic = float(np.std(feat["harmonic_ratio"])) if n_frames > 1 else 0.0

    # 频谱谱通量 — 最强区分特征
    flux = _compute_spectral_flux(feat["mags"])

    # ---- 综合评分分类（基于 16 个真实电台测试数据优化） ----
    # 核心发现（按区分力排序）：
    #   1. std_centroid（质心标准差）：Talk=1552-2790, Music=227-1932  → 最佳特征
    #      言语的语调变化远超音乐的稳定音高/和弦
    #   2. mean_high（>4kHz 高频比）：Talk=0.10-0.16, Music=0.001-0.12
    #      言语的摩擦音(/s/ /ʃ/ /f/)产生丰富高频，音乐经过压缩后高频能量低
    #   3. bandwidth/std_centroid 比值：Music=3.0-5.0, Talk=1.1-2.2
    #      音乐的频谱宽但变化小，言语集中在窄频段但变化剧烈
    #   4. mean_zcr：Talk=0.06-0.12, Music=0.02-0.10 — 摩擦音产生更高过零率
    #
    # 方法：决策树评分，speech_points 和 music_points 各自累计

    # 能量太低的直接标记为 silence
    if rms < 0.005:
        audio_type = "silence"
    else:
        speech_points = 0.0
        music_points = 0.0

        # ---- 1. std_centroid（质心标准差）— 最强特征 ----
        if std_centroid > 1500:
            speech_points += 3.0  # 言语的剧烈起伏
        elif std_centroid > 1000:
            speech_points += 1.0  # 中度变化
        elif std_centroid < 600:
            music_points += 3.0   # 非常稳定=持续音高
        elif std_centroid < 1000:
            music_points += 1.0   # 轻度稳定

        # ---- 2. mean_high（>4kHz 高频占比）— 强特征 ----
        if mean_high > 0.10:
            speech_points += 2.0  # 摩擦音丰富
        elif mean_high < 0.04:
            music_points += 2.0   # 压缩后的低频为主
        elif mean_high < 0.08:
            music_points += 1.0

        # ---- 3. mean_zcr（过零率）— 强辅助特征 ----
        if mean_zcr > 0.08:
            speech_points += 2.0
        elif mean_zcr < 0.04:
            music_points += 2.0
        elif mean_zcr < 0.06:
            music_points += 1.0

        # ---- 4. std_voice（人声频段占比方差）— 言语有停顿/换气 ----
        if std_voice > 0.25:
            speech_points += 1.0
        elif std_voice < 0.15:
            music_points += 1.0

        # ---- 5. bandwidth/std_centroid 比值 — 音乐带宽宽但变化小 ----
        bw_ratio = mean_bandwidth / max(std_centroid, 1.0)
        if bw_ratio > 3.0:
            music_points += 2.0  # 音乐：带宽宽/变化小
        elif bw_ratio < 1.5:
            speech_points += 1.0

        # ---- 6. mean_harmonic（谐波集中度）— 音乐的谐波更集中 ----
        if mean_harmonic > 0.94:
            music_points += 2.0
        elif mean_harmonic > 0.91:
            music_points += 1.0
        elif mean_harmonic < 0.87:
            speech_points += 1.0

        # ---- 7. mean_low（<200Hz 低频占比）— 贝斯/底鼓少量贡献 ----
        if mean_low > 0.45:
            music_points += 1.0
        elif mean_low < 0.12:
            speech_points += 1.0

        # ---- 8. mean_bandwidth（频谱带宽）— 音乐频谱更宽 ----
        if mean_bandwidth > 3500:
            music_points += 1.0
        elif mean_bandwidth < 2000:
            speech_points += 1.0

        # ---- 分类决策 ----
        result = music_points - speech_points
        if result >= 5.0:
            audio_type = "music"
        elif result <= -5.0:
            audio_type = "speech"
        else:
            audio_type = "mixed"

    speech_ratio = mean_voice

    # ---- 语速估算（仅语音类内容；纯音乐节拍会误检故跳过） ----
    speech_rate = None
    if audio_type in ("speech", "mixed"):
        speech_rate = _estimate_speech_rate(frames, sample_rate)

    return {
        "audio_type": audio_type,
        "audio_energy": round(energy, 4),
        "audio_pitch": round(mean_centroid, 1),
        "audio_speech_ratio": round(speech_ratio, 4),
        "audio_tempo": round(mean_zcr, 6),
        "audio_flux": round(flux, 6),
        "audio_speech_rate": speech_rate,
        "audio_rms": round(rms, 5),
    }


# ============================================================
# 单个电台分析
# ============================================================

async def analyze_one(station, timeout):
    """使用 ffmpeg 下载 15s PCM → numpy 分析"""
    url = station.get("url_resolved") or station.get("url") or ""
    sid = station["id"]

    # 默认返回 None（保持与 measure_loudness.py 一致的模式）
    result = {
        "id": sid,
        "audio_type": None,
        "audio_energy": None,
        "audio_pitch": None,
        "audio_speech_ratio": None,
        "audio_tempo": None,
        "audio_flux": None,
        "audio_speech_rate": None,
        "audio_rms": None,
        "probe_loudness_db": None,
    }

    if not url:
        return result

    # ffmpeg: 下载 15s 单声道 44100Hz 原始 PCM (s16le)
    # -af volumedetect 是直通滤镜：音频原样流过，只把 mean_volume 打到 stderr，
    # 因此顺带取得响度不需要第二次解码、不增加流量。
    cmd = [
        "ffmpeg", "-y",
        "-t", str(SAMPLE_DURATION),
        "-i", url,
        "-af", "volumedetect",
        "-ac", "1",       # 单声道
        "-ar", "44100",   # 采样率
        "-f", "s16le",    # 原始 PCM 格式
        "-",
    ]

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        try:
            stdout_bytes, stderr_bytes = await asyncio.wait_for(
                proc.communicate(), timeout=timeout
            )
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return result

        if len(stdout_bytes) < 256:
            # 数据太少无法分析
            return result

        # 分析 PCM 数据
        features = analyze_pcm(stdout_bytes)
        result.update(features)
        # 同路解码顺带取得的响度（独立列，不覆盖 loudness_db）
        result["probe_loudness_db"] = parse_mean_volume(
            (stderr_bytes or b"").decode("utf-8", "ignore"))
        return result

    except FileNotFoundError:
        logger.error("ffmpeg 不可用，请先安装")
        raise
    except asyncio.CancelledError:
        pass
    except Exception as e:
        logger.debug(f"  [{sid}] 分析异常: {e}")

    return result


# ============================================================
# 并发执行（支持自适应）
# ============================================================

async def run_analysis(stations, concurrency, timeout, dry_run=False,
                       adaptive=False, target_load=TARGET_LOAD,
                       min_workers=DEFAULT_MIN_WORKERS,
                       max_workers=DEFAULT_MAX_WORKERS,
                       max_run_time=MAX_RUN_TIME):
    """并发分析所有电台，adaptive 模式下动态调整并发数
    
    Args:
        max_run_time: 最大运行时间(秒)，超时自动停止
    """
    total = len(stations)
    ok_count = 0
    fail_count = 0

    conn = None if dry_run else get_conn()
    current_workers = concurrency
    cpu_ok = _get_cpu_load() is not None
    if adaptive and not cpu_ok:
        logger.warning("当前系统不支持 CPU 负载检测，回退到固定并发")
        adaptive = False

    start_time = time.monotonic()
    i = 0

    while i < total:
        # === 检查运行时间限制 ===
        elapsed = time.monotonic() - start_time
        if elapsed >= max_run_time:
            logger.info(
                f"\n⏰ 已达到最大运行时间 ({max_run_time}s = {max_run_time//60}分钟)"
                f"，已处理 {i}/{total} 条，成功 {ok_count} 条"
            )
            logger.info(
                f"💡 提示: 下次运行将继续分析剩余 {total - i} 条电台"
            )
            break
        
        # === 自适应调整：每批前检查负载 ===
        if adaptive:
            new_workers = _adjust_workers(current_workers, target_load,
                                          min_workers, max_workers)
            if new_workers != current_workers:
                load_now = _get_cpu_load()
                logger.info(
                    f"  ⚙ 并发调整: {current_workers}→{new_workers} "
                    f"(负载 {load_now:.0%})"
                )
                current_workers = new_workers

        batch_size = min(current_workers, total - i)
        batch = stations[i: i + batch_size]
        tasks = [analyze_one(s, timeout) for s in batch]
        batch_results = await asyncio.gather(*tasks)
        i += batch_size

        batch_ok = sum(1 for r in batch_results if r.get("audio_type") is not None)
        ok_count += batch_ok
        fail_count += len(batch) - batch_ok

        # 入库
        if not dry_run and conn:
            update_analysis(conn, batch_results)

        elapsed = time.monotonic() - start_time
        rate = (i) / elapsed if elapsed > 0 else 0
        eta = (total - i) / rate if rate > 0 else 0

        # 日志：带当前负载和并发数
        load_str = f"负载={_get_cpu_load():.0%} " if adaptive or cpu_ok else ""
        logger.info(
            f"  [{i:>5}/{total}] "
            f"{load_str}"
            f"w={current_workers} "
            f"OK={batch_ok:>3} FAIL={len(batch) - batch_ok:>3} "
            f"({rate:.1f}/s, ETA {eta:.0f}s)"
        )

    if conn:
        conn.close()

    elapsed = time.monotonic() - start_time
    logger.info(
        f"完成: {ok_count} 成功, {fail_count} 失败, 耗时 {elapsed:.0f}s"
        f"  {'[自适应并发]' if adaptive else ''}"
    )
    return ok_count, fail_count


# ============================================================
# 主流程
# ============================================================

def main():
    parser = argparse.ArgumentParser(
        description="BR 电台音频内容分析 (ffmpeg + numpy FFT)"
    )
    parser.add_argument("--limit", type=int, default=0, help="分析数量限制")
    parser.add_argument("--workers", type=int, default=DEFAULT_CONCURRENCY,
                        help="初始并发数（默认5）")
    parser.add_argument("--adaptive", dest="adaptive", action="store_true",
                        default=True,
                        help="启用自适应并发（默认开启）")
    parser.add_argument("--no-adaptive", dest="adaptive", action="store_false",
                        help="关闭自适应并发")
    parser.add_argument("--target-load", type=float, default=TARGET_LOAD,
                        help="目标 CPU 负载 (0.0~1.0，默认0.95)")
    parser.add_argument("--min-workers", type=int, default=DEFAULT_MIN_WORKERS,
                        help="最小并发数（默认1）")
    parser.add_argument("--max-workers", type=int, default=DEFAULT_MAX_WORKERS,
                        help="最大并发数（默认12）")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT,
                        help="单次超时秒数")
    parser.add_argument("--max-run-time", type=int, default=MAX_RUN_TIME,
                        help="最大运行时间秒数（默认3600=1小时）")
    parser.add_argument("--skip-analyzed", action="store_true",
                        help="跳过 7 天内已分析的电台")
    parser.add_argument("--skip-invalid", dest="skip_invalid", action="store_true",
                        default=True,
                        help="跳过标注无效的电台（默认开启）")
    parser.add_argument("--no-skip-invalid", dest="skip_invalid", action="store_false",
                        help="不过滤无效电台")
    parser.add_argument("--priority", action="store_true",
                        help="优先模式：按点击量排序，先分析人气高的")
    parser.add_argument("--daily-pct", type=float, default=0,
                        help="每日扫描比例 (1~100)：按此比例取最久未分析的电台，"
                             "与 --priority --skip-analyzed 互斥")
    parser.add_argument("--region", type=str, default=None,
                        choices=list(REGION_MAP.keys()) + [None],
                        help="区域过滤：china / uk / us（仅分析该区域电台）")
    parser.add_argument("--dry-run", action="store_true", help="仅测试不写库")
    args = parser.parse_args()

    check_ffmpeg()

    logger.info("=" * 60)
    logger.info("BR 电台音频内容分析")
    cpu_count = _get_cpu_count()
    logger.info(f"  CPU: {cpu_count}核  "
                f"初始并发: {args.workers}  "
                f"超时: {args.timeout}s  "
                f"采样: {SAMPLE_DURATION}s")
    if args.adaptive:
        logger.info(f"  自适应: ON  "
                    f"目标负载: {args.target_load:.0%}  "
                    f"范围: {args.min_workers}~{args.max_workers}")
    else:
        logger.info(f"  自适应: OFF (固定 {args.workers} 并发)")
    logger.info(f"  ⏰ 运行限制: {args.max_run_time}s = {args.max_run_time//60}分钟")
    if args.dry_run:
        logger.info("  [DRY-RUN — 不写入数据库]")
    if args.daily_pct > 0:
        logger.info(f"  [每日扫描模式 — 取 {args.daily_pct:.0f}% 最久未分析的电台]")
    elif args.priority:
        logger.info("  [优先模式 — 按点击量排序]")
    if args.skip_invalid:
        logger.info("  [跳过无效电台]")
    if args.region:
        codes = REGION_MAP[args.region]
        logger.info(f"  [区域: {args.region} ({','.join(codes)})]")

    # 计算 limit
    limit = args.limit or None
    stale_first = False
    if args.daily_pct > 0:
        total = get_valid_station_count(region=args.region)
        limit = max(1, int(total * args.daily_pct / 100))
        stale_first = True  # 最久未分析的优先
        logger.info(f"  有效电台总数({args.region or '全部'}): {total} → 本次扫描: {limit} 条 ({args.daily_pct:.0f}%)")

    stations = get_stations(
        limit=limit,
        skip_analyzed=args.skip_analyzed,
        skip_invalid=args.skip_invalid,
        priority=args.priority,
        stale_first=stale_first,
        region=args.region,
    )
    logger.info(f"  待分析: {len(stations)} 条")

    if not stations:
        logger.info("无数据，退出")
        return 0

    asyncio.run(run_analysis(
        stations, args.workers, args.timeout, args.dry_run,
        adaptive=args.adaptive,
        target_load=args.target_load,
        min_workers=args.min_workers,
        max_workers=args.max_workers,
        max_run_time=args.max_run_time,
    ))
    return 0


if __name__ == "__main__":
    sys.exit(main())
