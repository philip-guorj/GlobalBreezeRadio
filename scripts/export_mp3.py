#!/usr/bin/env python3
"""
export_mp3.py — 从 IndexedDB 导出 BR 下载的音频，统一转码为标准 MP3

用法:
    python scripts/export_mp3.py                          # 导出到默认目录 (./exported_mp3/)
    python scripts/export_mp3.py --output D:\Music        # 导出到指定目录
    python scripts/export_mp3.py --dry-run                # 仅列出可导出的文件，不实际导出

处理逻辑:
    - direct 流 (MP3/AAC): 直接复制或转码为 MP3
    - hls 流 (TS 分段): 拼接 TS → FFmpeg 转码为 MP3
    - 加密 .brradio: 先 AES-GCM 解密 → 再转码

依赖:
    - pip install plyvel  (或使用 selenium 方式读取 IndexedDB)
    - ffmpeg 已安装并在 PATH 中
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

# ============ 常量 ============
BRADIO_KEY = bytes([
    0x42, 0x52, 0x41, 0x44, 0x49, 0x4f, 0x5f, 0x4b,
    0x45, 0x59, 0x5f, 0x32, 0x30, 0x32, 0x36, 0x5f,
    0x42, 0x52, 0x45, 0x45, 0x5a, 0x45, 0x52, 0x41,
    0x44, 0x49, 0x4f, 0x5f, 0x53, 0x45, 0x43, 0x00
])

DEFAULT_OUTPUT = Path(__file__).parent.parent / "exported_mp3"
CHROME_PROFILE = os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\User Data\Default")
EDGE_PROFILE = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default")


# ============ IndexedDB 读取 ============

def _find_leveldb_path():
    """查找 Chrome/Edge 的 IndexedDB LevelDB 目录"""
    candidates = []
    for profile in [CHROME_PROFILE, EDGE_PROFILE]:
        idx_dir = Path(profile) / "IndexedDB"
        if idx_dir.exists():
            for sub in idx_dir.iterdir():
                if sub.is_dir() and sub.name.endswith(".leveldb"):
                    candidates.append(sub)
    return candidates


def _read_indexeddb_entries():
    """
    通过直接读取 LevelDB 文件来获取 BreezeRadioCache 数据。
    如果 plyvel 不可用，回退到 selenium + CDP 方式。
    """
    # 方式 1: plyvel 直接读 LevelDB
    try:
        import plyvel
        return _read_via_plyvel()
    except ImportError:
        pass

    # 方式 2: selenium + Chrome DevTools Protocol
    try:
        return _read_via_selenium()
    except Exception:
        pass

    # 方式 3: 手动解析 LevelDB 日志文件（最后手段）
    return _read_via_manual()


def _read_via_plyvel():
    """通过 plyvel 直接读取 LevelDB"""
    import plyvel

    leveldb_dirs = _find_leveldb_path()
    entries = []

    for db_dir in leveldb_dirs:
        try:
            db = plyvel.DB(str(db_dir), create_if_missing=False)
            for key, value in db:
                try:
                    # LevelDB key 是数字编码的，value 是 JSON
                    data = json.loads(value.decode("utf-8", errors="replace"))
                    if isinstance(data, dict) and "stationId" in data and ("blob" in data or "segments" in data):
                        entries.append(data)
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
            db.close()
        except Exception as e:
            print(f"  ⚠️ 无法读取 {db_dir}: {e}")

    return entries


def _read_via_selenium():
    """通过 Selenium + CDP 从浏览器读取 IndexedDB"""
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options
    from selenium.webdriver.chrome.service import Service

    options = Options()
    options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-gpu")
    options.add_argument(f"--user-data-dir={CHROME_PROFILE}")
    options.add_argument("--profile-directory=Default")

    # 尝试自动找 chromedriver
    driver = None
    for cmd in ["chromedriver", "chromedriver.exe"]:
        path = shutil.which(cmd)
        if path:
            driver = webdriver.Chrome(service=Service(path), options=options)
            break

    if not driver:
        raise RuntimeError("找不到 chromedriver，请安装: pip install selenium && 下载 chromedriver")

    try:
        # 通过 CDP 执行 JS 读取 IndexedDB
        script = """
        (async function() {
            const DB_NAME = 'BreezeRadioCache';
            const STORE_NAME = 'audioCache';
            return new Promise((resolve, reject) => {
                const req = indexedDB.open(DB_NAME, 1);
                req.onsuccess = function(e) {
                    const db = e.target.result;
                    const tx = db.transaction(STORE_NAME, 'readonly');
                    const store = tx.objectStore(STORE_NAME);
                    const getAll = store.getAll();
                    getAll.onsuccess = function() {
                        // 序列化 blob 为 base64
                        const entries = getAll.result.map(entry => {
                            const e = {...entry};
                            if (e.blob) {
                                e._blobBase64 = null;  // blob 太大，不序列化
                                e._blobSize = e.blob.size;
                                e._blobType = e.blob.type;
                            }
                            if (e.segments) {
                                e._segmentCount = e.segments.length;
                                e._segmentsTotalSize = e.segments.reduce((s, seg) => s + seg.size, 0);
                                e.segments = undefined;
                            }
                            e.blob = undefined;
                            return e;
                        });
                        resolve(JSON.stringify(entries));
                    };
                    getAll.onerror = function() { reject(getAll.error); };
                };
                req.onerror = function() { reject(req.error); };
            });
        })();
        """
        result = driver.execute_script(script)
        entries = json.loads(result)
        print(f"  ✅ 从浏览器读取到 {len(entries)} 个条目（元数据）")
        print(f"  ⚠️  Selenium 方式无法读取 blob 二进制数据，仅获取元数据")
        print(f"  💡 建议安装 plyvel 直接读取 LevelDB: pip install plyvel")
        return entries
    finally:
        driver.quit()


def _read_via_manual():
    """手动解析 LevelDB 日志文件"""
    leveldb_dirs = _find_leveldb_path()
    entries = []

    for db_dir in leveldb_dirs:
        # 读取 .log 文件
        for log_file in sorted(db_dir.glob("*.log")):
            try:
                with open(log_file, "rb") as f:
                    data = f.read()
                # 尝试提取 JSON 片段
                text = data.decode("utf-8", errors="replace")
                # 找 JSON 对象
                for match in re.finditer(r'\{[^{}]*"stationId"[^{}]*\}', text):
                    try:
                        obj = json.loads(match.group())
                        if "stationId" in obj:
                            entries.append(obj)
                    except json.JSONDecodeError:
                        continue
            except Exception:
                continue

    return entries


# ============ 解密 .brradio ============

def decrypt_brradio(encrypted_path: Path) -> bytes:
    """解密 .brradio 文件，返回原始音频数据"""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    with open(encrypted_path, "rb") as f:
        raw = f.read()

    # 验证 header "BRAD"
    if raw[:4] != b"BRAD":
        raise ValueError("不是有效的 .brradio 文件")

    version = raw[4:6]
    iv = raw[6:18]
    encrypted = raw[18:]

    aesgcm = AESGCM(BRADIO_KEY)
    decrypted = aesgcm.decrypt(iv, encrypted, None)
    return decrypted


# ============ FFmpeg 转码 ============

def _run_ffmpeg(input_path: str, output_path: str, bitrate: str = "128k") -> bool:
    """用 FFmpeg 将任意音频转为标准 MP3"""
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", input_path,
        "-codec:a", "libmp3lame",
        "-b:a", bitrate,
        "-ar", "44100",
        "-ac", "2",
        "-map_metadata", "0",
        output_path
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if result.returncode != 0:
            print(f"    ❌ FFmpeg 错误: {result.stderr.strip()[:200]}")
            return False
        return True
    except subprocess.TimeoutExpired:
        print(f"    ❌ FFmpeg 超时（5分钟）")
        return False
    except FileNotFoundError:
        print(f"    ❌ 找不到 ffmpeg，请确认已安装并在 PATH 中")
        return False


def _probe_audio(input_path: str) -> dict:
    """用 ffprobe 获取音频信息"""
    cmd = [
        "ffprobe", "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams", input_path
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if result.returncode == 0:
            return json.loads(result.stdout)
    except Exception:
        pass
    return {}


# ============ 主流程 ============

def export_entries(entries: list, output_dir: Path, dry_run: bool = False):
    """导出并转码所有条目"""
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir = Path(tempfile.mkdtemp(prefix="br_export_"))

    success = 0
    failed = 0
    skipped = 0

    for i, entry in enumerate(entries):
        name = entry.get("name", "未知电台")
        safe_name = re.sub(r'[\\/:*?"<>|]', "_", name)
        entry_type = entry.get("type", "direct")
        cached_at = entry.get("cachedAt", 0)
        date_str = ""
        if cached_at:
            from datetime import datetime
            dt = datetime.fromtimestamp(cached_at / 1000)
            date_str = dt.strftime("%Y%m%d_%H%M")

        output_file = output_dir / f"{safe_name}_{date_str}.mp3"

        # 跳过已存在的文件
        if output_file.exists():
            print(f"[{i+1}/{len(entries)}] ⏭️  {output_file.name} (已存在)")
            skipped += 1
            continue

        print(f"[{i+1}/{len(entries)}] 🔄 {name} ({entry_type})...")

        if dry_run:
            size_mb = (entry.get("size", 0) or entry.get("_blobSize", 0)) / 1024 / 1024
            dur_min = (entry.get("durationMs", 0) or 0) / 60000
            print(f"    📋 类型={entry_type}, 大小≈{size_mb:.1f}MB, 时长≈{dur_min:.0f}分钟")
            skipped += 1
            continue

        try:
            temp_input = _prepare_input(entry, temp_dir, i)
            if not temp_input:
                print(f"    ❌ 无法提取音频数据")
                failed += 1
                continue

            # 转码为 MP3
            bitrate = str(entry.get("bitrate", 128) or 128) + "k"
            if _run_ffmpeg(str(temp_input), str(output_file), bitrate):
                size_mb = output_file.stat().st_size / 1024 / 1024
                print(f"    ✅ {output_file.name} ({size_mb:.1f} MB)")
                success += 1
            else:
                failed += 1

            # 清理临时文件
            if temp_input.exists():
                temp_input.unlink()

        except Exception as e:
            print(f"    ❌ 错误: {e}")
            failed += 1

    # 清理临时目录
    try:
        shutil.rmtree(temp_dir)
    except Exception:
        pass

    print(f"\n{'='*60}")
    print(f"导出完成: ✅ {success}  |  ❌ {failed}  |  ⏭️ {skipped}")
    print(f"输出目录: {output_dir}")
    print(f"{'='*60}")


def _prepare_input(entry: dict, temp_dir: Path, index: int) -> Path | None:
    """根据条目类型准备 FFmpeg 输入文件"""
    entry_type = entry.get("type", "direct")

    if entry_type == "direct":
        return _prepare_direct(entry, temp_dir, index)
    elif entry_type == "hls":
        return _prepare_hls(entry, temp_dir, index)
    else:
        print(f"    ⚠️ 未知类型: {entry_type}")
        return None


def _prepare_direct(entry: dict, temp_dir: Path, index: int) -> Path | None:
    """处理直连流：blob 数据 → 临时文件"""
    import base64

    # 优先从 _blobBase64 还原（export-data.js 导出的格式）
    b64 = entry.get("_blobBase64")
    if b64:
        data = base64.b64decode(b64)
        ext = _guess_ext(entry)
        temp_file = temp_dir / f"direct_{index}.{ext}"
        temp_file.write_bytes(data)
        return temp_file

    # 尝试 blob 字段（可能来自其他导出方式）
    blob = entry.get("blob")
    if blob and isinstance(blob, dict) and "_data" in blob:
        data = base64.b64decode(blob["_data"])
        ext = _guess_ext(entry)
        temp_file = temp_dir / f"direct_{index}.{ext}"
        temp_file.write_bytes(data)
        return temp_file

    # blob 被跳过（太大）
    if entry.get("_blobSkipped"):
        size_mb = (entry.get("_blobSize", 0) or 0) / 1024 / 1024
        print(f"    ⚠️ blob 过大 ({size_mb:.1f}MB)，导出时已跳过")
        return None

    return None


def _prepare_hls(entry: dict, temp_dir: Path, index: int) -> Path | None:
    """处理 HLS 流：拼接 TS 分段 → 临时文件"""
    import base64

    # 优先从 _segments 还原（export-data.js 导出的格式）
    segments = entry.get("_segments")
    if not segments:
        # 也尝试原始 segments 字段
        segments = entry.get("segments")

    if not segments:
        return None

    # 拼接所有 TS 分段
    temp_file = temp_dir / f"hls_{index}.ts"
    total_written = 0
    skipped_segs = 0

    with open(temp_file, "wb") as f:
        for seg in segments:
            if isinstance(seg, dict) and "_data" in seg:
                f.write(base64.b64decode(seg["_data"]))
                total_written += seg.get("size", 0)
            elif isinstance(seg, bytes):
                f.write(seg)
                total_written += len(seg)
            elif isinstance(seg, dict) and seg.get("_skipped"):
                skipped_segs += 1
            elif isinstance(seg, dict) and "size" in seg:
                # 只有元数据，无法还原
                skipped_segs += 1

    if skipped_segs > 0:
        print(f"    ⚠️ {skipped_segs} 个 TS 分段过大被跳过")

    if total_written == 0:
        temp_file.unlink()
        return None

    return temp_file


def _guess_ext(entry: dict) -> str:
    """根据 codec 猜测文件扩展名"""
    codec = (entry.get("codec") or "").upper()
    if "AAC" in codec:
        return "aac"
    elif "MP3" in codec or "MPEG" in codec:
        return "mp3"
    elif "OGG" in codec or "VORBIS" in codec:
        return "ogg"
    return "mp3"


# ============ 从浏览器导出的 JSON 文件读取 ============

def read_from_json(json_path: str) -> list:
    """从预先导出的 JSON 文件读取条目（含 base64 blob 数据）"""
    with open(json_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, list):
        return data
    if isinstance(data, dict) and "entries" in data:
        return data["entries"]
    return []


# ============ CLI ============

def main():
    parser = argparse.ArgumentParser(
        description="从 IndexedDB 导出 BR 下载的音频，统一转码为标准 MP3"
    )
    parser.add_argument(
        "--output", "-o",
        default=str(DEFAULT_OUTPUT),
        help=f"输出目录 (默认: {DEFAULT_OUTPUT})"
    )
    parser.add_argument(
        "--dry-run", "-n",
        action="store_true",
        help="仅列出可导出的文件，不实际导出"
    )
    parser.add_argument(
        "--from-json",
        help="从预先导出的 JSON 文件读取（含 base64 blob 数据）"
    )
    parser.add_argument(
        "--from-browser",
        action="store_true",
        help="通过 Selenium 从浏览器读取 IndexedDB"
    )
    parser.add_argument(
        "--bitrate",
        default="128k",
        help="MP3 比特率 (默认: 128k)"
    )

    args = parser.parse_args()
    output_dir = Path(args.output)

    print("=" * 60)
    print("BR 音频导出 → MP3 转码工具")
    print("=" * 60)

    # 获取条目
    entries = []

    if args.from_json:
        print(f"\n📂 从 JSON 文件读取: {args.from_json}")
        entries = read_from_json(args.from_json)
    elif args.from_browser:
        print("\n🌐 通过浏览器读取 IndexedDB...")
        entries = _read_via_selenium()
    else:
        # 默认：尝试 plyvel → selenium → manual
        print("\n🔍 搜索 IndexedDB 数据...")
        entries = _read_indexeddb_entries()

    if not entries:
        print("\n❌ 未找到任何音频条目")
        print("\n💡 请尝试以下方式之一:")
        print("   1. 先在 BR 应用中打开导出页面，用 JS 导出 JSON:")
        print("      copy(JSON.stringify(await getExportData()))")
        print("      然后: python scripts/export_mp3.py --from-json data.json")
        print("   2. 安装 plyvel 直接读取: pip install plyvel")
        print("   3. 通过浏览器读取: python scripts/export_mp3.py --from-browser")
        sys.exit(1)

    # 按类型统计
    direct_count = sum(1 for e in entries if e.get("type") == "direct")
    hls_count = sum(1 for e in entries if e.get("type") == "hls")
    total_size = sum(e.get("size", 0) or e.get("_blobSize", 0) or 0 for e in entries) / 1024 / 1024

    print(f"\n📊 统计:")
    print(f"   总条目: {len(entries)}")
    print(f"   直连流: {direct_count}")
    print(f"   HLS 流: {hls_count}")
    print(f"   总大小: ~{total_size:.1f} MB")
    print(f"   输出目录: {output_dir}")

    if args.dry_run:
        print("\n🔍 DRY RUN 模式 — 仅列出，不导出\n")

    export_entries(entries, output_dir, dry_run=args.dry_run)


if __name__ == "__main__":
    main()