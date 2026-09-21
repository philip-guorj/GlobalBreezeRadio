#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""专项诊断：adaptive 前景/背景层是否可直接用于圆形合成 + 当前圆形成品切掉了什么。"""
import sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
N = 44

TARGETS = [
    (PACK / "android/adaptive/ic_launcher_foreground_xxxhdpi.png", "adaptive 前景 432"),
    (PACK / "android/adaptive/ic_launcher_background_xxxhdpi.png", "adaptive 背景 432"),
    (ROOT / "www/icon-512.png", "当前成品 www/icon-512（已切圆）"),
]


def classify(r, g, b, a):
    if a < 40:
        return "."
    if a < 160:
        return "+"          # 半透明（羽化边）
    mx, mn = max(r, g, b), min(r, g, b)
    if mx - mn < 30:
        if mx > 232:
            return "W"
        if mx > 150:
            return "w"
        if mx > 70:
            return "g"
        return "K"
    if r > g > b and r > 150 and (r - b) > 60:
        return "R" if g < 110 else "O"
    if b > r and b > g:
        return "B" if (b - r) > 60 else "b"
    if g > r and b > r:
        return "C"
    return "?"


for path, label in TARGETS:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    print("\n" + "=" * 76)
    print(f"{label}   {path.name}   {w}x{h}   mode={Image.open(path).mode}")
    al = im.getchannel("A")
    bb = al.point(lambda v: 255 if v >= 40 else 0).getbbox()
    if bb:
        print(f"  ≥40 alpha bbox={bb}  宽 {bb[2]-bb[0]} 高 {bb[3]-bb[1]}  "
              f"占画布 {100*(bb[2]-bb[0])/w:.0f}%×{100*(bb[3]-bb[1])/h:.0f}%")
    bb2 = al.point(lambda v: 255 if v >= 200 else 0).getbbox()
    if bb2:
        print(f"  ≥200(实心) bbox={bb2}  宽 {bb2[2]-bb2[0]} 高 {bb2[3]-bb2[1]}  "
              f"占画布 {100*(bb2[2]-bb2[0])/w:.0f}%×{100*(bb2[3]-bb2[1])/h:.0f}%")
    else:
        print("  无实心像素")
    data = list(al.getdata())
    hist = {"0-39 全透": 0, "40-159 半透": 0, "160-254": 0, "255 实心": 0}
    for v in data:
        if v < 40:
            hist["0-39 全透"] += 1
        elif v < 160:
            hist["40-159 半透"] += 1
        elif v < 255:
            hist["160-254"] += 1
        else:
            hist["255 实心"] += 1
    tot = len(data)
    print("  alpha 分布：" + "  ".join(f"{k}={v/tot*100:.1f}%" for k, v in hist.items()))
    # 内容在圆内/圆外的分布（以 alpha 为权重）
    px = im.load()
    cx, cy, rad = (w - 1) / 2, (h - 1) / 2, w / 2
    wsum = out = 0
    for y in range(h):
        for x in range(w):
            a = px[x, y][3]
            if a < 40:
                continue
            wsum += a
            dx, dy = x - cx, y - cy
            if dx * dx + dy * dy > rad * rad:
                out += a
    print(f"  圆形裁切会丢失的内容占比 = {100*out/wsum:.2f}%（按 alpha 加权）")
    small = im.resize((N, N), Image.LANCZOS)
    sp = small.load()
    for y in range(N):
        print("   " + "".join(classify(*sp[x, y]) for x in range(N)))
