#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 git HEAD 取出改造前的图标资源，测量其内容半径，判断原项目的安全区约定。

Android 自适应图标：画布 108dp（432px），掩码可视圆 r=36dp，安全区圆 r=33dp。
"""
import io
import math
import subprocess
import sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")

CASES = [
    ("android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png",
     "改造前 自适应前景 (432px=108dp)", 108),
    ("android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png",
     "改造前 传统图标 (192px=48dp 对应)", None),
    ("android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png",
     "改造前 圆形图标 (192px)", None),
]


def git_show(rel):
    r = subprocess.run(["git", "--no-pager", "show", f"HEAD:{rel}"],
                       cwd=str(ROOT), capture_output=True)
    if r.returncode != 0:
        return None
    return r.stdout


def max_radius(im, thresh=64):
    w, h = im.size
    cx = cy = (w - 1) / 2
    px = im.load()
    mx = 0.0
    pt = None
    for y in range(h):
        for x in range(w):
            if px[x, y][3] >= thresh:
                r = math.hypot(x - cx, y - cy)
                if r > mx:
                    mx, pt = r, (x, y)
    return mx, pt


for rel, label, dp_canvas in CASES:
    data = git_show(rel)
    name = Path(rel).name
    if not data:
        print(f"\n[{label}] {name}: git 中不存在，跳过")
        continue
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    w, h = im.size
    mx, pt = max_radius(im)
    al = im.getchannel("A")
    transparent = sum(1 for v in al.getdata() if v < 40) / (w * h) * 100
    print(f"\n[{label}] {name}  {w}x{h}  全透像素 {transparent:.1f}%")
    print(f"  内容最大半径 {mx:.1f}px  最远点 {pt}")
    if dp_canvas:
        per_dp = w / dp_canvas
        print(f"  换算 = {mx/per_dp:.1f}dp（掩码可视圆 r=36dp，安全区圆 r=33dp）"
              f" → {'✅ 在 36dp 掩码圆内' if mx/per_dp <= 36 else '❌ 超出 36dp，圆形掩码会切'}"
              f"，{'合规(≤33dp)' if mx/per_dp <= 33 else '超出 33dp 安全区'}")
    print(f"  相对画布半径占比 {mx/(w/2)*100:.1f}%（内切圆=100%）")

# 改造前 www/icon-512.png（已有备份）
old = ROOT / "_tmp_icon_preview/old/www/icon-512.png"
if old.exists():
    im = Image.open(old).convert("RGBA")
    w, _ = im.size
    mx, pt = max_radius(im)
    al = im.getchannel("A")
    transparent = sum(1 for v in al.getdata() if v < 40) / (w * w) * 100
    print(f"\n[改造前 www/icon-512.png] {w}x{w}  全透像素 {transparent:.1f}%")
    print(f"  内容最大半径 {mx:.1f}px  最远点 {pt}  "
          f"→ 相对内切圆半径 {mx/(w/2)*100:.1f}%")
