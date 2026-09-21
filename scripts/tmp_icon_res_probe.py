#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补充事实：PNG 块结构、zip 内 mipmap 是否圆角、闪屏资源、原生引用清单。"""
import os
import re
import struct
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(r"d:/Working/Claw/radio-pwa")
BLUE = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
Cyan = ROOT / "_tmp_icons/icons_full/青色"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def chunks(p):
    d = Path(p).read_bytes()
    if d[:8] != b"\x89PNG\r\n\x1a\n":
        return None, None, None
    bit_depth, color_type = d[24], d[25]
    i, out = 8, []
    while i < len(d):
        ln = struct.unpack(">I", d[i:i + 4])[0]
        t = d[i + 4:i + 8].decode("latin1")
        out.append(t)
        i += 12 + ln
        if t == "IEND":
            break
    return bit_depth, color_type, out


print("=== PNG 头部/块结构（排除色彩空间误判）===")
for p in [BLUE / "web/icon_512x512.png", Cyan / "web/icon_512x512.png",
          ROOT / "www/icon-512.png"]:
    bd, ct, cs = chunks(p)
    print(f"  bitDepth={bd} colorType={ct}({'RGBA' if ct==6 else 'RGB' if ct==2 else ct}) "
          f"chunks={cs}  <- {p.name}")

print("\n=== zip 内各尺寸 mipmap 四角是否透明（判断是否已圆角）===")
for dpi, size in [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]:
    p = BLUE / f"android/mipmap-{dpi}/ic_launcher.png"
    im = Image.open(p).convert("RGBA")
    w, h = im.size
    px = im.load()
    corners = [px[0, 0][3], px[w - 1, 0][3], px[0, h - 1][3], px[w - 1, h - 1][3]]
    print(f"  mipmap-{dpi}/ic_launcher.png {w}x{h}  四角alpha={corners}")

print("\n=== zip 内 adaptive 图尺寸 ===")
for p in sorted((BLUE / "android/adaptive").glob("*.png")):
    im = Image.open(p)
    print(f"  {im.size[0]}x{im.size[1]}  {p.name}")
print("  ios:", [f"{Image.open(p).size[0]}x{Image.open(p).size[1]}" for p in sorted((BLUE / "ios").glob('*.png'))])
print("  web:", [(p.name, Image.open(p).size) for p in sorted((BLUE / 'web').glob('*.png'))])

print("\n=== 项目 res 目录里 splash / ic_stat / 其它图标资源 ===")
res = ROOT / "android/app/src/main/res"
pat = re.compile(r"splash|ic_stat|ic_notification|ic_launcher|logo", re.I)
for p in sorted(res.rglob("*")):
    if p.is_file() and pat.search(p.name):
        try:
            im = Image.open(p)
            dim = f"{im.size[0]}x{im.size[1]}"
        except Exception:
            dim = "非图片"
        print(f"  {dim:<11} {p.stat().st_size:>8} B  {p.relative_to(res)}")

print("\n=== 现有 adaptive xml / background drawable 内容 ===")
for p in [res / "mipmap-anydpi-v26/ic_launcher.xml",
          res / "mipmap-anydpi-v26/ic_launcher_round.xml",
          res / "drawable/ic_launcher_background.xml",
          res / "drawable/ic_launcher_foreground.xml",
          res / "drawable-v24/ic_launcher_foreground.xml"]:
    if p.exists():
        print(f"\n--- {p.relative_to(res)} ---")
        print(p.read_text(encoding="utf-8", errors="replace").strip())

print("\n=== styles.xml 中 splash 相关 ===")
for p in (res / "values").glob("*.xml"):
    txt = p.read_text(encoding="utf-8", errors="replace")
    for m in re.finditer(r"<style[^>]*>.*?</style>", txt, re.S):
        if "splash" in m.group(0).lower() or "Splash" in m.group(0):
            print(f"--- {p.name} ---")
            print("  " + m.group(0).strip().replace("\n", "\n  "))

print("\n=== 原生 java 中所有图标引用 ===")
java = ROOT / "android/app/src/main/java"
for p in sorted(java.rglob("*.java")):
    txt = p.read_text(encoding="utf-8", errors="replace")
    for i, line in enumerate(txt.splitlines(), 1):
        if re.search(r"R\.(mipmap|drawable)\.|setSmallIcon|ic_stat", line):
            print(f"  {p.relative_to(java)}:{i}: {line.strip()}")

print("\n=== AndroidManifest 图标声明 ===")
mf = (ROOT / "android/app/src/main/AndroidManifest.xml").read_text(encoding="utf-8", errors="replace")
for line in mf.splitlines():
    if re.search(r"icon|splash|theme", line, re.I):
        print("  " + line.strip())
