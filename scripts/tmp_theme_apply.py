#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""步骤3：品牌主题色替换（旧品牌蓝 → 新品牌红）。

原则：
  * 只替换"品牌语义"颜色（主色/强调色/链接/按钮/浅色标签），中性灰与深色底板不动；
  * 音质徽章蓝（HQ/无损）作为语义色保留；
  * 分类瓷片调色板、电台数据文件不动；
  * 读写全部走 bytes，保证行尾（LF）与编码零变化。

用法： python scripts/tmp_theme_apply.py [--dry-run]
"""
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
OUT = ROOT / "tmp/theme_apply_report.txt"

SKIP = {"www/stations_data.js", "www/builtin_stations.json",
        "www/app-version.json", "www/sw.js"}

HEX_MAP = {
    # —— 品牌主色 ——
    "4b7fb3": "d5432f",   # primary
    "2d4c6b": "a02e1f",   # primary-dark
    "90b0d0": "e8897a",   # primary-light
    "b1c7de": "f5cbc3",   # primary-lightest
    "1e3a5f": "7a1f12",   # 录音态深品牌
    "1e4a7f": "9c3220",
    "0d3060": "a02e1f",
    "4a6fa5": "b8452c",
    # —— 注册页蓝系 ——
    "2d6a9f": "a83b26",
    "5a8fc3": "e2563f",
    "3a7ab0": "c04a30",
    "7eb8e0": "f0a08f",
    "a0c4e0": "f0bfae",
    "a0b4c8": "d6bfb6",
    "0f3460": "5c1a10",
    # —— 强调/高亮 ——
    "60a5fa": "f0764f",
    "3b82f6": "e2563f",
    "2563eb": "d5432f",
    "93c5fd": "f0a08f",
    "1d4ed8": "a02e1f",
    "4f7dff": "f0764f",
    "6c8cff": "f58f6d",
    "5b7de8": "ef6a4a",
    "007aff": "d5432f",
    "7ab8f5": "f0a08f",
    "2196f3": "e2563f",
    # —— 浅色底/标签 ——
    "dbeafe": "fbe3dd",
    "bfdbfe": "f8cdc3",
    "eff6ff": "fdf0ec",
    "e0f0ff": "fdf0ec",
    "d8e4f0": "f5d5cd",
    "1e40af": "a02e1f",
    "0b2a63": "a02e1f",   # PWA manifest theme/background
    # —— 歌单 Hero 渐变（紫 → 品牌暖色）——
    "667eea": "e2563f",
    "764ba2": "a02e1f",
    "5a6bc4": "c9482f",
    "6b41a0": "8a2718",
}

RGB_MAP = {
    # —— 品牌主色 rgba ——
    (75, 127, 179): (213, 67, 47),
    (144, 176, 208): (230, 180, 165),   # primary-light
    (121, 162, 196): (214, 140, 120),
    (13, 48, 96): (122, 31, 20),
    (126, 184, 224): (240, 160, 143),
    # —— 强调 rgba ——
    (96, 165, 250): (240, 118, 79),
    (59, 130, 246): (226, 86, 63),
    (37, 99, 235): (213, 67, 47),
    (147, 197, 253): (240, 160, 143),
    (79, 125, 255): (240, 118, 79),
    (124, 58, 237): (240, 118, 79),
    (102, 126, 234): (226, 86, 63),
    # —— 播放按钮玻璃高光 ——
    (100, 200, 255): (255, 172, 142),
    (100, 180, 255): (255, 162, 132),
    (120, 180, 255): (255, 166, 136),
    (130, 200, 255): (255, 176, 146),
    (200, 220, 255): (255, 222, 208),
    (200, 215, 235): (240, 206, 196),
    (60, 120, 200): (200, 88, 66),
}


def target_files():
    files = []
    for f in sorted((ROOT / "www").rglob("*")):
        if f.suffix.lower() not in (".js", ".css", ".html", ".json"):
            continue
        rel = str(f.relative_to(ROOT)).replace("\\", "/")
        if rel in SKIP:
            continue
        files.append(f)
    files += [ROOT / "www/manifest.json"] if (ROOT / "www/manifest.json") not in files else []
    return sorted(set(files))


def build_hex_re():
    keys = sorted(HEX_MAP, key=len, reverse=True)
    return re.compile("|".join(f"#{k}(?![0-9a-fA-F])" for k in keys), re.IGNORECASE)


def build_rgb_re():
    parts = []
    for (r, g, b) in sorted(RGB_MAP, reverse=True):
        parts.append(rf"{r}\s*,\s*{g}\s*,\s*{b}")
    return re.compile(r"(\brgba?\()\s*(?:" + "|".join(parts) + r")(?=\s*[,\)])")


HEX_RE = build_hex_re()
RGB_RE = build_rgb_re()


def main():
    dry = "--dry-run" in sys.argv
    report = ["=== 主题色替换报告 ===", f"dry_run={dry}", ""]
    total_hex = total_rgb = 0
    touched = 0
    for f in target_files():
        raw = f.read_bytes()
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            report.append(f"  [skip 非 utf-8] {f.relative_to(ROOT)}")
            continue
        nh = nr = 0

        def hex_sub(m):
            nonlocal nh
            nh += 1
            return "#" + HEX_MAP[m.group(0)[1:].lower()]

        def rgb_sub(m):
            nonlocal nr
            nr += 1
            r, g, b = re.findall(r"\d+", m.group(0)[len(m.group(1)):])
            nr_ = RGB_MAP[(int(r), int(g), int(b))]
            return f"{m.group(1)}{nr_[0]},{nr_[1]},{nr_[2]}"

        new = HEX_RE.sub(hex_sub, text)
        new = RGB_RE.sub(rgb_sub, new)
        if new != text:
            touched += 1
            if not dry:
                f.write_bytes(new.encode("utf-8"))
            report.append(f"  {str(f.relative_to(ROOT)).replace(chr(92), '/'):<40} hex={nh:<4} rgb={nr}")
        total_hex += nh
        total_rgb += nr
    report += ["", f"改动文件 {touched} 个，hex {total_hex} 处，rgb/rgba {total_rgb} 处"]
    OUT.write_text("\n".join(report) + "\n", encoding="utf-8", newline="")
    print(f"files={touched} hex={total_hex} rgb={total_rgb} dry={dry} -> {OUT}")


if __name__ == "__main__":
    main()
