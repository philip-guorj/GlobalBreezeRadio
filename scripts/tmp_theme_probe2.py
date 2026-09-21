#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第二批判定：现有图标圆角半径、res 传统图标透明度、favicon.ico 真格式、colors.xml。"""
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(r"d:/Working/Claw/radio-pwa")
WWW = ROOT / "www"
RES = ROOT / "android/app/src/main/res"
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def radius_info(path):
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    al = im.getchannel("A")
    px = al.load()
    # 顶行第一个不透明像素（水平内缩量）→ 推断圆角半径
    inset = None
    for x in range(w):
        if px[x, 0] > 8:
            inset = x
            break
    # 沿对角线找第一个不透明像素（圆角时 ≈ r*(1-1/sqrt2)）
    diag = None
    for i in range(min(w, h)):
        if px[i, i] > 8:
            diag = i
            break
    opaque_pixels = sum(1 for y in range(0, h, 2) for x in range(0, w, 2) if px[x, y] > 8)
    total = len(range(0, h, 2)) * len(range(0, w, 2))
    r = ""
    if inset is not None and inset > 0:
        r = f"顶行内缩={inset} ({(inset/w)*100:.1f}% 边长)"
    return (f"  {path.name:<26} {w}x{h} 顶行首个不透明={inset} 对角线={diag} "
            f"不透明占比={opaque_pixels/total*100:.1f}%  {r}")


print("=== 现有 www 图标的圆角/透明特征 ===")
for n in ("icon-512.png", "icon-192.png", "icon-72.png", "icon-48.png", "app-icon.png"):
    print(radius_info(WWW / n))

print("\n=== 现有 Android res 传统 mipmap 图标特征 ===")
for dpi in ("mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"):
    print(radius_info(RES / f"mipmap-{dpi}/ic_launcher.png"))

print("\n=== 新包内 web / android-mipmap 图标特征（对照）===")
print(radius_info(PACK / "web/icon_512x512.png"))
print(radius_info(PACK / "android/mipmap-xxxhdpi/ic_launcher.png"))

print("\n=== favicon.ico 真实格式 ===")
d = (WWW / "favicon.ico").read_bytes()
print(f"  前 16 字节: {d[:16].hex(' ')}")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
if d[:4] == bytes([0, 0, 1, 0]):
    _kind = "ICO"
elif d[:8] == _PNG_MAGIC:
    _kind = "PNG"
else:
    _kind = "未知"
print("  magic: " + _kind)
if d[:8] == _PNG_MAGIC:
    import struct
    print(f"  实为 PNG，尺寸 {struct.unpack('>II', d[16:24])}")
else:
    import struct
    n = struct.unpack("<H", d[4:6])[0]
    print(f"  声明条目数 {n}，文件长度 {len(d)}")
    for k in range(n):
        off = 6 + k * 16
        if off + 16 > len(d):
            print(f"    条目 {k}: 越界（目录不完整）")
            break
        w, h, cc, _, planes, bpp, size, offset = struct.unpack("<BBBBHHII", d[off:off + 16])
        magic = d[offset:offset + 8]
        kind = "PNG" if magic == b"\x89PNG\r\n\x1a\n" else "BMP/DIB"
        print(f"    {w or 256}x{h or 256} {bpp}bpp {size}B @{offset} 载荷={kind}")

print("\n=== android values 目录全部文件 ===")
for p in sorted((RES / "values").iterdir()):
    print(f"  {p.name}: {p.stat().st_size}B")

print("\n=== colors.xml 内容（若有）===")
c = RES / "values/colors.xml"
if c.exists():
    print(c.read_text(encoding="utf-8", errors="replace"))
else:
    print("  （不存在）")
    for p in sorted((RES / "values").glob("*.xml")):
        t = p.read_text(encoding="utf-8", errors="replace")
        if "colorPrimary" in t:
            print(f"  {p.name} 含 colorPrimary 定义:")
            for ln in t.splitlines():
                if "color" in ln.lower():
                    print("    " + ln.strip())

print("\n=== styles.xml 全文 ===")
print((RES / "values/styles.xml").read_text(encoding="utf-8", errors="replace"))

print("\n=== StatusBar / 状态栏相关原生引用 ===")
java = ROOT / "android/app/src/main/java"
for p in sorted(java.rglob("*.java")):
    txt = p.read_text(encoding="utf-8", errors="replace")
    for i, line in enumerate(txt.splitlines(), 1):
        if re.search(r"[Ss]tatusBar|setColor|colorPrimary", line):
            print(f"  {p.name}:{i}: {line.strip()[:130]}")
