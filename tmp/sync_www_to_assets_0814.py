#!/usr/bin/env python3
"""仅覆盖复制 www/ → android assets/public/（不删除目标目录，避免安全拦截）"""
import os
import shutil
import sys

if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = r"d:\Working\Claw\radio-pwa"
SRC = os.path.join(ROOT, "www")
DST = os.path.join(ROOT, "android", "app", "src", "main", "assets", "public")

if not os.path.isdir(SRC):
    print("❌ www 目录不存在")
    sys.exit(1)

copied = 0
total_bytes = 0
for root, dirs, files in os.walk(SRC):
    rel = os.path.relpath(root, SRC)
    target_dir = DST if rel == "." else os.path.join(DST, rel)
    os.makedirs(target_dir, exist_ok=True)
    for f in files:
        src_file = os.path.join(root, f)
        dst_file = os.path.join(target_dir, f)
        shutil.copy2(src_file, dst_file)
        copied += 1
        total_bytes += os.path.getsize(src_file)

print(f"✅ 覆盖复制完成: {copied} 个文件, {total_bytes} 字节")

# 校验关键文件一致性
checked = 0
bad = 0
for root, dirs, files in os.walk(SRC):
    rel = os.path.relpath(root, SRC)
    target_dir = DST if rel == "." else os.path.join(DST, rel)
    for f in files:
        src_file = os.path.join(root, f)
        dst_file = os.path.join(target_dir, f)
        checked += 1
        if not os.path.exists(dst_file) or os.path.getsize(src_file) != os.path.getsize(dst_file):
            bad += 1
            print(f"❌ 不一致: {f}")
print(f"校验: {checked} 个, 不一致 {bad} 个")
sys.exit(0 if bad == 0 else 1)
