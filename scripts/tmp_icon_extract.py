#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 zip 内两套图标解到工作区临时目录，供检查/比对（后续清理）。"""
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "_tmp_icons"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)

with zipfile.ZipFile(Path(r"F:/huanyu_icons_all.zip")) as z:
    z.extractall(OUT)

print(f"解压到 {OUT}")
for p in sorted(OUT.rglob("*")):
    if p.is_dir():
        continue
    print(f"  {p.stat().st_size:>9} B  {p.relative_to(OUT)}")
