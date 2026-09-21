#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""最后一块事实：www 图标文件清单 + manifest.json + index.html 图标标签 + sw.js 引用。"""
import hashlib
import os
import re
import struct
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
WWW = ROOT / "www"

print("=== www 根目录图片文件 ===")
for p in sorted(WWW.glob("*")):
    if p.is_file() and p.suffix.lower() in (".png", ".ico", ".svg", ".webp", ".jpg"):
        d = p.read_bytes()
        dim = ""
        if d[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", d[16:24])
            dim = f"{w}x{h}"
        elif d[:4] == b"\x00\x00\x01\x00":
            n = struct.unpack("<H", d[4:6])[0]
            dim = f"ICO {n} 张"
        print(f"  {dim:<12} {len(d):>8} B  md5={hashlib.md5(d).hexdigest()[:8]}  {p.name}")

print("\n=== www 子目录里的图片 ===")
for p in sorted(WWW.rglob("*")):
    if p.is_file() and p.parent != WWW and p.suffix.lower() in (".png", ".ico", ".svg"):
        print(f"  {p.stat().st_size:>8} B  {p.relative_to(WWW)}")

print("\n=== manifest.json 全文 ===")
print((WWW / "manifest.json").read_text(encoding="utf-8", errors="replace"))

print("\n=== index.html 中 head 里的 link/meta（图标/splash 相关）===")
html = (WWW / "index.html").read_text(encoding="utf-8", errors="replace")
head = html[:html.find("</head>")]
for m in re.finditer(r"<(link|meta)[^>]*>", head):
    t = m.group(0)
    if re.search(r"icon|manifest|apple|theme|splash|web-app", t, re.I):
        print("  " + " ".join(t.split()))

print("\n=== sw.js 中的图标/预缓存引用 ===")
sw = (WWW / "sw.js").read_text(encoding="utf-8", errors="replace")
for i, line in enumerate(sw.splitlines(), 1):
    if re.search(r"icon|favicon|\.png|\.ico|PRECACHE|CACHE_VERSION|APP_VERSION", line, re.I):
        print(f"  {i}: {line.strip()}")

print("\n=== manifest.json / sw.js 版本指纹 ===")
print("  manifest 引用:", re.findall(r'href="manifest\.json[^"]*"', html))
print("  sw 注册引用:", re.findall(r"sw\.js[^\"']*", html)[:5])
