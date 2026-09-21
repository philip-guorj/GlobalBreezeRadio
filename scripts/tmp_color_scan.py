#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全站品牌色字面量清点（含 rgba 变体），输出 file:line 便于精确替换。"""
import re
import sys
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
WWW = ROOT / "www"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# 品牌蓝相关的所有写法
PAT = re.compile(
    r"#4b7fb3|#4B7FB3|#2d4c6b|#2D4C6B|#90b0d0|#90B0D0|#b1c7de|#B1C7DE|"
    r"#60a5fa|#60A5FA|#1e3a5f|#1E3A5F|#0B2A63|#0b2a63|"
    r"rgba\(\s*75\s*,\s*127\s*,\s*179|rgba\(\s*45\s*,\s*76\s*,\s*107|"
    r"rgba\(\s*96\s*,\s*165\s*,\s*250",
    re.I)

print("=== 品牌蓝字面量全站清单 ===")
totals = {}
for p in sorted(WWW.rglob("*")):
    if p.suffix.lower() not in (".js", ".css", ".html", ".json", ".webmanifest"):
        continue
    raw = p.read_bytes()
    if b"\r\n" in raw:
        print(f"  [警告] {p.relative_to(WWW)} 含 CRLF 行尾!")
    txt = raw.decode("utf-8", errors="replace")
    for i, line in enumerate(txt.splitlines(), 1):
        for m in PAT.finditer(line):
            tok = m.group(0)
            key = tok.lower().replace(" ", "")
            totals[key] = totals.get(key, 0) + 1
            print(f"  {p.relative_to(WWW)}:{i}: {tok}   ← {line.strip()[:110]}")

print("\n=== 汇总 ===")
for k, v in sorted(totals.items(), key=lambda x: -x[1]):
    print(f"  {k}: {v} 次")
print(f"  合计 {sum(totals.values())} 处")
