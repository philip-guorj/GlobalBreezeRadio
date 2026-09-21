#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""步骤1：备份旧资源 → 写 www 图标/favicon/app-icon → 写 res 传统+自适应图标 → 生成对照变体。"""
import shutil
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tmp_icon_lib import (ADAPTS, DPIS, MASTER, PACK, PREV, RES, ROOT, SHAPE, WWW,
                          WWW_ICONS, make_icon, report_alpha)

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BACKUP = [
    "www/icon-48.png", "www/icon-72.png", "www/icon-96.png", "www/icon-144.png",
    "www/icon-192.png", "www/icon-512.png", "www/favicon.ico", "www/app-icon.png",
    "www/index.html", "www/styles.css", "www/station-register.html", "www/manifest.json",
    "www/station-manager.js", "www/settings.js", "www/gesture-handler.js",
    "android/app/src/main/res/drawable/ic_launcher_background.xml",
    "android/app/src/main/res/drawable/ic_launcher_foreground.xml",
    "android/app/src/main/res/values/ic_launcher_background.xml",
]


def backup_old():
    print("\n[1/5] 备份旧资源 → _tmp_icon_preview/old/")
    n = 0
    for rel in BACKUP:
        src = ROOT / rel
        if src.exists():
            dst = PREV / "old" / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            n += 1
    for dpi, _, size in DPIS:
        src = RES / f"mipmap-{dpi}/ic_launcher.png"
        if src.exists():
            dst = PREV / "old" / f"android/mipmap-{dpi}/ic_launcher.png"
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            n += 1
    for p in sorted(RES.rglob("splash.png")):
        dst = PREV / "old" / "android" / p.relative_to(RES)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, dst)
        n += 1
    print(f"  已备份 {n} 个文件")


def write_www_icons():
    print("\n[2/5] 写 www 图标（圆形遮罩，与现有几何一致）+ favicon + app-icon")
    for name, source, size in WWW_ICONS:
        src = (PACK / f"web/icon_{size}x{size}.png") if source == "pack" else MASTER
        im = make_icon(src, size, SHAPE)
        im.save(WWW / name, optimize=True)
        # 对照变体：方角原样
        PREV.joinpath("new/square").mkdir(parents=True, exist_ok=True)
        make_icon(src, size, "square").save(PREV / "new/square" / name, optimize=True)
        PREV.joinpath("new/circle").mkdir(parents=True, exist_ok=True)
        im.save(PREV / "new/circle" / name, optimize=True)
        print(f"  {name:<14} {im.size[0]}x{im.size[1]} ← {source}  "
              f"{im.size[0]}px 原始 {Image.open(src).size}")
    # app-icon.png（站内 logo，保持 192）
    im = make_icon(MASTER, 192, SHAPE)
    im.save(WWW / "app-icon.png", optimize=True)
    im.save(PREV / "new/circle/app-icon.png", optimize=True)
    make_icon(MASTER, 192, "square").save(PREV / "new/square/app-icon.png", optimize=True)
    print(f"  app-icon.png   192x192 ← master（旧 {PREV.joinpath('old/www/app-icon.png').stat().st_size}B）")
    # favicon.ico：多尺寸（16/32/48/64），统一从 1024 母版高质量缩放
    PREV.joinpath("new/circle").mkdir(parents=True, exist_ok=True)
    for shape, folder in (("circle", PREV / "new/circle"), ("square", PREV / "new/square")):
        base = make_icon(MASTER, 64, shape)
        target = (WWW / "favicon.ico") if shape == SHAPE else (PREV / f"new/{shape}/favicon.ico")
        base.save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
        if shape != SHAPE:
            pass
    shutil.copy2(WWW / "favicon.ico", PREV / "new/circle/favicon.ico")
    print(f"  favicon.ico    16/32/48/64 多尺寸 ← master（旧文件实为 HTML，见校验）")


def write_android_icons():
    print("\n[3/5] 写 Android res 图标（传统 3 份 + 自适应 bg/fg）")
    for dpi, _, size in DPIS:
        src = PACK / f"android/mipmap-{dpi}/ic_launcher.png"
        im = make_icon(src, size, SHAPE)
        out = RES / f"mipmap-{dpi}"
        for name in ("ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"):
            im.save(out / name, optimize=True)
        PREV.joinpath(f"new/square/android/{dpi}").mkdir(parents=True, exist_ok=True)
        make_icon(src, size, "square").save(
            PREV / f"new/square/android/{dpi}/ic_launcher.png", optimize=True)
        PREV.joinpath(f"new/circle/android/{dpi}").mkdir(parents=True, exist_ok=True)
        im.save(PREV / f"new/circle/android/{dpi}/ic_launcher.png", optimize=True)
        print(f"  mipmap-{dpi:<8} {size}px ×3 份（launcher/round/foreground）")
    for dpi, size in ADAPTS:
        for kind, tag in (("background", "bg"), ("foreground", "fg")):
            src = PACK / f"android/adaptive/ic_launcher_{kind}_{dpi}.png"
            shutil.copy2(src, RES / f"mipmap-{dpi}/ic_launcher_adaptive_{tag}.png")
        print(f"  mipmap-{dpi:<8} 自适应 bg/fg {size}px（原样复制）")


def write_drawable_xml():
    print("\n[4/5] 改写自适应图标 drawable 引用 + values 颜色")
    (RES / "drawable/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<bitmap xmlns:android="http://schemas.android.com/apk/res/android"\n'
        '    android:src="@mipmap/ic_launcher_adaptive_bg"\n'
        '    android:gravity="fill" />\n', encoding="utf-8", newline="")
    (RES / "drawable/ic_launcher_foreground.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<bitmap xmlns:android="http://schemas.android.com/apk/res/android"\n'
        '    android:src="@mipmap/ic_launcher_adaptive_fg"\n'
        '    android:gravity="center" />\n', encoding="utf-8", newline="")
    (RES / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        '    <color name="ic_launcher_background">#D5432F</color>\n</resources>\n',
        encoding="utf-8", newline="")
    print("  drawable/ic_launcher_background.xml → @mipmap/ic_launcher_adaptive_bg (gravity=fill)")
    print("  drawable/ic_launcher_foreground.xml → @mipmap/ic_launcher_adaptive_fg (gravity=center)")
    print("  values/ic_launcher_background.xml   → #D5432F")


def show_result():
    print("\n[5/5] 落盘校验")
    for name in ("icon-512.png", "icon-192.png", "app-icon.png", "favicon.ico"):
        report_alpha(WWW / name, f"new www/{name}")
    report_alpha(RES / "mipmap-xxxhdpi/ic_launcher.png", "new res ic_launcher 192")
    report_alpha(RES / "mipmap-xxxhdpi/ic_launcher_adaptive_fg.png", "new adaptive fg 432")
    report_alpha(PREV / "old/www/icon-512.png", "OLD www/icon-512.png")


if __name__ == "__main__":
    backup_old()
    write_www_icons()
    write_android_icons()
    write_drawable_xml()
    show_result()
