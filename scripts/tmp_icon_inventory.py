#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""盘点项目内所有图标资产：Android res / www / ios，输出路径+尺寸+md5。"""
import hashlib
import os
import re
import struct
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
os.chdir(ROOT)
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def png_dim(p):
    try:
        d = Path(p).read_bytes()
        if d[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", d[16:24])
    except Exception:
        pass
    return None


def row(p):
    d = Path(p).read_bytes()
    dim = png_dim(p)
    ds = f"{dim[0]}x{dim[1]}" if dim else "?"
    return f"  {ds:<12} {len(d):>8} B  md5={hashlib.md5(d).hexdigest()[:8]}  {p.relative_to(ROOT)}"


print("=== Android res 图标（mipmap / drawable）===")
pat = re.compile(r"ic_launcher|splash|ic_notification|logo", re.I)
found = []
for p in sorted((ROOT / "android/app/src/main/res").rglob("*")):
    if p.is_file() and pat.search(p.name):
        found.append(p)
for p in found:
    print(row(p))

print("\n=== Android values / xml 定义 ===")
for p in (ROOT / "android/app/src/main/res/values").glob("*.xml"):
    txt = p.read_text(encoding="utf-8", errors="replace")
    for m in re.finditer(r'name="([^"]*ic_launcher[^"]*)"[^>]*>([^<]*)<', txt):
        print(f"  {p.relative_to(ROOT)}: {m.group(1)} = {m.group(2)}")

print("\n=== www 图标 ===")
for p in sorted((ROOT / "www").rglob("*")):
    if p.is_file() and p.suffix.lower() in (".png", ".ico", ".svg", ".webp", ".jpg"):
        print(row(p))

print("\n=== www/index.html head 里与图标相关的标签 ===")
html = (ROOT / "www/index.html").read_text(encoding="utf-8", errors="replace")
for m in re.finditer(r'<link[^>]*(icon|manifest|apple)[^>]*>', html, re.I):
    print("  " + m.group(0))

print("\n=== www 内引用 icon 文件的地方（js/html/json）===")
ref = re.compile(r"[\w\-./]*icon[\w\-./]*\.(png|ico|svg|webp)")
seen = {}
for p in (ROOT / "www").rglob("*"):
    if p.is_file() and p.suffix.lower() in (".js", ".html", ".json", ".css", ".webmanifest"):
        for m in ref.finditer(p.read_text(encoding="utf-8", errors="replace")):
            key = m.group(0)
            seen.setdefault(key, set()).add(str(p.relative_to(ROOT)))
for k in sorted(seen):
    print(f"  {k}  <- {', '.join(sorted(seen[k]))}")

print("\n=== ios 目录 ===")
for p in sorted((ROOT / "ios").rglob("*")):
    print(f"  {p.relative_to(ROOT)}")

print("\n=== 项目内图标生成/替换脚本 ===")
for p in sorted((ROOT / "scripts").glob("*.py")):
    t = p.read_text(encoding="utf-8", errors="replace")
    if re.search(r"ic_launcher|appicon|生成图标|图标", t):
        print(f"  {p.relative_to(ROOT)}")

print("\n=== package.json 里与 assets/图标 相关的依赖与脚本 ===")
pkg = (ROOT / "package.json").read_text(encoding="utf-8", errors="replace")
for line in pkg.splitlines():
    if re.search(r"assets|icon|resources|scripts|devDependencies|dependencies", line, re.I):
        print("  " + line.strip())
