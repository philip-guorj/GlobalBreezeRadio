#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""像素级分析：判断图标是否圆角/是否透明/主色，用于确定替换方案的映射关系。"""
import os
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

ROOT = Path(r"d:/Working/Claw/radio-pwa")
os.chdir(ROOT)
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BLUE = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
CYAN = ROOT / "_tmp_icons/icons_full/青色"


def analyze(p, label=None):
    im = Image.open(p).convert("RGBA")
    w, h = im.size
    px = im.load()
    corners = {
        "左上": px[0, 0],
        "右上": px[w - 1, 0],
        "左下": px[0, h - 1],
        "右下": px[w - 1, h - 1],
        "中心": px[w // 2, h // 2],
    }
    alpha = im.getchannel("A")
    amin, amax = alpha.getextrema()
    # 完全不透明像素占比
    hist = alpha.histogram()
    opaque = sum(hist[250:]) / (w * h)
    # 主色（去透明后统计）
    cnt = Counter(im.getdata())
    top = [(c, n) for c, n in cnt.most_common(4)]
    print(f"\n--- {label or p.name} ({p.relative_to(ROOT) if str(p).startswith(str(ROOT)) else p}) ---")
    print(f"  尺寸 {w}x{h}  alpha范围={amin}~{amax}  不透明像素占比={opaque*100:.1f}%")
    print("  角/中心像素:", {k: v for k, v in corners.items()})
    print("  主色 TOP4:", [(c, round(n / (w * h) * 100, 1)) for c, n in top])


print("========== 新「品牌蓝加亮」 ==========")
analyze(BLUE / "web/icon_512x512.png", "blue web 512")
analyze(BLUE / "web/icon_16x16.png", "blue web 16")
analyze(BLUE / "android/mipmap-xxxhdpi/ic_launcher.png", "blue android mipmap 192")
analyze(BLUE / "android/adaptive/ic_launcher_background_xxxhdpi.png", "blue adaptive 背景 432")
analyze(BLUE / "android/adaptive/ic_launcher_foreground_xxxhdpi.png", "blue adaptive 前景 432")
analyze(BLUE / "ios/icon_1024x1024.png", "blue ios 1024")

print("\n========== 新「青色」 ==========")
analyze(CYAN / "web/icon_512x512.png", "cyan web 512")
analyze(CYAN / "android/mipmap-xxxhdpi/ic_launcher.png", "cyan android mipmap 192")

print("\n========== 项目当前图标 ==========")
analyze(ROOT / "www/app-icon.png", "当前 www/app-icon.png")
analyze(ROOT / "www/icon-512.png", "当前 www/icon-512.png")
analyze(ROOT / "www/icon-192.png", "当前 www/icon-192.png")
analyze(ROOT / "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png", "当前 android mipmap 192")
analyze(ROOT / "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png", "当前 android foreground 192")
