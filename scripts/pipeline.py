#!/usr/bin/env python3
"""
pipeline.py — BR 音频一条龙处理工具

流程: 导出 → 转码 MP3 → 转录文字 → 翻译 → 生成字幕

用法:
    # 从 JSON 文件完整处理
    python scripts/pipeline.py --from-json br_exported_audio.json

    # 从单个 MP3 文件处理（跳过导出+转码）
    python scripts/pipeline.py --audio D:\Music\BBC_World.mp3

    # 指定输出目录
    python scripts/pipeline.py --from-json data.json --output D:\learn\

    # 只转录不翻译
    python scripts/pipeline.py --audio test.mp3 --no-translate

    # 指定语言
    python scripts/pipeline.py --audio test.mp3 --lang ja --translate-to zh

依赖:
    pip install openai-whisper openai
    ffmpeg 已安装并在 PATH 中
"""

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

# ============ FFmpeg 路径修复 ============
# WinGet 安装的 ffmpeg 是符号链接，Python subprocess 可能无法调用
# 自动查找真实路径并设置环境变量
_FFMPEG_REAL = None


def _find_ffmpeg():
    """查找可用的 ffmpeg 真实路径"""
    global _FFMPEG_REAL
    if _FFMPEG_REAL:
        return _FFMPEG_REAL

    # 1. 尝试直接调用
    if shutil.which("ffmpeg"):
        try:
            subprocess.run(["ffmpeg", "-version"], capture_output=True, timeout=5)
            _FFMPEG_REAL = "ffmpeg"
            return _FFMPEG_REAL
        except Exception:
            pass

    # 2. 查找 WinGet 安装的真实路径
    import glob as _glob
    base = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages")
    candidates = list(_glob.glob(f"{base}\\*FFmpeg*\\ffmpeg*\\bin\\ffmpeg.exe"))
    if candidates:
        _FFMPEG_REAL = candidates[0]
        return _FFMPEG_REAL

    # 3. 常见安装路径
    for p in [r"C:\ffmpeg\bin\ffmpeg.exe", r"C:\Program Files\ffmpeg\bin\ffmpeg.exe"]:
        if os.path.exists(p):
            _FFMPEG_REAL = p
            return _FFMPEG_REAL

    return None


_FFMPEG_REAL = _find_ffmpeg()
if _FFMPEG_REAL:
    os.environ["PATH"] = os.path.dirname(_FFMPEG_REAL) + os.pathsep + os.environ.get("PATH", "")
    print(f"[pipeline] FFmpeg: {_FFMPEG_REAL}")
else:
    print("[pipeline] ⚠️ 未找到 FFmpeg，转码功能不可用")

# ============ 常量 ============
DEFAULT_OUTPUT = Path(__file__).parent.parent / "exported_mp3"
SUPPORTED_LANGS = {
    "auto": "自动检测",
    "zh": "中文", "en": "英语", "ja": "日语", "ko": "韩语",
    "fr": "法语", "de": "德语", "es": "西班牙语", "ru": "俄语",
    "pt": "葡萄牙语", "it": "意大利语", "ar": "阿拉伯语",
}

# ============ 步骤 1: 导出 + 转码 ============

def step_export_and_convert(entries: list, output_dir: Path) -> list[Path]:
    """从 JSON 条目导出音频并转码为 MP3，返回 MP3 文件路径列表"""
    import base64 as b64

    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir = Path(tempfile.mkdtemp(prefix="br_pipeline_"))
    mp3_files = []

    for i, entry in enumerate(entries):
        name = entry.get("name", "未知电台")
        safe_name = re.sub(r'[\\/:*?"<>|]', "_", name)
        entry_type = entry.get("type", "direct")
        cached_at = entry.get("cachedAt", 0)
        date_str = ""
        if cached_at:
            dt = datetime.fromtimestamp(cached_at / 1000)
            date_str = dt.strftime("%Y%m%d_%H%M")

        output_file = output_dir / f"{safe_name}_{date_str}.mp3"

        if output_file.exists():
            print(f"  ⏭️  {output_file.name} (已存在)")
            mp3_files.append(output_file)
            continue

        print(f"  🔄 [{i+1}/{len(entries)}] {name} ({entry_type})...")

        # 准备输入文件
        temp_input = None
        if entry_type == "direct":
            blob_b64 = entry.get("_blobBase64")
            if blob_b64:
                ext = _guess_ext(entry)
                temp_input = temp_dir / f"direct_{i}.{ext}"
                temp_input.write_bytes(b64.b64decode(blob_b64))
        elif entry_type == "hls":
            segments = entry.get("_segments") or entry.get("segments")
            if segments:
                temp_input = temp_dir / f"hls_{i}.ts"
                with open(temp_input, "wb") as f:
                    for seg in segments:
                        if isinstance(seg, dict) and "_data" in seg:
                            f.write(b64.b64decode(seg["_data"]))

        if not temp_input or not temp_input.exists():
            print(f"    ❌ 无法提取音频数据")
            continue

        # FFmpeg 转码
        bitrate = str(entry.get("bitrate", 128) or 128) + "k"
        if _run_ffmpeg(str(temp_input), str(output_file), bitrate):
            size_mb = output_file.stat().st_size / 1024 / 1024
            print(f"    ✅ {output_file.name} ({size_mb:.1f} MB)")
            mp3_files.append(output_file)
        else:
            print(f"    ❌ 转码失败")

        if temp_input.exists():
            temp_input.unlink()

    shutil.rmtree(temp_dir, ignore_errors=True)
    return mp3_files


def _guess_ext(entry: dict) -> str:
    codec = (entry.get("codec") or "").upper()
    if "AAC" in codec:
        return "aac"
    elif "OGG" in codec or "VORBIS" in codec:
        return "ogg"
    return "mp3"


def _run_ffmpeg(input_path: str, output_path: str, bitrate: str = "128k") -> bool:
    import shutil
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", input_path,
        "-codec:a", "libmp3lame", "-b:a", bitrate,
        "-ar", "44100", "-ac", "2",
        output_path
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        return result.returncode == 0
    except Exception:
        return False


# ============ 步骤 2: 转录 (Whisper) ============

def step_transcribe(mp3_files: list[Path], lang: str = "auto", model_size: str = "medium") -> dict:
    """
    用 openai-whisper 转录 MP3 文件
    返回 {mp3_path: {"text": str, "segments": [{"start": float, "end": float, "text": str}]}}
    """
    import whisper

    print(f"\n📝 加载 Whisper 模型 ({model_size})...")
    # 设置 HF 镜像避免被墙
    import os as _os
    _os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
    model = whisper.load_model(model_size)
    print(f"   ✅ 模型就绪")

    results = {}
    for i, mp3_path in enumerate(mp3_files):
        print(f"\n🎤 [{i+1}/{len(mp3_files)}] 转录: {mp3_path.name}...")

        transcribe_opts = {"task": "transcribe"}
        if lang != "auto":
            transcribe_opts["language"] = lang

        result = model.transcribe(str(mp3_path), **transcribe_opts)

        detected_lang = result.get("language", "?")
        print(f"   检测语言: {detected_lang}")

        segments = []
        full_text_parts = []
        for seg in result.get("segments", []):
            segments.append({
                "start": seg["start"],
                "end": seg["end"],
                "text": seg["text"].strip()
            })
            full_text_parts.append(seg["text"].strip())

        full_text = " ".join(full_text_parts)

        # 保存转录文本
        txt_path = mp3_path.with_suffix(".txt")
        txt_path.write_text(full_text, encoding="utf-8")
        print(f"   📄 原文: {txt_path.name} ({len(full_text)} 字)")

        results[str(mp3_path)] = {
            "text": full_text,
            "segments": segments,
            "language": detected_lang,
            "txt_path": str(txt_path),
        }

    return results


# ============ 步骤 3: 翻译 + 生成字幕 ============

def step_translate_and_subtitle(
    transcription_results: dict,
    translate_to: str = "zh",
    provider: str = "nvidia",
) -> dict:
    """
    翻译转录文本并生成 SRT 字幕
    返回 {mp3_path: {"translation": str, "srt_path": str}}
    """
    from openai import OpenAI

    # 获取 API 配置
    api_key, base_url, model = _get_ai_config(provider)
    if not api_key:
        print("\n⚠️ 未配置 AI API Key，跳过翻译")
        print("   设置环境变量: BR_AI_NVIDIA_API_KEY=xxx")
        return {}

    client = OpenAI(api_key=api_key, base_url=base_url)
    print(f"\n🌐 翻译引擎: {provider} ({model})")

    results = {}
    for mp3_path, data in transcription_results.items():
        text = data["text"]
        if not text or len(text) < 10:
            print(f"   ⏭️  {Path(mp3_path).name}: 文本太短，跳过翻译")
            continue

        print(f"\n🔤 翻译: {Path(mp3_path).name} → {translate_to}...")

        # 逐句翻译（保持分段对应）
        segments = data["segments"]
        translated_segments = _translate_segments(client, model, segments, translate_to)

        # 合并翻译全文
        full_translation = " ".join(s["translation"] for s in translated_segments if s["translation"])

        # 保存翻译文本
        lang_suffix = translate_to
        txt_path = Path(mp3_path).with_suffix(f".{lang_suffix}.txt")
        txt_path.write_text(full_translation, encoding="utf-8")
        print(f"   📄 译文: {txt_path.name} ({len(full_translation)} 字)")

        # 生成 SRT 字幕
        srt_path = Path(mp3_path).with_suffix(".srt")
        _generate_srt(segments, translated_segments, srt_path)
        print(f"   🎬 字幕: {srt_path.name}")

        results[mp3_path] = {
            "translation": full_translation,
            "translated_segments": translated_segments,
            "srt_path": str(srt_path),
            "translation_txt_path": str(txt_path),
        }

    return results


def _translate_segments(client, model: str, segments: list, target_lang: str) -> list:
    """逐批翻译字幕段落"""
    BATCH_SIZE = 15
    translated = []

    for i in range(0, len(segments), BATCH_SIZE):
        batch = segments[i:i + BATCH_SIZE]
        # 构建带编号的翻译请求
        lines = []
        for j, seg in enumerate(batch):
            idx = i + j + 1
            lines.append(f"[{idx}] {seg['text']}")

        prompt = "\n".join(lines)
        lang_name = SUPPORTED_LANGS.get(target_lang, target_lang)

        try:
            response = client.chat.completions.create(
                model=model,
                messages=[{
                    "role": "system",
                    "content": (
                        f"你是一个专业翻译。将以下文本翻译成{lang_name}。"
                        f"保留编号格式 [N] 译文。只输出翻译结果，不要解释。"
                    )
                }, {
                    "role": "user",
                    "content": prompt
                }],
                temperature=0.3,
                max_tokens=2000,
            )
            result_text = response.choices[0].message.content.strip()

            # 解析带编号的翻译结果
            parsed = _parse_numbered_translation(result_text, len(batch), i)
            translated.extend(parsed)

        except Exception as e:
            print(f"   ⚠️ 翻译批次 {i//BATCH_SIZE+1} 失败: {e}")
            # 失败时保留空翻译
            for seg in batch:
                translated.append({"start": seg["start"], "end": seg["end"],
                                   "original": seg["text"], "translation": ""})

    return translated


def _parse_numbered_translation(text: str, expected_count: int, start_idx: int) -> list:
    """解析 [N] 译文 格式的翻译结果"""
    results = []
    pattern = re.compile(r'\[(\d+)\]\s*(.*?)(?=\[\d+\]|$)', re.DOTALL)
    matches = pattern.findall(text)

    parsed = {}
    for num_str, content in matches:
        num = int(num_str)
        parsed[num] = content.strip()

    for j in range(expected_count):
        idx = start_idx + j + 1
        results.append({
            "translation": parsed.get(idx, ""),
        })

    return results


def _generate_srt(original_segments: list, translated_segments: list, output_path: Path):
    """生成双语 SRT 字幕文件"""
    lines = []
    for i, (orig, trans) in enumerate(zip(original_segments, translated_segments)):
        idx = i + 1
        start_time = _format_srt_time(orig.get("start", 0))
        end_time = _format_srt_time(orig.get("end", 0))

        # 双语字幕：原文在上，译文在下
        text = orig.get("original", orig.get("text", ""))
        translation = trans.get("translation", "")
        if translation:
            text += "\n" + translation

        lines.append(f"{idx}")
        lines.append(f"{start_time} --> {end_time}")
        lines.append(text)
        lines.append("")  # 空行分隔

    output_path.write_text("\n".join(lines), encoding="utf-8")


def _format_srt_time(seconds: float) -> str:
    """格式化为 SRT 时间戳 HH:MM:SS,mmm"""
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = int(seconds % 60)
    ms = int((seconds - int(seconds)) * 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


# ============ AI 配置 ============

def _get_ai_config(provider: str) -> tuple:
    """获取 AI API 配置 (api_key, base_url, model)，优先环境变量，其次 .env 文件"""
    import os as _os

    # 尝试从 .env 文件加载
    _env_file = Path(__file__).parent.parent / ".env"
    if _env_file.exists():
        try:
            with open(_env_file, "r", encoding="utf-8") as _f:
                for _line in _f:
                    _line = _line.strip()
                    if _line and not _line.startswith("#") and "=" in _line:
                        _key, _val = _line.split("=", 1)
                        _key = _key.strip()
                        _val = _val.strip().strip('"').strip("'")
                        if _key and _val and _key not in _os.environ:
                            _os.environ[_key] = _val
        except Exception:
            pass

    providers = {
        "nvidia": {
            "key_env": "BR_AI_NVIDIA_API_KEY",
            "base_url": "https://integrate.api.nvidia.com/v1",
            "model": "deepseek-ai/deepseek-v4-flash",
        },
        "glm": {
            "key_env": "BR_AI_GLM_API_KEY",
            "base_url": "https://open.bigmodel.cn/api/paas/v4",
            "model": "glm-4.7-flash",
        },
        "groq": {
            "key_env": "BR_AI_GROQ_API_KEY",
            "base_url": "https://api.groq.com/openai/v1",
            "model": "gemma2-9b-it",
        },
    }

    cfg = providers.get(provider, providers["nvidia"])
    api_key = _os.getenv(cfg["key_env"], "")
    return api_key, cfg["base_url"], cfg["model"]


# ============ 主流程 ============

def main():
    parser = argparse.ArgumentParser(
        description="BR 音频一条龙: 导出 → 转码 MP3 → 转录 → 翻译 → 字幕"
    )
    parser.add_argument("--from-json", help="从 export-data.js 导出的 JSON 文件")
    parser.add_argument("--audio", help="单个 MP3 文件路径（跳过导出+转码）")
    parser.add_argument("--output", "-o", default=str(DEFAULT_OUTPUT), help="输出目录")
    parser.add_argument("--lang", default="auto", help="音频语言 (auto/zh/en/ja/... 默认自动检测)")
    parser.add_argument("--translate-to", default="zh", help="翻译目标语言 (默认 zh)")
    parser.add_argument("--no-translate", action="store_true", help="只转录不翻译")
    parser.add_argument("--model", default="medium", help="Whisper 模型大小 (tiny/base/small/medium/large)")
    parser.add_argument("--provider", default="nvidia", help="翻译 AI provider (nvidia/glm/groq)")
    parser.add_argument("--dry-run", action="store_true", help="仅列出，不实际处理")

    args = parser.parse_args()
    output_dir = Path(args.output)
    output_dir.mkdir(parents=True, exist_ok=True)

    print("=" * 60)
    print("BR 音频一条龙处理")
    print("=" * 60)

    mp3_files = []

    # ---- 步骤 1: 导出 + 转码 ----
    if args.from_json:
        print(f"\n📂 读取 JSON: {args.from_json}")
        with open(args.from_json, "r", encoding="utf-8") as f:
            data = json.load(f)
        entries = data.get("entries", data) if isinstance(data, dict) else data
        print(f"   共 {len(entries)} 个条目")

        if args.dry_run:
            for e in entries:
                size_mb = (e.get("size", 0) or 0) / 1024 / 1024
                print(f"   📋 {e.get('name', '?')} | {e.get('type', '?')} | ~{size_mb:.1f}MB")
            return

        print("\n🎵 步骤 1/3: 导出 + 转码 MP3...")
        mp3_files = step_export_and_convert(entries, output_dir)
        if not mp3_files:
            print("❌ 没有成功转码的文件")
            return
        print(f"\n   ✅ 共 {len(mp3_files)} 个 MP3 文件")

    elif args.audio:
        audio_path = Path(args.audio)
        if not audio_path.exists():
            print(f"❌ 文件不存在: {args.audio}")
            return
        # 如果不是 mp3，先转码
        if audio_path.suffix.lower() != ".mp3":
            mp3_path = output_dir / (audio_path.stem + ".mp3")
            if not mp3_path.exists():
                print(f"\n🎵 转码: {audio_path.name} → MP3...")
                if _run_ffmpeg(str(audio_path), str(mp3_path)):
                    print(f"   ✅ {mp3_path.name}")
                else:
                    print("   ❌ 转码失败")
                    return
            mp3_files = [mp3_path]
        else:
            mp3_files = [audio_path]
    else:
        print("❌ 请指定 --from-json 或 --audio")
        return

    # ---- 步骤 2: 转录 ----
    print(f"\n🎤 步骤 2/3: Whisper 转录 ({args.model})...")
    transcription_results = step_transcribe(mp3_files, lang=args.lang, model_size=args.model)

    # ---- 步骤 3: 翻译 + 字幕 ----
    if args.no_translate:
        print("\n⏭️  跳过翻译（--no-translate）")
    else:
        print(f"\n🔤 步骤 3/3: 翻译 → {args.translate_to} + 生成字幕...")
        step_translate_and_subtitle(
            transcription_results,
            translate_to=args.translate_to,
            provider=args.provider,
        )

    # ---- 汇总 ----
    print(f"\n{'=' * 60}")
    print("✅ 处理完成！")
    print(f"   输出目录: {output_dir}")
    print(f"\n📁 生成文件:")
    for mp3_path in mp3_files:
        stem = Path(mp3_path).stem
        print(f"   {stem}.mp3  — 标准 MP3 音频")
        print(f"   {stem}.txt  — 转录原文")
        if not args.no_translate:
            print(f"   {stem}.{args.translate_to}.txt — 翻译文本")
            print(f"   {stem}.srt  — 双语字幕")
    print(f"{'=' * 60}")


if __name__ == "__main__":
    main()