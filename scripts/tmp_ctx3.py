#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""剩余低频蓝色的语义上下文（±2 行），用于判定保留或改暖色。"""
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "tmp/ctx3_report.txt"

TOKENS = ["#4a6fa5", "#1e4a7f", "#2a5a8a", "#3a6a9a", "#5a6bc4", "#6b41a0",
          "#7a8ba3", "#93a4ba", "#2196f3", "#1c5ea6", "#c2d7ee", "#0f172a",
          "#0d1b2a", "#243447", "#1b1f27", "#040a1c", "#667eea", "#764ba2",
          "#3498db", "#00695c", "#0f3460", "#2d6a9f", "#5a8fc3", "#3a7ab0",
          "#a0c4e0", "#a0b4c8", "#16213e"]
FILES = ["www/styles.css", "www/station-register.html", "www/gesture-handler.js",
         "www/region-picker.js", "www/index.html"]

SPAN = 2
out = []
for rel in FILES:
    f = ROOT / rel
    if not f.exists():
        continue
    src = f.read_text(encoding="utf-8", errors="ignore").splitlines()
    hdr = False
    for i, line in enumerate(src, 1):
        for t in TOKENS:
            if t in line:
                if not hdr:
                    out.append(f"\n########## {rel} ##########")
                    hdr = True
                out.append(f"----- 行 {i} [{t}] -----")
                for j in range(max(1, i - SPAN), min(len(src), i + SPAN) + 1):
                    m = ">>" if j == i else "  "
                    out.append(f"{m}{j:>5}: {src[j - 1].strip()[:165]}")
                break

OUT.write_text("\n".join(out) + "\n", encoding="utf-8", newline="")
print(f"written {OUT} lines={len(out)}")
