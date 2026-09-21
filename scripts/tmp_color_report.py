#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主题色替换前的精确色值清单：统计所有蓝色系字面量 + 行尾检查。"""
import colorsys
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "tmp/color_report.txt"

TARGETS = []
for pat in ("www", "android/app/src/main/res", "android/app/src/main/AndroidManifest.xml"):
    p = ROOT / pat
    if p.is_file():
        TARGETS.append(p)
    else:
        TARGETS += [f for f in p.rglob("*") if f.suffix.lower() in
                    (".js", ".css", ".html", ".json", ".xml")]

RE_HEX = re.compile(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b")
RE_RGB = re.compile(r"rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})")


def norm_hex(h):
    h = h.lower()
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return "#" + h


def classify(r, g, b):
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    deg = h * 360
    if s < 0.10:
        return "neutral"
    if 165 <= deg < 200:
        return "cyan"
    if 200 <= deg < 275:
        return "blue"
    if 275 <= deg < 320:
        return "purple"
    return "warm"


def main():
    hex_hits = defaultdict(list)
    rgb_hits = defaultdict(list)
    eol_bad = []
    for f in sorted(TARGETS):
        raw = f.read_bytes()
        if f.suffix.lower() in (".js", ".css", ".html", ".json") and b"\r\n" in raw:
            eol_bad.append((str(f.relative_to(ROOT)), raw.count(b"\r\n")))
        text = raw.decode("utf-8", errors="ignore")
        for i, line in enumerate(text.splitlines(), 1):
            for m in RE_HEX.finditer(line):
                h = norm_hex(m.group(1))
                r, g, b = (int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16))
                if classify(r, g, b) in ("blue", "cyan"):
                    hex_hits[h].append((f.relative_to(ROOT), i, classify(r, g, b)))
            for m in RE_RGB.finditer(line):
                r, g, b = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
                if r > 255 or g > 255 or b > 255:
                    continue
                k = f"rgb({r},{g},{b})"
                if classify(r, g, b) in ("blue", "cyan"):
                    rgb_hits[k].append((f.relative_to(ROOT), i, classify(r, g, b)))

    lines = ["=== 蓝色/青色系 HEX 字面量 ==="]
    for h, locs in sorted(hex_hits.items(), key=lambda kv: -len(kv[1])):
        kind = locs[0][2]
        files = Counter(str(p) for p, _, _ in locs)
        lines.append(f"{h}  [{kind}]  {len(locs)} 次  files={dict(files)}")
    lines.append("")
    lines.append("=== 蓝色/青色系 rgb/rgba 字面量 ===")
    for k, locs in sorted(rgb_hits.items(), key=lambda kv: -len(kv[1])):
        kind = locs[0][2]
        files = Counter(str(p) for p, _, _ in locs)
        lines.append(f"{k}  [{kind}]  {len(locs)} 次  files={dict(files)}")
    lines.append("")
    lines.append("=== 各文件出现位置明细（前 200 条） ===")
    for h, locs in sorted(hex_hits.items(), key=lambda kv: -len(kv[1])):
        for p, i, kind in locs[:400]:
            lines.append(f"  {p}:{i}  {h}")
    for k, locs in sorted(rgb_hits.items(), key=lambda kv: -len(kv[1])):
        for p, i, kind in locs[:400]:
            lines.append(f"  {p}:{i}  {k}")
    lines.append("")
    lines.append("=== CRLF 异常文件 ===")
    lines += [f"  {p}  CRLF={n}" for p, n in eol_bad] or ["  (无)"]

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="")
    print(f"written {OUT}  hex_kinds={len(hex_hits)} rgb_kinds={len(rgb_hits)} crlf_files={len(eol_bad)}")


if __name__ == "__main__":
    main()
