#!/usr/bin/env python3
"""手动同步 www/ → android/app/src/main/assets/public/（替代 npx cap sync android）"""
import os
import shutil
import sys

ROOT = r"d:\Working\Claw\radio-pwa"
SRC = os.path.join(ROOT, "www")
DST = os.path.join(ROOT, "android", "app", "src", "main", "assets", "public")

if not os.path.isdir(SRC):
    print("❌ www 目录不存在"); sys.exit(1)

# 删除目标目录旧内容
if os.path.isdir(DST):
    shutil.rmtree(DST)
os.makedirs(DST, exist_ok=True)

# 复制 www 全部内容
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

print(f"✅ 已同步 {copied} 个文件，共 {total_bytes} 字节")

# 校验一致性
mismatch = 0
checked = 0
for root, dirs, files in os.walk(SRC):
    rel = os.path.relpath(root, SRC)
    target_dir = DST if rel == "." else os.path.join(DST, rel)
    for f in files:
        src_file = os.path.join(root, f)
        dst_file = os.path.join(target_dir, f)
        checked += 1
        if not os.path.exists(dst_file) or os.path.getsize(src_file) != os.path.getsize(dst_file):
            mismatch += 1
            print(f"❌ 不一致: {f}")

print(f"校验: {checked} 个文件，不一致 {mismatch} 个")
if mismatch:
    sys.exit(1)
print("✅ 同步完成且完全一致")
