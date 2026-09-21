#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""探查 F:/huanyu_icons_all.zip 结构：识别两套图标目录、格式、尺寸、数量。"""
import io
import os
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ZIP = Path(r"F:/huanyu_icons_all.zip")
print(f"zip 存在: {ZIP.exists()}  size={ZIP.stat().st_size if ZIP.exists() else 0} B")

if not ZIP.exists():
    raise SystemExit(1)

with zipfile.ZipFile(ZIP) as z:
    infos = z.infolist()
    files = [i for i in infos if not i.is_dir()]

    print(f"\n条目总数(含目录) = {len(infos)}, 文件数 = {len(files)}")

    # 顶层分组统计
    top = defaultdict(lambda: [0, 0])
    for i in files:
        parts = i.filename.replace("\\", "/").split("/")
        key = "/".join(parts[:2]) if len(parts) > 2 else "/".join(parts[:1])
        top[key][0] += 1
        top[key][1] += i.file_size
    print("\n=== 按前两级目录分组 ===")
    for k in sorted(top):
        c, s = top[k]
        print(f"  {k:<50} 文件={c:<5} 原始大小={s/1024/1024:.2f} MB")

    # 扩展名统计
    ext = defaultdict(int)
    for i in files:
        ext[os.path.splitext(i.filename)[1].lower()] += 1
    print("\n=== 扩展名统计 ===")
    for e, c in sorted(ext.items(), key=lambda x: -x[1]):
        print(f"  {e or '(无)':<10} {c}")

    # 完整文件清单（带大小）
    print("\n=== 完整清单 ===")
    for i in sorted(files, key=lambda x: x.filename):
        print(f"  {i.file_size:>9} B  {i.filename}")

    # PNG/JPEG 尺寸探测（只对图片，读头部）
    print("\n=== 图片尺寸抽样 ===")
    shown = 0
    for i in sorted(files, key=lambda x: x.filename):
        name = i.filename.lower()
        if not name.endswith((".png", ".jpg", ".jpeg", ".webp", ".ico")):
            continue
        data = z.read(i.filename)
        dim = "?"
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            import struct
            w, h = struct.unpack(">II", data[16:24])
            dim = f"{w}x{h}"
        elif data[:2] == b"\xff\xd8":
            from PIL import Image
            try:
                dim = "x".join(str(v) for v in Image.open(io.BytesIO(data)).size)
            except Exception as e:
                dim = f"jpeg?{e}"
        print(f"  {dim:<12} {i.file_size:>8} B  {i.filename}")
        shown += 1
        if shown > 80:
            print("  ... (截断)")
            break
