#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""步骤2：重做 Android 闪屏（自包含，不依赖 tmp_icon_lib）。

设计：
  方案 B（默认）：品牌渐变底 + 居中白色图形（图形按 dp 定尺寸，绝不拉伸）
  方案 A        ：浅暖白底 + 居中圆形图标
实现：
  res/drawable/splash.xml                    layer-list（底 + bitmap gravity=center）
  res/drawable-{mdpi..xxxhdpi}/splash_logo.png
  删除旧 res/**/splash.png（与 splash.xml 同名，必须移除否则资源冲突）
预览：
  _tmp_icon_preview/new/splash/{A,B}/{port,land}.png   按 1080x2340 屏幕等比渲染
用法： python scripts/tmp_splash_gen.py [A|B] [--preview-only]
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
RES = ROOT / "android/app/src/main/res"
PACK = ROOT / "_tmp_icons/icons_full/品牌蓝加亮"
PREV = ROOT / "_tmp_icon_preview"
LOGOUT = PREV / "new/splash"

C_TL = (0xD6, 0x42, 0x3B)      # 图标渐变左上
C_BR = (0xD1, 0x40, 0x29)      # 图标渐变右下
C_SOFT_BG = "#FFF7F5"          # 方案 A 底色

DPIS = [("mdpi", 1.0), ("hdpi", 1.5), ("xhdpi", 2.0), ("xxhdpi", 3.0), ("xxxhdpi", 4.0)]
GLYPH_DP = 140                 # 方案 B 图形高度（dp）
ICON_DP = 128                  # 方案 A 图标直径（dp）

XML_B = """<?xml version="1.0" encoding="utf-8"?>
<!-- 品牌闪屏：品牌渐变底 + 居中图形（图形按 dpi 定尺寸，不做拉伸） -->
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <gradient
                android:angle="315"
                android:endColor="#D14029"
                android:startColor="#D6423B"
                android:type="linear" />
        </shape>
    </item>
    <item>
        <bitmap
            android:gravity="center"
            android:src="@drawable/splash_logo" />
    </item>
</layer-list>
"""

XML_A = """<?xml version="1.0" encoding="utf-8"?>
<!-- 品牌闪屏：浅暖白底 + 居中圆形图标 -->
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <solid android:color="#FFF7F5" />
        </shape>
    </item>
    <item>
        <bitmap
            android:gravity="center"
            android:src="@drawable/splash_logo" />
    </item>
</layer-list>
"""


def find_master():
    for cand in sorted((PACK / "ios").glob("icon_1024*.png")):
        return cand
    for cand in sorted((PACK / "web").glob("icon_512*.png")):
        return cand
    raise SystemExit("找不到 1024/512 母版图标")


def glyph_image():
    """自适应前景裁到 alpha 外框 —— 即纯图形（透明底）。"""
    src = PACK / "android/adaptive/ic_launcher_foreground_xxxhdpi.png"
    im = Image.open(src).convert("RGBA")
    return im.crop(im.getchannel("A").getbbox())


def circle_icon(size, master):
    ss = 4
    im = Image.open(master).convert("RGBA")
    big = im.resize((size * ss, size * ss), Image.LANCZOS)
    mask = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * ss - 1, size * ss - 1), fill=255)
    out = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    out.paste(big, (0, 0), mask)
    return out.resize((size, size), Image.LANCZOS)


def logo_for(variant, scale, master):
    if variant == "B":
        g = glyph_image()
        w, h = g.size
        th = max(1, round(GLYPH_DP * scale))
        tw = max(1, round(w * th / h))
        return g.resize((tw, th), Image.LANCZOS)
    return circle_icon(max(1, round(ICON_DP * scale)), master)


def gradient(w, h):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            t = (x / max(1, w - 1) + y / max(1, h - 1)) / 2
            px[x, y] = tuple(round(c1 + (c2 - c1) * t) for c1, c2 in zip(C_TL, C_BR))
    return img


def mockup(variant, land, master, out_path):
    """按 1080x2340（xxhdpi≈3x）等比渲染手机画面。"""
    sw, sh = (2340, 1080) if land else (1080, 2340)
    k = 0.375
    W, H = round(sw * k), round(sh * k)
    if variant == "B":
        base = gradient(W, H).convert("RGBA")
    else:
        base = Image.new("RGBA", (W, H), (255, 247, 245, 255))
    logo = logo_for(variant, 3.0 * k, master)
    base.alpha_composite(logo, ((W - logo.width) // 2, (H - logo.height) // 2))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    base.convert("RGB").save(out_path)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    variant = (args[0].upper() if args else "B")
    if variant not in ("A", "B"):
        raise SystemExit("variant 只能是 A 或 B")
    preview_only = "--preview-only" in sys.argv
    master = find_master()

    if not preview_only:
        print(f"[1/3] 写 splash_logo.png（方案 {variant}，{len(DPIS)} 个 dpi）")
        for dpi, scale in DPIS:
            logo = logo_for(variant, scale, master)
            d = RES / f"drawable-{dpi}"
            d.mkdir(parents=True, exist_ok=True)
            logo.save(d / "splash_logo.png")
            print(f"  drawable-{dpi:<8} {logo.size[0]}x{logo.size[1]}")

        print("[2/3] 写 drawable/splash.xml")
        (RES / "drawable/splash.xml").write_text(
            XML_B if variant == "B" else XML_A, encoding="utf-8", newline="")

        print("[3/3] 删除旧 splash.png（与 splash.xml 同名会冲突）")
        old = sorted(RES.rglob("splash.png"))
        for f in old:
            f.unlink()
            print(f"  removed {f.relative_to(RES)}")
        print(f"  共删除 {len(old)} 个")

    print("[preview] 渲染方案 A/B 手机画面（竖屏 + 横屏）")
    for v in ("A", "B"):
        mockup(v, False, master, LOGOUT / v / "port.png")
        mockup(v, True, master, LOGOUT / v / "land.png")
    # 旧闪屏：原样 + 拉伸到现代手机比例（用于对比变形问题）
    old_png = PREV / "old/android/drawable-port-xxxhdpi/splash.png"
    if old_png.exists():
        oi = Image.open(old_png).convert("RGB")
        (LOGOUT / "old").mkdir(parents=True, exist_ok=True)
        oi.resize((round(1080 * .375), round(2340 * .375)), Image.LANCZOS).save(
            LOGOUT / "old/port_stretched.png")
        oi.resize((round(1080 * .375 * oi.width / oi.height), round(2340 * .375)),
                  Image.LANCZOS).save(LOGOUT / "old/port_native.png")
    print("done")


if __name__ == "__main__":
    main()
