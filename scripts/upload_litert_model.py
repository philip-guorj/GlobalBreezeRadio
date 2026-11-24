#!/usr/bin/env python3
"""
上传 LiteRT 端侧字幕模型到静态站点目录，供 App 首次点 CC 时按需下载。

默认只写沙箱 /var/www/breezeradio-dev/models/，**绝不误写生产**；
生产需显式 --target prod（发放时由人手动执行）。

用法：
    python3 scripts/upload_litert_model.py                 # 沙箱（默认）
    python3 scripts/upload_litert_model.py --target prod  # 生产，需显式指定
"""
import argparse
import hashlib
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client, run  # noqa: E402

MODEL = "whisper_tiny_30s_i8.litertlm"
LOCAL = os.path.join(ROOT, "models", MODEL)
EXPECTED_SIZE = 41804416
TARGETS = {
    "sandbox": ("/var/www/breezeradio-dev/models", "https://dev.breezeradio.com.cn"),
    "prod": ("/var/www/breezeradio/models", "https://breezeradio.com.cn"),
}


def md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", choices=["sandbox", "prod"], default="sandbox")
    ap.add_argument("--skip-http-check", action="store_true")
    args = ap.parse_args()

    if not os.path.isfile(LOCAL):
        sys.exit(f"❌ 本地模型不存在: {LOCAL}")
    size = os.path.getsize(LOCAL)
    if size < 40_000_000:
        sys.exit(f"❌ 模型不完整: {size} B（应约 {EXPECTED_SIZE} B）")

    remote_dir, base = TARGETS[args.target]
    # 硬性安全断言：沙箱路径只能落在 breezeradio-dev 下
    if args.target == "sandbox" and not remote_dir.startswith("/var/www/breezeradio-dev"):
        sys.exit("❌ 沙箱路径越界")
    if args.target == "prod" and remote_dir != "/var/www/breezeradio/models":
        sys.exit("❌ 生产路径异常")

    local_md5 = md5(LOCAL)
    print(f"📦 本地模型: {size} B  md5={local_md5}")
    print(f"🎯 目标: {args.target}  {remote_dir}/{MODEL}")

    client = get_ssh_client()
    try:
        run(client, f"mkdir -p {remote_dir}", timeout=30)
        remote = f"{remote_dir}/{MODEL}"
        tmp = remote + ".tmp"
        sftp = client.open_sftp()
        try:
            print("⬆️  上传中（约 40MB）...")
            sftp.put(LOCAL, tmp)
            print("✅ 上传完成，校验远端大小与 md5")
            st = sftp.stat(tmp)
            if st.st_size != size:
                sys.exit(f"❌ 远端大小不一致: {st.st_size} != {size}")
            out, err = run(client, f"md5sum {tmp}", timeout=60)
            remote_md5 = out.split()[0] if out else ""
            if remote_md5 != local_md5:
                sys.exit(f"❌ md5 不一致: {remote_md5} != {local_md5}")
            # 原子替换，避免下载过程中读到半截文件
            run(client, f"chmod 644 {tmp} && mv -f {tmp} {remote}", timeout=30)
            print(f"✅ 已就位: {remote}  ({size} B, md5={local_md5})")
        finally:
            sftp.close()

        if not args.skip_http_check:
            url = f"{base}/models/{MODEL}"
            print(f"🌐 HTTP 校验: {url}")
            req = urllib.request.Request(url, method="HEAD")
            with urllib.request.urlopen(req, timeout=25) as r:
                clen = r.headers.get("Content-Length")
                print(f"   HTTP {r.status}  Content-Length={clen}")
                if r.status != 200:
                    sys.exit("❌ HTTP 状态非 200")
                if clen and int(clen) != size:
                    sys.exit(f"❌ HTTP 长度不一致: {clen} != {size}")
            print("✅ 模型可通过 HTTPS 按需下载")
    finally:
        client.close()


if __name__ == "__main__":
    main()
