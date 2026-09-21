#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图标构图诊断：字符画 + 内容包围盒 + 边缘安全区占比（替代肉眼看图）。

目的：判定「圆形遮罩切掉内容」的真实原因——
是设计本身满幅到边角（需整体内缩到内切圆），还是仅个别元素越界。
"""
import sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"

TARGETS = [
    (PACK / "ios/icon_1024x1024.png", "母版 ios 1024（方角原样）"),
    (PACK / "web/icon_512x512.png", "包内 web 512（方角原样）"),
    (PACK / "android/adaptive/ic_launcher_foreground_xxxhdpi.png", "包内 adaptive 前景 432"),
    (PACK / "android/adaptive/ic_launcher_background_xxxhdpi.png", "包内 adaptive 背景 432"),
    (ROOT / "www/icon-512.png", "当前成品 www/icon-512（已切圆）"),
    (ROOT / "_tmp_icon_preview/new/square/icon-512.png", "对照 方角 512"),
]

N = 40          # 字符画分辨率


def classify(r, g, b, a):
    if a < 40:
        return "."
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
    if r > 150 and g > 150 and b < 130:
        return "Y"
    return "?"


def opaque_clip(im):
    """返回 (至少半透明像素占比, 内切圆外的不透明像素占比)。"""
    im = im.convert("RGBA")
    w, h = im.size
    px = im.load()
    cx, cy, rad = (w - 1) / 2, (h - 1) / 2, w / 2
    inside_n = outside_n = outside_opaque = 0
    opaque = 0
    for y in range(h):
        for x in range(w):
            a = px[x, y][3]
            dx, dy = x - cx, y - cy
            inside = (dx * dx + dy * dy) <= rad * rad
            if a >= 40:
                opaque += 1
                if not inside:
                    outside_opaque += 1
            if inside:
                inside_n += 1
            else:
                outside_n += 1
    return inside_n, outside_n, opaque, outside_opaque


def content_bbox(im, thresh=40):
    im = im.convert("RGBA")
    al = im.getchannel("A")
    bb = al.point(lambda v: 255 if v >= thresh else 0).getbbox()
    return bb


for path, label in TARGETS:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    print("\n" + "=" * 78)
    print(f"{label}   {path.name}   {w}x{h}   mode={Image.open(path).mode}")
    bb = content_bbox(im)
    if bb:
        print(f"  不透明包围盒 bbox={bb}  → 宽 {bb[2]-bb[0]}  高 {bb[3]-bb[1]}  "
              f"左边距 {bb[0]} 右边距 {w-bb[2]} 上边距 {bb[1]} 下边距 {h-bb[3]}")
    else:
        print("  全透明")
    al = im.getchannel("A")
    corners = [al.getpixel(p) for p in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))]
    edges = [al.getpixel(p) for p in
             ((w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2))]
    print(f"  四角 alpha={corners}  四边中点 alpha={edges}  "
          f"完全透明像素占比={sum(1 for v in al.getdata() if v < 40)/(w*h)*100:.1f}%")
    small = im.resize((N, N), Image.LANCZOS)
    sp = small.load()
    for y in range(N):
        print("   " + "".join(classify(*sp[x, y]) for x in range(N)))
