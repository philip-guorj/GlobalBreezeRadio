#!/usr/bin/env python3
"""
上传端侧字幕模型到静态站点目录，供 App 首次点 CC 时按需下载。

两种模型：
  · whisper   —— LiteRT 单文件 whisper_tiny_30s_i8.litertlm（40MB）
  · moonshine —— Moonshine Streaming Tiny 目录（7 个文件，约 51MB，默认引擎）

默认只写沙箱 /var/www/breezeradio-dev/models/，**绝不误写生产**；
生产需显式 --target prod（发放时由人手动执行）。

用法：
    python3 scripts/upload_litert_model.py                        # 沙箱，whisper
    python3 scripts/upload_litert_model.py --model moonshine      # 沙箱，Moonshine
    python3 scripts/upload_litert_model.py --model moonshine --target prod
"""
import argparse
import hashlib
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client, run  # noqa: E402

TARGETS = {
    "sandbox": ("/var/www/breezeradio-dev", "https://dev.breezeradio.com.cn"),
    "prod": ("/var/www/breezeradio", "https://breezeradio.com.cn"),
}

# 文件名 → 期望字节数（与 Android 侧 MoonshineSubtitleEngine.MODEL_SIZES 保持一致）
MOONSHINE_FILES = {
    "frontend.ort": 8_324_600,
    "encoder.ort": 7_569_200,
    "adapter.ort": 1_319_440,
    "cross_kv.ort": 1_264_384,
    "decoder_kv.ort": 32_403_688,
    "streaming_config.json": 509,
    "tokenizer.bin": 249_974,
}


def model_spec(name):
    """返回 (本地路径, 远端相对站点根的目录, [(文件名, 期望字节数或 None)])"""
    if name == "whisper":
        f = "whisper_tiny_30s_i8.litertlm"
        return os.path.join(ROOT, "models", f), "models", [(f, None)]
    local_dir = os.path.join(ROOT, "models", "moonshine-streaming-tiny")
    return (local_dir, "models/moonshine-streaming-tiny",
            [(f, size) for f, size in MOONSHINE_FILES.items()])


def md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def http_check(base, rel_dir, filename, size):
    url = f"{base}/{rel_dir}/{filename}"
    print(f"🌐 HTTP 校验: {url}")
    req = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(req, timeout=30) as r:
        clen = r.headers.get("Content-Length")
        print(f"   HTTP {r.status}  Content-Length={clen}")
        if r.status != 200:
            sys.exit("❌ HTTP 状态非 200")
        if clen and size and int(clen) != size:
            sys.exit(f"❌ HTTP 长度不一致: {clen} != {size}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", choices=["whisper", "moonshine"], default="whisper")
    ap.add_argument("--target", choices=["sandbox", "prod"], default="sandbox")
    ap.add_argument("--skip-http-check", action="store_true")
    args = ap.parse_args()

    local, rel_dir, files = model_spec(args.model)
    site_root, base = TARGETS[args.target]
    remote_dir = f"{site_root}/{rel_dir}"

    # 硬性安全断言：沙箱路径只能落在 breezeradio-dev 下，生产路径必须精确匹配
    if args.target == "sandbox" and not remote_dir.startswith("/var/www/breezeradio-dev"):
        sys.exit("❌ 沙箱路径越界")
    if args.target == "prod" and not remote_dir.startswith("/var/www/breezeradio/models"):
        sys.exit("❌ 生产路径异常")

    # 本地完整性检查
    to_upload = []
    for name, expected in files:
        path = os.path.join(local, name)
        if not os.path.isfile(path):
            sys.exit(f"❌ 本地模型文件不存在: {path}")
        size = os.path.getsize(path)
        if expected is not None and size < expected * 0.99:
            sys.exit(f"❌ 模型文件不完整: {name} {size} B（应约 {expected} B）")
        if expected is None and size < 40_000_000:
            sys.exit(f"❌ 模型文件不完整: {name} {size} B")
        to_upload.append((name, path, size))

    total = sum(s for _, _, s in to_upload)
    print(f"📦 模型: {args.model}  {len(to_upload)} 个文件  共 {total:,} B")
    print(f"🎯 目标: {args.target}  {remote_dir}/")

    client = get_ssh_client()
    try:
        run(client, f"mkdir -p {remote_dir}", timeout=30)
        sftp = client.open_sftp()
        try:
            for name, path, size in to_upload:
                local_md5 = md5(path)
                remote = f"{remote_dir}/{name}"
                tmp = remote + ".tmp"
                print(f"⬆️  {name}  {size:,} B  md5={local_md5}")
                sftp.put(path, tmp)
                st = sftp.stat(tmp)
                if st.st_size != size:
                    sys.exit(f"❌ 远端大小不一致: {name} {st.st_size} != {size}")
                out, err = run(client, f"md5sum {tmp}", timeout=60)
                remote_md5 = out.split()[0] if out else ""
                if remote_md5 != local_md5:
                    sys.exit(f"❌ md5 不一致: {name} {remote_md5} != {local_md5}")
                # 原子替换，避免下载过程中读到半截文件
                run(client, f"chmod 644 {tmp} && mv -f {tmp} {remote}", timeout=30)
                print(f"   ✅ 已就位: {remote}")
        finally:
            sftp.close()

        if not args.skip_http_check:
            for name, _, size in to_upload:
                http_check(base, rel_dir, name, size)
            print("✅ 全部文件可通过 HTTPS 按需下载")
    finally:
        client.close()


if __name__ == "__main__":
    main()
