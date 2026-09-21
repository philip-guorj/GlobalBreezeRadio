#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""客观比较新旧 512 图标的锐度（平均 |Laplacian|，数值越大越锐）。"""
import subprocess
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageFilter

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")


def sharp(im, label):
    g = im.convert("RGBA")
    kern = ImageFilter.Kernel((3, 3), [0, -1, 0, -1, 4, -1, 0, -1, 0], scale=1, offset=0)
    rgb = g.convert("RGB").filter(kern)
    # 只看 alpha 实心区域，避免透明边干扰
    a = g.getchannel("A")
    sp, ap = rgb.convert("L").load(), a.load()
    n = 0
    tot = 0.0
    for y in range(g.size[1]):
        for x in range(g.size[0]):
            if ap[x, y] >= 200:
                tot += sp[x, y]
                n += 1
    print(f"  {label:<28} 实心像素 {n:>7}  平均|Laplacian| {tot / max(1, n):6.2f}")


old_bytes = subprocess.run(
    ["git", "--no-pager", "show", "HEAD:www/icon-512.png"],
    cwd=ROOT, capture_output=True, check=True).stdout
old = Image.open(BytesIO(old_bytes))
new = Image.open(ROOT / "www/icon-512.png")
print(f"旧 512 = {old.size} {len(old_bytes)}B  /  新 512 = {new.size} {(ROOT / 'www/icon-512.png').stat().st_size}B")
sharp(old, "旧 icon-512（母版 1024 缩）")
sharp(new, "新 icon-512（432 层放大）")

pack512 = Image.open(ROOT / "_tmp_icons/icons_full/品牌蓝加亮/web/icon_512x512.png")
sharp(pack512, "素材包 web/icon_512x512")
