#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图标替换公共库：路径、品牌配色、遮罩与渐变工具。"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
WWW = ROOT / "www"
RES = ROOT / "android/app/src/main/res"
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
PREV = ROOT / "_tmp_icon_preview"

# 品牌配色（取自图标渐变实测：#d6423b 左上 → #d14029 右下）
BRAND = {
    "primary": "#d5432f",           # 原 #4b7fb3
    "primary_dark": "#a02e1f",      # 原 #2d4c6b
    "primary_light": "#e8897a",     # 原 #90b0d0
    "primary_lightest": "#f5cbc3",  # 原 #b1c7de
    "accent": "#f0764f",            # 原 #60a5fa（仅品牌渐变/进度条浅色端）
}
C_TOPLEFT = (0xD6, 0x42, 0x3B)
C_BOTRIGHT = (0xD1, 0x40, 0x29)

DPIS = [("mdpi", 1.0, 48), ("hdpi", 1.5, 72), ("xhdpi", 2.0, 96),
        ("xxhdpi", 3.0, 144), ("xxxhdpi", 4.0, 192)]
ADAPTS = [("mdpi", 108), ("hdpi", 162), ("xhdpi", 216), ("xxhdpi", 324), ("xxxhdpi", 432)]
# (目标文件, 来源: pack=包内同尺寸 / master=1024 母版缩放)
WWW_ICONS = [("icon-48.png", "pack", 48), ("icon-72.png", "master", 72),
             ("icon-96.png", "pack", 96), ("icon-144.png", "master", 144),
             ("icon-192.png", "master", 192), ("icon-512.png", "pack", 512)]
MASTER = PACK / "ios/icon_1024x1024.png"

SHAPE = "circle"        # 项目现行为圆形；"square" = 包内原样方角
SPLASH_VARIANT = "B"    # B=品牌渐变底+白图形；A=白底+圆形图标


def mask_circle(size, ss=4):
    """内切圆遮罩（4x 超采样抗锯齿，复刻现有图标几何 r=w/2）。"""
    m = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(m).ellipse((0, 0, size * ss - 1, size * ss - 1), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def make_icon(src, size, shape=SHAPE):
    im = Image.open(src).convert("RGBA").resize((size, size), Image.LANCZOS)
    if shape == "circle":
        im.putalpha(mask_circle(size))
    return im


def gradient_image(w, h):
    small = Image.new("RGB", (64, 64))
    px = small.load()
    for y in range(64):
        for x in range(64):
            t = ((x + 0.5) / 64 + (y + 0.5) / 64) / 2
            px[x, y] = tuple(round(C_TOPLEFT[k] + (C_BOTRIGHT[k] - C_TOPLEFT[k]) * t)
                             for k in range(3))
    return small.resize((w, h), Image.BILINEAR)


# —— 自适应图标分层（背景层 = 满幅渐变；前景层 = 内容层）——
# 1024 母版实测 = (bg+fg) 的中心 72dp 视口裁切（差异 0.72%），故母版即「视口方形」。
# 直接用母版切内切圆会切掉内容：内容半径 40dp > 视口圆半径 36dp（蓝色点缀被切 12.5%）。
# 正确做法：内容层缩到官方安全区 33dp（66dp 直径圆），背景层满幅渐变，再取 72dp 视口切圆。
FG_SRC = PACK / "android/adaptive/ic_launcher_foreground_xxxhdpi.png"
BG_SRC = PACK / "android/adaptive/ic_launcher_background_xxxhdpi.png"
FG_CANVAS = 432                 # 前景/背景层画布像素
FG_CANVAS_DP = 108              # 自适应图标画布 = 108dp
FG_CONTENT_R = 159.9            # 前景内容最大半径（实测，px）= 40dp
SAFE_R_DP = 33.0                # Android 安全区半径 = 66dp 直径圆（任何掩码都不裁切）
VIEW_R_DP = 36.0                # 可视圆半径（72dp 视口内切圆）
_LAYER_CACHE = {}


def _layer(path, size, mode="RGBA"):
    key = (path, size, mode)
    if key not in _LAYER_CACHE:
        _LAYER_CACHE[key] = Image.open(path).convert(mode).resize((size, size), Image.LANCZOS)
    return _LAYER_CACHE[key]


def fg_content_radius_dp():
    """内容层不透明内容的最大半径（dp）。"""
    return FG_CONTENT_R / FG_CANVAS * FG_CANVAS_DP


def adaptive_fg_sized(size, r_dp=SAFE_R_DP):
    """内容层缩到半径 r_dp 后居中放进 size×size 透明画布（供自适应前景层用）。"""
    k = max(1, round(size * r_dp / fg_content_radius_dp()))
    fg = _layer(FG_SRC, k)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(fg, ((size - k) // 2, (size - k) // 2), fg)
    return canvas


def report_alpha(path, label):
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    al = im.getchannel("A")
    ins = next((x for x in range(w) if al.getpixel((x, 0)) > 8), None)
    print(f"  {label:<28} {w}x{h} 顶行内缩={ins} 四角alpha="
          f"{[al.getpixel((0,0)), al.getpixel((w-1,0)), al.getpixel((0,h-1)), al.getpixel((w-1,h-1))]}")
