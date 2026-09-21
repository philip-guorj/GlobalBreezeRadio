#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主题色 / 闪屏 / 母版一致性 事实收集。"""
import re
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

ROOT = Path(r"d:/Working/Claw/radio-pwa")
WWW = ROOT / "www"
RES = ROOT / "android/app/src/main/res"
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

print("=== 1) metaThemeColor 在前端的用法 ===")
for p in sorted(WWW.rglob("*")):
    if p.suffix.lower() not in (".js", ".html", ".css"):
        continue
    txt = p.read_text(encoding="utf-8", errors="replace")
    for i, line in enumerate(txt.splitlines(), 1):
        if re.search(r"metaThemeColor|theme-color|themeColor|theme_color", line):
            print(f"  {p.relative_to(WWW)}:{i}: {line.strip()[:150]}")

print("\n=== 2) 品牌色在 www 中出现的次数（#0B2A63 / #4b7fb3 / #1E3A5F / #0b2a63）===")
for token in ("#0B2A63", "#0b2a63", "#4b7fb3", "#1E3A5F", "#1e3a5f"):
    total = {}
    for p in sorted(WWW.rglob("*")):
        if p.suffix.lower() not in (".js", ".html", ".css", ".json"):
            continue
        n = p.read_text(encoding="utf-8", errors="replace").count(token)
        if n:
            total[p.name] = n
    print(f"  {token}: 合计 {sum(total.values())} 次 → {total}")

print("\n=== 3) styles.css 中的 CSS 变量（品牌色定义）===")
css = (WWW / "styles.css").read_text(encoding="utf-8", errors="replace")
for m in re.finditer(r":root\s*\{[^}]*\}", css):
    for ln in m.group(0).splitlines():
        if ln.strip():
            print("  " + ln.strip())

print("\n=== 4) 现有闪屏分析（尺寸/背景色/中心内容占比）===")


def splash_info(p):
    im = Image.open(p).convert("RGB")
    w, h = im.size
    px = im.load()
    corner = px[3, 3]
    # 以角点色为背景，扫描与背景差异明显的内容 bbox
    from PIL import ImageChops as C
    bg = Image.new("RGB", im.size, corner)
    diff = C.difference(im, bg).convert("L")
    mask = diff.point(lambda v: 255 if v > 18 else 0)
    bbox = mask.getbbox()
    ratio = ""
    if bbox:
        ratio = (f"内容 {(bbox[2]-bbox[0])}x{bbox[3]-bbox[1]} "
                 f"占宽 {(bbox[2]-bbox[0])/w*100:.0f}% 占高 {(bbox[3]-bbox[1])/h*100:.0f}%")
    return f"  {p.relative_to(RES)!s:<34} {w}x{h} 角点{corner} {ratio}"


for p in sorted(RES.rglob("splash.png")):
    print(splash_info(p))

print("\n=== 5) iOS 1024 母版 与 包内 web 512 是否同一设计 ===")
m1024 = Image.open(PACK / "ios/icon_1024x1024.png").convert("RGB")
m512 = Image.open(PACK / "web/icon_512x512.png").convert("RGB")
a = m1024.resize((512, 512), Image.LANCZOS)
d = ImageStat.Stat(ImageChops.difference(a, m512)).mean
print(f"  1024 缩放至 512 vs 包内 512：平均像素差 {sum(d)/3:.1f}（<3 视为同一设计）")
print(f"  1024 尺寸 {m1024.size}，四角 {m1024.getpixel((0,0))} / 中心 {m1024.getpixel((512,512))}")
# 背景渐变四角取样
print(f"  1024 四角采样: TL{m1024.getpixel((8,8))} TR{m1024.getpixel((1015,8))} "
      f"BL{m1024.getpixel((8,1015))} BR{m1024.getpixel((1015,1015))}")

print("\n=== 6) Android 主题色定义（styles.xml / colors.xml）===")
for p in sorted((RES / "values").glob("*.xml")):
    txt = p.read_text(encoding="utf-8", errors="replace")
    hits = [ln.strip() for ln in txt.splitlines()
            if re.search(r"color|Color|#[0-9A-Fa-f]{6}", ln)]
    if hits:
        print(f"  --- {p.name} ---")
        for h in hits:
            print("    " + h)

print("\n=== 7) ic_launcher_background（color/drawable）被谁引用 ===")
for p in sorted(RES.rglob("*")):
    if p.is_file() and p.suffix in (".xml", ".java"):
        txt = p.read_text(encoding="utf-8", errors="replace")
        for i, line in enumerate(txt.splitlines(), 1):
            if "ic_launcher_background" in line:
                print(f"  {p.relative_to(RES)}:{i}: {line.strip()}")

print("\n=== 8) 现有 www 图标的构图（是否透明底）===")
for name in ("icon-512.png", "icon-192.png", "app-icon.png", "icon-48.png"):
    im = Image.open(WWW / name).convert("RGBA")
    al = im.getchannel("A")
    corners = [al.getpixel((0, 0)), al.getpixel((im.size[0] - 1, 0)),
               al.getpixel((0, im.size[1] - 1)), al.getpixel((im.size[0] - 1, im.size[1] - 1))]
    bbox = al.getbbox()
    print(f"  {name:<14} {im.size} 四角alpha={corners} 不透明bbox={bbox}")

print("\n=== 9) favicon.ico 内含尺寸 ===")
import struct
d = (WWW / "favicon.ico").read_bytes()
n = struct.unpack("<H", d[4:6])[0]
sizes = []
for k in range(n):
    off = 6 + k * 16
    w, h = d[off], d[off + 1]
    sizes.append(f"{w or 256}x{h or 256}")
print(f"  共 {n} 张: {sizes}")
