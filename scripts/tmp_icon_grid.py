#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""8x8 平均色网格 + 色域占比，精确判定图标主色与构图（替代肉眼看图）。"""
import colorsys
import os
import sys
from pathlib import Path

from PIL import Image, ImageStat

ROOT = Path(r"d:/Working/Claw/radio-pwa")
BLUE = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
CYAN = ROOT / "_tmp_icons/icons_full/青色"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

TARGETS = [
    (BLUE / "web/icon_512x512.png", "新·品牌蓝加亮 512"),
    (CYAN / "web/icon_512x512.png", "新·青色 512"),
    (BLUE / "android/adaptive/ic_launcher_foreground_xxxhdpi.png", "新·蓝 adaptive 前景 432"),
    (BLUE / "android/adaptive/ic_launcher_background_xxxhdpi.png", "新·蓝 adaptive 背景 432"),
    (ROOT / "www/icon-512.png", "当前 512（旧）"),
]


def hue_bucket(r, g, b):
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    deg = h * 360
    if s < 0.12:
        return "白/灰" if v > 0.5 else "黑/深灰"
    if deg < 20 or deg >= 335:
        return "红"
    if deg < 45:
        return "橙"
    if deg < 70:
        return "黄"
    if deg < 160:
        return "绿"
    if deg < 200:
        return "青"
    if deg < 260:
        return "蓝"
    if deg < 300:
        return "紫"
    return "品红"


for path, label in TARGETS:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    print(f"\n================ {label}  {w}x{h} ================")
    print("  8x8 平均色网格（#RRGGBB，透明区域标 ----）：")
    cw, ch = w // 8, h // 8
    for gy in range(8):
        row = []
        for gx in range(8):
            box = im.crop((gx * cw, gy * ch, (gx + 1) * cw, (gy + 1) * ch))
            st = ImageStat.Stat(box)
            a = st.mean[3]
            if a < 40:
                row.append("  ----  ")
            else:
                r, g, b = (int(v) for v in st.mean[:3])
                row.append(f" #{r:02x}{g:02x}{b:02x}")
        print("   " + "".join(row))

    # 色域占比（仅统计不透明像素）
    small = im.resize((64, 64), Image.LANCZOS)
    px = small.load()
    from collections import Counter
    cnt = Counter()
    tot = 0
    for y in range(64):
        for x in range(64):
            r, g, b, a = px[x, y]
            if a < 40:
                continue
            tot += 1
            cnt[hue_bucket(r, g, b)] += 1
    print(f"  色域占比（不透明 {tot} 像素）:")
    for k, v in cnt.most_common():
        print(f"     {k:<8} {v/tot*100:5.1f}%")
