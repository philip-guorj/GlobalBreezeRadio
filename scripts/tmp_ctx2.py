#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打印指定行号附近上下文，用于判定该色值的语义归属。"""
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "tmp/ctx2_report.txt"

TARGETS = {
    "www/styles.css": [292, 323, 446, 633, 1306, 1375, 1901, 2160, 2175, 2357,
                       2486, 2492, 2560, 4352, 4500, 5975, 5982, 6135, 6143],
    "www/station-manager.js": [151],
}
SPAN = 4

out = []
for rel, centers in TARGETS.items():
    f = ROOT / rel
    src = f.read_text(encoding="utf-8", errors="ignore").splitlines()
    out.append(f"\n########## {rel} （共 {len(src)} 行） ##########")
    for c in centers:
        out.append(f"\n----- 行 {c} 上下文 -----")
        for i in range(max(1, c - SPAN), min(len(src), c + SPAN) + 1):
            mark = ">>" if i == c else "  "
            out.append(f"{mark}{i:>5}: {src[i - 1][:170]}")

OUT.write_text("\n".join(out) + "\n", encoding="utf-8", newline="")
print(f"written {OUT} lines={len(out)}")
