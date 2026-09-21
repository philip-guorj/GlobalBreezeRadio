#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把图标降采样成字符画（按色相归类）+ 对比蓝/青两套的差异区域，替代肉眼看图。"""
import os
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(r"d:/Working/Claw/radio-pwa")
BLUE = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
CYAN = ROOT / "_tmp_icons/icons_full/青色"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def classify(r, g, b, a):
    if a < 40:
        return "."
    mx, mn = max(r, g, b), min(r, g, b)
    if mx - mn < 28:
        if mx > 232:
            return "W"      # 白
        if mx > 150:
            return "w"      # 浅灰
        if mx > 70:
            return "g"      # 中灰
        return "K"          # 近黑
    if r > g > b and r > 150 and (r - b) > 60:
        return "R" if g < 110 else "O"   # 红 / 橙
    if b > r and b > g:
        return "B" if (b - r) > 60 else "b"   # 深蓝 / 淡蓝
    if g > r and b > r:
        return "C"          # 青
    if r > 150 and g > 150 and b < 130:
        return "Y"
    return "?"


IMGS = [
    (BLUE / "web/icon_512x512.png", "新·品牌蓝加亮 web 512"),
    (CYAN / "web/icon_512x512.png", "新·青色 web 512"),
    (ROOT / "www/icon-512.png", "当前 www/icon-512.png"),
    (ROOT / "www/app-icon.png", "当前 www/app-icon.png（站内 logo，192）"),
]

for path, label in IMGS:
    im = Image.open(path).convert("RGBA")
    im = im.resize((32, 32), Image.LANCZOS)
    px = im.load()
    print(f"\n================ {label}  ({path.name}) ================")
    for y in range(32):
        print("  " + "".join(classify(*px[x, y]) for x in range(32)))

print("\n================ 蓝 vs 青 差异分析（512） ================")
b = Image.open(BLUE / "web/icon_512x512.png").convert("RGB")
c = Image.open(CYAN / "web/icon_512x512.png").convert("RGB")
bp, cp = b.load(), c.load()
w, h = b.size
diff = 0
minx, miny, maxx, maxy = w, h, -1, -1
samples = []
for y in range(h):
    for x in range(w):
        if bp[x, y] != cp[x, y]:
            diff += 1
            minx, miny = min(minx, x), min(miny, y)
            maxx, maxy = max(maxx, x), max(maxy, y)
            if len(samples) < 5 and x % 40 == 0:
                samples.append((x, y, bp[x, y], cp[x, y]))
print(f"  差异像素 {diff}/{w*h} = {diff/(w*h)*100:.2f}%")
if diff:
    print(f"  差异区域 bbox: ({minx},{miny})-({maxx},{maxy})  即 {maxx-minx+1}x{maxy-miny+1} 的区域")
    for s in samples:
        print(f"    样本 ({s[0]},{s[1]}): 蓝={s[2]}  青={s[3]}")

print("\n================ PNG 文本元数据 ================")
for path, label in IMGS[:2] + [(BLUE / "google_play_512x512.png", "新·google_play_512")]:
    im = Image.open(path)
    print(f"  [{label}] {im.info if im.info else '（无）'}")
