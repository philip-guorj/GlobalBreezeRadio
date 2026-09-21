# -*- coding: utf-8 -*-
"""检查 www/ 下改动文件的行尾是否为 LF（Windows 编辑容易变 CRLF）。"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
files = sys.argv[1:] or ["www/station-renderer.js"]
bad = 0
for rel in files:
    p = ROOT / rel
    raw = p.read_bytes()
    crlf = raw.count(b"\r\n")
    lf = raw.count(b"\n")
    print("%-32s bytes=%-8d LF=%-6d CRLF=%-6d %s"
          % (rel, len(raw), lf, crlf, "CRLF!!!" if crlf else "LF ok"))
    if crlf:
        bad += 1
        fixed = raw.replace(b"\r\n", b"\n")
        p.write_bytes(fixed)
        print("   -> 已修复为 LF，新大小 %d" % len(fixed))
print("需要修复的文件数：%d" % bad)
