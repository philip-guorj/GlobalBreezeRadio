#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把待判定的色值按行号上下文导到文件，供人工判定是否属于品牌色。"""
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "tmp/ctx_report.txt"

TOKENS = [
    "#2563eb", "37,99,235", "#93c5fd", "147,197,253", "#4f7dff", "#6c8cff",
    "#5b7de8", "#274bd4", "#667eea", "#764ba2", "#8ec4ff", "#7ab8f5",
    "#e0f0ff", "#d8e4f0", "#c2d7ee", "#dbeafe", "#bfdbfe", "#1e40af",
    "100,200,255", "100,180,255", "120,160,255", "123,179,227", "121,162,196",
    "79,125,255", "200,220,255", "120,180,255", "60,120,200", "200,215,235",
    "130,200,255", "144,176,208", "#3498db", "#2196f3", "#2f54d0", "#1f3f8f",
    "#7cc0ff", "#3d86cf", "#0d3060", "13,48,96", "#1a1d26",
]
FILES = ["www/styles.css", "www/station-manager.js", "www/index.html",
         "www/gesture-handler.js", "www/region-picker.js", "www/settings.js",
         "www/station-register.html", "www/manifest.json"]

lines_out = ["=== 待判定色值上下文（token: 行号: 内容） ==="]
for rel in FILES:
    f = ROOT / rel
    if not f.exists():
        continue
    lines_out.append(f"\n--- {rel} ---")
    for i, line in enumerate(f.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
        for t in TOKENS:
            if t in line:
                s = line.strip()
                if len(s) > 150:
                    s = s[:150] + " …"
                lines_out.append(f"  [{t}] {i}: {s}")
                break

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text("\n".join(lines_out) + "\n", encoding="utf-8", newline="")
print(f"written {OUT} lines={len(lines_out)}")
