#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""检查 www/app-icon.png 每处用法的标签/类名，以及对应 CSS 是否圆形裁切。"""
import os
import re
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
WWW = ROOT / "www"

html = (WWW / "index.html").read_text(encoding="utf-8", errors="replace")
css = (WWW / "styles.css").read_text(encoding="utf-8", errors="replace")

# index.html 中每个含 app-icon.png 的完整标签
print("=== index.html 中的引用标签 ===")
for m in re.finditer(r"<[^>]*app-icon\.png[^>]*>", html):
    tag = " ".join(m.group(0).split())
    line = html[:m.start()].count("\n") + 1
    print(f"  L{line}: {tag}")

print("\n=== js 中的引用 ===")
for p in sorted(WWW.rglob("*.js")):
    txt = p.read_text(encoding="utf-8", errors="replace")
    for m in re.finditer(r"[^\n]{0,140}app-icon\.png[^\n]{0,60}", txt):
        line = txt[:m.start()].count("\n") + 1
        print(f"  {p.relative_to(WWW)}:{line}: {' '.join(m.group(0).split())}")

# 提取所有出现的类名并查 CSS 的 border-radius / overflow
classes = set()
for m in re.finditer(r'class="([^"]*)"', html):
    if "app-icon.png" in m.group(0):
        classes.update(m.group(1).split())
for m in re.finditer(r"<[^>]*app-icon\.png[^>]*>", html):
    for c in re.findall(r'class="([^"]*)"', m.group(0)):
        classes.update(c.split())

print(f"\n=== 相关类名（{len(classes)} 个）与 CSS 规则 ===")
for c in sorted(classes):
    rules = re.findall(r"\.%s\s*\{[^}]*\}" % re.escape(c), css)
    for r in rules:
        key = [ln.strip() for ln in r.splitlines()
               if re.search(r"border-radius|overflow|object-fit|clip-path|background", ln)]
        print(f"  .{c} → {key if key else '（无圆角/裁切相关属性）'}")
    if not rules:
        print(f"  .{c} → 未在 styles.css 找到规则")

print("\n=== 全站所有 img 的圆形类（用于对照）===")
for m in re.finditer(r"\.([\w-]*(?:logo|icon|avatar)[\w-]*)\s*\{[^}]*\}", css):
    if re.search(r"border-radius:\s*50%", m.group(0)):
        print(f"  .{m.group(1)}: 50% 圆")
