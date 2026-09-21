#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全站色值按色相分类，找出所有"蓝色系"字面量（避免遗漏品牌蓝的其它写法）。"""
import colorsys
import re
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
WWW = ROOT / "www"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HEX = re.compile(r"#([0-9a-fA-F]{6})\b")
RGBA = re.compile(r"rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})")

buckets = {}

for p in sorted(WWW.rglob("*")):
    if p.suffix.lower() not in (".js", ".css", ".html", ".json"):
        continue
    txt = p.read_bytes().decode("utf-8", errors="replace")
    for i, line in enumerate(txt.splitlines(), 1):
        for m in HEX.finditer(line):
            r, g, b = (int(m.group(1)[k:k + 2], 16) for k in (0, 2, 4))
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            hue = h * 360
            key = None
            if 180 <= hue <= 265 and s > 0.15:
                key = "蓝色系"
            elif 20 <= hue <= 180 and s > 0.15 and hue < 180:
                key = "青绿系"
            if key:
                buckets.setdefault(key, {}).setdefault(m.group(0).lower(), []).append(
                    f"{p.relative_to(WWW)}:{i}")
        for m in RGBA.finditer(line):
            r, g, b = (int(m.group(k)) for k in (1, 2, 3))
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            hue = h * 360
            if 180 <= hue <= 265 and s > 0.15:
                buckets.setdefault("蓝色系(rgba)", {}).setdefault(
                    f"rgb({r},{g},{b})", []).append(f"{p.relative_to(WWW)}:{i}")

for key in sorted(buckets):
    print(f"\n=== {key} ===")
    items = sorted(buckets[key].items(), key=lambda x: -len(x[1]))
    for color, locs in items:
        files = {}
        for loc in locs:
            files[loc.split(':')[0]] = files.get(loc.split(':')[0], 0) + 1
        print(f"  {color:<22} {len(locs):>3} 处  {files}")
