#!/usr/bin/env python3
"""
从 HuggingFace 下载 Whisper Tiny 量化模型文件（~75MB），
保存为自家服务器可用的目录结构：

    models/Xenova/whisper-tiny/resolve/main/
        config.json
        preprocessor_config.json
        tokenizer.json
        generation_config.json
        encoder_model_quantized.onnx
        decoder_model_merged_quantized.onnx

上传到服务器 /var/www/breezeradio/ 后即可通过
https://breezeradio.com.cn/models/Xenova/whisper-tiny/resolve/main/ 访问。

用法：
    python scripts/download_whisper_model.py
    python scripts/download_whisper_model.py --dest ./models    # 自定义目标目录
"""

import os
import sys
import argparse

# 解决 Windows GBK 控制台打印 emoji 报错 UnicodeEncodeError
if sys.platform == 'win32' and hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

try:
    from huggingface_hub import hf_hub_download
except ImportError:
    print("正在安装 huggingface_hub...")
    os.system(f"{sys.executable} -m pip install huggingface_hub -q")
    from huggingface_hub import hf_hub_download

# Whisper tiny 量化模型文件列表
MODEL_FILES = [
    "config.json",
    "preprocessor_config.json",
    "tokenizer.json",
    "generation_config.json",
    "encoder_model_quantized.onnx",
    "decoder_model_merged_quantized.onnx",
]

# HuggingFace 模型仓库 ID
REPO_ID = "Xenova/whisper-tiny"
REVISION = "main"


def download_model(dest_dir: str) -> str:
    """下载模型文件到本地目录，返回保存路径"""
    # 目标目录结构：{dest_dir}/Xenova/whisper-tiny/resolve/main/
    output_dir = os.path.join(dest_dir, REPO_ID, "resolve", REVISION)
    os.makedirs(output_dir, exist_ok=True)

    print(f"📥 从 HuggingFace 下载 {REPO_ID} ({REVISION})")
    print(f"   目标目录: {output_dir}")
    print(f"   共 {len(MODEL_FILES)} 个文件，约 75MB")
    print()

    total_size = 0
    for filename in MODEL_FILES:
        local_path = os.path.join(output_dir, filename)
        if os.path.exists(local_path):
            size_kb = os.path.getsize(local_path) / 1024
            print(f"  ✓ {filename} 已存在 ({size_kb:.0f} KB)")
            total_size += os.path.getsize(local_path)
            continue

        print(f"  ⬇ 正在下载 {filename}...", end=" ", flush=True)
        try:
            cached_path = hf_hub_download(
                repo_id=REPO_ID,
                filename=filename,
                revision=REVISION,
                local_dir=output_dir,
                local_dir_use_symlinks=False,
            )
            size_kb = os.path.getsize(cached_path) / 1024
            total_size += os.path.getsize(cached_path)
            print(f"完成 ({size_kb:.0f} KB)")
        except Exception as e:
            print(f"❌ 失败: {e}")
            # 尝试 onnx 分支
            if REVISION == "main":
                alt_revision = "onnx"
                print(f"   尝试从 {alt_revision} 分支下载...", end=" ", flush=True)
                try:
                    cached_path = hf_hub_download(
                        repo_id=REPO_ID,
                        filename=filename,
                        revision=alt_revision,
                        local_dir=output_dir,
                        local_dir_use_symlinks=False,
                    )
                    size_kb = os.path.getsize(cached_path) / 1024
                    total_size += os.path.getsize(cached_path)
                    print(f"完成 ({size_kb:.0f} KB)")
                except Exception as e2:
                    print(f"❌ {alt_revision} 分支也失败: {e2}")

    print()
    total_mb = total_size / (1024 * 1024)
    print(f"✅ 下载完成！共 {total_mb:.1f} MB")
    print(f"   本地路径: {output_dir}")
    print()

    # 显示上传命令
    print("=" * 60)
    print("上传到服务器命令（进入 output_dir 父目录执行）：")
    print()
    print(f"  rsync -avz --progress {os.path.dirname(output_dir)}/ \\")
    print(f"    ubuntu@43.159.51.5:/var/www/breezeradio/models/{REPO_ID.split('/')[0]}/")
    print()
    print("或使用 SFTP：")
    print(f"  scp -r {os.path.dirname(output_dir)}/* \\")
    print(f"    ubuntu@43.159.51.5:/var/www/breezeradio/models/{REPO_ID}/")
    print("=" * 60)

    return output_dir


def main():
    parser = argparse.ArgumentParser(
        description="下载 Whisper Tiny 量化模型文件并准备上传到自家服务器"
    )
    parser.add_argument(
        "--dest",
        default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models"),
        help="本地保存目录（默认: 项目根目录下的 models/）",
    )
    args = parser.parse_args()

    output_dir = download_model(args.dest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
