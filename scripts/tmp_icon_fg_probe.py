#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""测量包内 adaptive 前景内容的真实半径分布，确定圆形图标的正确映射方式。

Android 自适应图标几何（官方）：
  画布 108dp；掩码可视区 = 中心 72dp 方形（圆掩码即其内切圆，r=36dp）；
  内容安全区 = 中心 66dp 圆（r=33dp）。
本脚本回答：把「整幅 108dp」还是「中心 72dp」映射到图标方画布，内容会不会被切。
"""
import math
import sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

PACK = Path(r"d:/Working/Claw/radio-pwa/_tmp_icons/icons_full/品牌蓝加亮")
FG = PACK / "android/adaptive/ic_launcher_foreground_xxxhdpi.png"
BG = PACK / "android/adaptive/ic_launcher_background_xxxhdpi.png"

fg = Image.open(FG).convert("RGBA")
w, h = fg.size
print(f"前景 {FG.name} {w}x{h}  1dp = {w/108:.2f}px")
px = fg.load()
cx = cy = (w - 1) / 2

radii = {}
for thresh in (64, 200):
    mx = 0.0
    pts = []
    for y in range(h):
        for x in range(w):
            if px[x, y][3] >= thresh:
                r = math.hypot(x - cx, y - cy)
                if r > mx:
                    mx = r
                    pts = [(x, y)]
                elif r == mx:
                    pts.append((x, y))
    radii[thresh] = (mx, pts[:3])
    print(f"  alpha≥{thresh:<4} 最大半径 = {mx:6.1f}px = {mx/(w/108):5.1f}dp   "
          f"最远点 {pts[:3]}")

r64 = radii[64][0]
print("\n判定（画布 = 图标方形，圆半径 = 画布/2）：")
print(f"  映射整幅 108dp → 画布：圆半径 {w/2:.1f}px，内容最大半径 {r64:.1f}px "
      f"→ 状态 {'✅ 完整' if r64 <= w/2 else '❌ 被切'}  "
      f"（内容占圆直径 {r64*2/w*100:.1f}%）")
r72 = 72 / 108 * w / 2
print(f"  映射中心 72dp → 画布：圆半径 {r72:.1f}px，内容最大半径 {r64:.1f}px "
      f"→ 状态 {'✅ 完整' if r64 <= r72 else '❌ 被切'}")
print(f"  （Android 真机 72dp 掩码圆半径 {r64:.1f}px 对比 {r72:.1f}px："
      f"{'不裁切' if r64 <= r72 else '会裁切内容边角'}）")

# 半径直方图（理解内容外扩程度）
hist = [0] * 12
for y in range(h):
    for x in range(w):
        a = px[x, y][3]
        if a < 64:
            continue
        r = math.hypot(x - cx, y - cy) / (w / 2)     # 归一到画布半径=1
        hist[min(11, int(r * 12))] += 1
tot = sum(hist)
print("\n  内容半径分布（归一化到画布半径）：")
for i, v in enumerate(hist):
    if v:
        print(f"    {i/12:.2f}-{(i+1)/12:.2f} : {v/tot*100:5.1f}%  "
              f"{'█' * round(v/tot*40)}")

# 背景渐变的四角/中心取样，便于生成同源渐变
bg = Image.open(BG).convert("RGB")
bpx = bg.load()
bw, bh = bg.size
print("\n背景渐变取样（432）：")
for label, p in (("左上", (4, 4)), ("右上", (bw - 5, 4)), ("左下", (4, bh - 5)),
                 ("右下", (bw - 5, bh - 5)), ("中心", (bw // 2, bh // 2))):
    print(f"  {label} {p} = #{bpx[p][0]:02x}{bpx[p][1]:02x}{bpx[p][2]:02x}")
