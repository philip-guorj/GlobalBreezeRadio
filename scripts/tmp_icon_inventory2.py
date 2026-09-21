#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""聚焦盘点：www 图片资产（尺寸/是否带透明通道/index.html 引用位置）。"""
import hashlib
import os
import re
import struct
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
os.chdir(ROOT)
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

try:
    from PIL import Image
    HAS_PIL = True
except ImportError:
    HAS_PIL = False


def info(p):
    d = p.read_bytes()
    dim = "?"
    mode = "-"
    if d[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", d[16:24])
        dim = f"{w}x{h}"
        if HAS_PIL:
            im = Image.open(p)
            mode = im.mode
            if im.mode in ("RGBA", "LA"):
                alpha = im.getchannel("A")
                ex = alpha.getextrema()
                mode = f"{im.mode}(A:{ex[0]}~{ex[1]})"
    return dim, mode, len(d), hashlib.md5(d).hexdigest()[:8]


print("=== www 下所有图片资产 ===")
for p in sorted((ROOT / "www").rglob("*")):
    if p.is_file() and p.suffix.lower() in (".png", ".ico", ".svg", ".webp", ".jpg", ".jpeg"):
        dim, mode, size, md = info(p)
        print(f"  {dim:<11} {mode:<16} {size:>8} B  md5={md}  {p.relative_to(ROOT)}")

print("\n=== www/index.html 中 <link>/<meta> 图标标签 ===")
html = (ROOT / "www/index.html").read_text(encoding="utf-8", errors="replace")
for m in re.finditer(r"<(?:link|meta)[^>]*(?:icon|manifest|apple|theme-color)[^>]*>", html, re.I):
    print("  " + m.group(0).strip())

print("\n=== app-icon.png 在项目内的引用上下文 ===")
for p in sorted((ROOT / "www").rglob("*")):
    if p.is_file() and p.suffix.lower() in (".js", ".html", ".css", ".json"):
        txt = p.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r".{0,90}app-icon\.png.{0,60}", txt):
            s = " ".join(m.group(0).split())
            print(f"  [{p.relative_to(ROOT)}] ...{s}...")

print("\n=== sw.js 预缓存清单 ===")
sw = (ROOT / "www/sw.js").read_text(encoding="utf-8", errors="replace")
m = re.search(r"(?:PRECACHE|CACHE_FILES|urlsToCache|STATIC_ASSETS)\s*=\s*\[(.*?)\]", sw, re.S)
print("  " + (" ".join(m.group(1).split()) if m else "未找到")) 
print("\n=== sw.js 缓存版本常量 ===")
for line in sw.splitlines():
    if re.search(r"CACHE_(NAME|VERSION)|^const CACHE|_VERSION\s*=", line):
        print("  " + line.strip())
