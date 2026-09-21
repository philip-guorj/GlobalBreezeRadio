#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""验证：zip 内传统 mipmap 图标 与 自适应(背景+前景)合成 是否同一设计。"""
import os
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

ROOT = Path(r"d:/Working/Claw/radio-pwa")
BLUE = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# 自适应合成（432 = 4x108dp）
bg = Image.open(BLUE / "android/adaptive/ic_launcher_background_xxxhdpi.png").convert("RGBA")
fg = Image.open(BLUE / "android/adaptive/ic_launcher_foreground_xxxhdpi.png").convert("RGBA")
comp = Image.alpha_composite(bg, fg)          # 108dp 全画布
legacy = Image.open(BLUE / "android/mipmap-xxxhdpi/ic_launcher.png").convert("RGBA")  # 192 = 4x48dp

print(f"自适应合成 {comp.size}  传统 mipmap {legacy.size}")

# 传统图标 = 自适应图标的「中心 66/108 安全区」? 先整体缩放比对
a = comp.resize(legacy.size, Image.LANCZOS)
d1 = ImageStat.Stat(ImageChops.difference(a.convert("RGB"), legacy.convert("RGB"))).mean
print(f"  整体等比缩放后平均像素差 = {sum(d1)/3:.1f}  (0=完全一致/可忽略，>25=设计不同)")

# 安全区裁剪比对（自适应可见区域为中心 72/108）
w, h = comp.size
crop = comp.crop((int(w * 18 / 108), int(h * 18 / 108), int(w * 90 / 108), int(h * 90 / 108)))
b = crop.resize(legacy.size, Image.LANCZOS)
d2 = ImageStat.Stat(ImageChops.difference(b.convert("RGB"), legacy.convert("RGB"))).mean
print(f"  取中心 72/108 安全区缩放后平均像素差 = {sum(d2)/3:.1f}")


def grid(im, label):
    im = im.resize((16, 16), Image.LANCZOS)
    px = im.load()
    print(f"  --- {label} ---")
    for y in range(16):
        print("    " + "".join(f"#{px[x,y][0]:02x}{px[x,y][1]:02x}{px[x,y][2]:02x}"[-6:] if (x + y) %
              2 == 0 else "......" for x in range(16)))


grid(legacy, "传统 mipmap 192（棋盘格隔点采样）")
grid(comp, "自适应合成 432（棋盘格隔点采样）")

print("\n=== 前景图内容边界（判断安全区留白）===")
al = fg.getchannel("A")
bbox = al.getbbox()
print(f"  前景不透明内容 bbox = {bbox}  画布 {fg.size}")
if bbox:
    print(f"  内容尺寸 {bbox[2]-bbox[0]}x{bbox[3]-bbox[1]} = 画布占比 "
          f"{(bbox[2]-bbox[0])/fg.size[0]*100:.1f}% x {(bbox[3]-bbox[1])/fg.size[1]*100:.1f}%")
print(f"  背景图尺寸 {bg.size}，角像素 {bg.convert('RGB').getpixel((0,0))} / 中心 {bg.convert('RGB').getpixel((bg.size[0]//2, bg.size[1]//2))}")
