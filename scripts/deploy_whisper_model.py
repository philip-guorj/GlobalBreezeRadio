#!/usr/bin/env python3
"""
部署 Whisper tiny 量化模型到服务器 /var/www/breezeradio/ 目录。

原理：
  transformers.js 自定义主机模式下，URL 格式为：
    https://<remoteHost>/<remotePathTemplate>
  默认模板为: /{model}/resolve/{revision}/{file}

  所以如果 remoteHost='https://breezeradio.com.cn'，下载路径为：
    https://breezeradio.com.cn/Xenova/whisper-tiny/resolve/main/onnx/encoder_model_quantized.onnx

  对应服务器文件路径：
    /var/www/breezeradio/Xenova/whisper-tiny/resolve/main/onnx/encoder_model_quantized.onnx
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print

# HuggingFace 原始 URL 前缀
HF_BASE = "https://huggingface.co/Xenova/whisper-tiny/resolve/main"
# 服务器目标根目录（与 APK 同目录）
REMOTE_MODEL_DIR = "/var/www/breezeradio/Xenova/whisper-tiny/resolve/main"

# 需要下载的文件清单（量化的 whisper-tiny）
FILES = [
    # 配置文件（小文件）
    "config.json",
    "preprocessor_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "added_tokens.json",
    "special_tokens_map.json",
    "merges.txt",
    "vocab.json",
    "normalizer.json",
    "generation_config.json",
    # 量化 ONNX 模型（~75MB 总量）
    "onnx/encoder_model_quantized.onnx",
    "onnx/decoder_model_quantized.onnx",
    "onnx/decoder_with_past_model_quantized.onnx",
]


def main():
    print("=" * 60)
    print("部署 Whisper tiny 量化模型到服务器")
    print("=" * 60)

    client = get_ssh_client()

    # 1. 创建目录结构
    print("\n[1/3] 创建目录结构...")
    dirs_to_create = [
        REMOTE_MODEL_DIR,
        f"{REMOTE_MODEL_DIR}/onnx",
    ]
    for d in dirs_to_create:
        run_print(client, f"mkdir -p {d}", f"创建目录 {d}")

    # 2. 下载每个文件（跳过已存在的）
    print("\n[2/3] 下载模型文件（从 HuggingFace CDN）...")
    for fname in FILES:
        remote_path = f"{REMOTE_MODEL_DIR}/{fname}"
        download_url = f"{HF_BASE}/{fname}"

        # 检查是否已存在
        out, _ = run(client, f"ls -la {remote_path} 2>/dev/null | wc -l", timeout=10)
        if out.strip() == "1":
            print(f"  ✓ 已存在: {fname}")
            continue

        print(f"  ↓ 下载: {fname}")
        out, err = run(
            client,
            f"wget -q --show-progress '{download_url}' -O '{remote_path}'",
            timeout=300,
        )
        if err:
            print(f"    stdout: {out}")
            print(f"    stderr: {err[:200]}")
        else:
            # 验证大小
            size_out, _ = run(client, f"stat --format=%s '{remote_path}'", timeout=10)
            print(f"    ✓ 完成 ({int(size_out or 0) // 1024} KB)")

    # 3. 验证结果
    print("\n[3/3] 验证部署结果...")
    out, err = run(client, f"find {REMOTE_MODEL_DIR} -type f | wc -l")
    total_files = int(out.strip())
    print(f"  总共 {total_files} 个文件")

    out, err = run(
        client,
        f"du -sh {REMOTE_MODEL_DIR}",
    )
    print(f"  总大小: {out}")

    if total_files >= len(FILES):
        print("\n✅ 模型部署完成！")
        print("  现在需要更新 captions.js 重新启用自定义模型主机。")
    else:
        print(f"\n⚠️  文件数不足（期望 {len(FILES)}，实际 {total_files}）")
        print("  可能存在下载失败的文件，请检查。")

    client.close()


if __name__ == "__main__":
    main()
