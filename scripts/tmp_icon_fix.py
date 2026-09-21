#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""圆形图标修复：内容缩到官方安全区(33dp)，圆形外形保留，一滴不切。

证据链：
  · 1024 母版 = (bg+fg) 的中心 72dp 视口裁切（差异 0.72%），故母版即「视口方形」。
  · 母版上的蓝色元素最大半径 40.0dp > 视口圆半径 36dp → 直接切内切圆会切掉其 12.5%。
  · Android 官方：可视圆 r=36dp；安全区圆 r=33dp（任何掩码都不裁切）。
方案：内容层缩到 33dp（缩放 0.825），背景层满幅渐变，取中心 72dp 视口切圆。
成品 = Android 圆形掩码启动器所见，PWA 与 APK 图标一致。
用法：python scripts/tmp_icon_fix.py [--apply]
"""
import math
import sys
from pathlib import Path

from PIL import Image, ImageChops

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tmp_icon_lib import (ADAPTS, BG_SRC, DPIS, FG_SRC, PREV, RES, WWW, mask_circle)

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

APPLY = "--apply" in sys.argv
WORK = 1080                      # 工作画布 = 108dp @ 10px/dp
PX_PER_DP = WORK / 108.0
CONTENT_R_DP = 40.0              # 实测：fg 内容最大半径
SAFE_R_DP = 33.0                 # 官方安全区半径（66dp 直径圆）
VIEW_R_DP = 36.0                 # 可视圆半径（72dp 视口内切圆）
FG_K = round(WORK * SAFE_R_DP / CONTENT_R_DP)     # 内容层缩放后边长 (891)
VIEW = round(72 * PX_PER_DP)                      # 视口边长 (720)
OFF = (WORK - VIEW) // 2
WWW_SIZES = [("icon-48.png", 48), ("icon-72.png", 72), ("icon-96.png", 96),
             ("icon-144.png", 144), ("icon-192.png", 192), ("icon-512.png", 512),
             ("app-icon.png", 192)]


def layers():
    bg = Image.open(BG_SRC).convert("RGBA").resize((WORK, WORK), Image.LANCZOS)
    fg = Image.open(FG_SRC).convert("RGBA")
    small = fg.resize((FG_K, FG_K), Image.LANCZOS)
    fg_layer = Image.new("RGBA", (WORK, WORK), (0, 0, 0, 0))
    o = (WORK - FG_K) // 2
    fg_layer.paste(small, (o, o), small)
    return bg, fg_layer, small


def icon(size):
    """72dp 视口切内切圆的成品，size×size。"""
    bg, fg_layer, _ = layers()
    view = Image.alpha_composite(bg, fg_layer).crop((OFF, OFF, OFF + VIEW, OFF + VIEW))
    out = view.resize((size, size), Image.LANCZOS)
    out.putalpha(ImageChops.multiply(out.getchannel("A"), mask_circle(size)))
    return out


def content_radius_dp():
    """成品里内容（fg 不透明像素）最大半径，换算成 dp（视口坐标）。"""
    _, _, small = layers()
    px = small.load()
    c = (FG_K - 1) / 2
    mx = 0.0
    for y in range(FG_K):
        for x in range(FG_K):
            if px[x, y][3] >= 64:
                mx = max(mx, math.hypot(x - c, y - c))
    return mx / PX_PER_DP


def blue_pixels(im, thr=25):
    im = im.convert("RGBA")
    px = im.load()
    n = 0
    for y in range(im.size[1]):
        for x in range(im.size[0]):
            r, g, b, a = px[x, y]
            if a >= 64 and b > g + thr and b > 90:
                n += 1
    return n


def ascii_art(im, n=38):
    im = im.convert("RGBA")
    sp = im.resize((n, n), Image.LANCZOS).load()
    rows = []
    for y in range(n):
        s = ""
        for x in range(n):
            r, g, b, a = sp[x, y]
            if a < 40:
                s += "."
            elif b > g + 25 and b > 90:
                s += "B"
            elif not (r > b + 30 and g < r - 40):
                s += "+" if a < 190 else "W"
            else:
                s += "r"
        rows.append("   " + s)
    return rows


def main():
    r_dp = content_radius_dp()
    print("=" * 76)
    print("[0] 参数：工作画布 %dpx（1dp=%.1fpx），内容缩放 %.3f → 内容半径 %.1fdp"
          % (WORK, PX_PER_DP, SAFE_R_DP / CONTENT_R_DP, r_dp))
    print("    官方：可视圆 %.0fdp / 安全区圆 %.0fdp；成品内容占圆半径 %.0f%%"
          % (VIEW_R_DP, SAFE_R_DP, r_dp / VIEW_R_DP * 100))
    print("=" * 76)

    print("\n[1] 各尺寸校验：内容像素是否有落在圆外（必须 0）")
    ok_all = True
    for name, size in WWW_SIZES:
        im = icon(size)
        px = im.load()
        c = (size - 1) / 2
        rad = size / 2
        mx = 0.0
        for y in range(size):
            for x in range(size):
                r, g, b, a = px[x, y]
                if a >= 64 and not (r > b + 30 and g < r - 40):      # 内容（白/蓝）
                    mx = max(mx, math.hypot(x - c, y - c))
        # 内容应 <= 33/36 的圆半径（安全区）
        lim = rad * SAFE_R_DP / VIEW_R_DP
        good = mx <= lim + 1.5
        ok_all &= good
        print("  %-14s %3dpx  内容最大半径 %6.1fpx / 圆半径 %.0fpx = %3.0f%%（限 %.0f%%）  %s"
              % (name, size, mx, rad, mx / rad * 100, lim / rad * 100, "OK" if good else "FAIL"))

    print("\n[2] 蓝色元素保留量（旧 vs 新）")
    for name, size in (("icon-512.png", 512), ("icon-192.png", 192)):
        old = Image.open(WWW / name)
        new = icon(size)
        print("  %-14s 旧 %5d px → 新 %5d px  (+%.1f%%)"
              % (name, blue_pixels(old), blue_pixels(new),
                 (blue_pixels(new) / max(1, blue_pixels(old)) - 1) * 100))

    print("\n[3] 512 新成品字符画（r=品牌渐变, W=白内容, B=蓝色点缀, .=透明）")
    for line in ascii_art(icon(512)):
        print(line)

    print("\n[4] 预览产物 → _tmp_icon_preview/new/")
    d = PREV / "new"
    d.mkdir(parents=True, exist_ok=True)
    for name, size in WWW_SIZES:
        icon(size).save(d / name, optimize=True)
    icon(64).save(d / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    print("  %s  %d 个 png + favicon.ico" % (d, len(WWW_SIZES)))

    if not APPLY:
        print("\n（未加 --apply，未改动 www / android res）")
        return

    print("\n[5] 落盘 www/")
    for name, size in WWW_SIZES:
        icon(size).save(WWW / name, optimize=True)
        print("  www/%-14s %dpx" % (name, size))
    icon(64).save(WWW / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    print("  www/favicon.ico    16/32/48/64")

    print("\n[6] 落盘 android res")
    for dpi, _, size in DPIS:
        out = RES / ("mipmap-" + dpi)
        for nm in ("ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"):
            icon(size).save(out / nm, optimize=True)
        print("  mipmap-%-8s %3dpx  ic_launcher / _round / _foreground（通知兜底图标）" % (dpi, size))
    _, fg_layer, small = layers()
    print("\n  自适应前景层（内容缩到安全区 33dp）")
    for dpi, size in ADAPTS:
        k = round(size * SAFE_R_DP / CONTENT_R_DP)
        s = Image.open(FG_SRC).convert("RGBA").resize((k, k), Image.LANCZOS)
        cv = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        cv.paste(s, ((size - k) // 2, (size - k) // 2), s)
        cv.save(RES / ("mipmap-" + dpi) / "ic_launcher_adaptive_fg.png", optimize=True)
        print("  mipmap-%-8s %3dpx  前景内容半径 %.0fdp（≤%.0fdp 安全区，%dpx）"
              % (dpi, size, SAFE_R_DP, SAFE_R_DP, k))
    print("\n  自适应背景层 ic_launcher_adaptive_bg.png 已是满幅渐变，不改。")


if __name__ == "__main__":
    main()
