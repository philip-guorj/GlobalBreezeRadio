#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成「寰宇听风」APK 下载二维码海报（红主题 · 1200×1560，复刻 promo/推广二维码风格）。

用途：每次发布生产 APK 后运行，产出一个编码「APK 下载直链」的二维码海报。

用法:
    python3 scripts/make_apk_qr.py                 # 用当前 version.properties 的版本号
    python3 scripts/make_apk_qr.py 6.14.23 1232    # 手动指定版本名 / versionCode
    python3 scripts/make_apk_qr.py --generic        # 长期通用版：链接不带 ?v=，海报不标版本

输出:
    默认:  promo/寰宇听风-APK下载二维码-<versionName>.png   内容: .../breezeradio.apk?v=<code>
    通用:  promo/寰宇听风-APK下载二维码-通用.png            内容: .../breezeradio.apk（永远取到最新生产 APK）
"""
import os
import re
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import qrcode

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "promo")
APK_DOMAIN = "https://breezeradio.com.cn"
APK_BASENAME = "breezeradio.apk"

W, H = 1200, 1560
C_DARK = (160, 46, 31)     # --primary-dark
C_MAIN = (213, 67, 47)     # --primary
C_LIGHT = (232, 137, 122)  # --primary-light
WHITE = (255, 255, 255)
FONT = "/System/Library/Fonts/Hiragino Sans GB.ttc"


def font(size, bold=False):
    return ImageFont.truetype(FONT, size, index=2 if bold else 0)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient_bg(w, h):
    bg = Image.new("RGB", (w, h))
    px = bg.load()
    for y in range(h):
        for x in range(0, w, 2):
            t = (x / w * 0.55 + y / h * 0.45)
            if t < 0.5:
                c = lerp(C_DARK, C_MAIN, t / 0.5)
            else:
                c = lerp(C_MAIN, C_LIGHT, (t - 0.5) / 0.5)
            px[x, y] = c
            if x + 1 < w:
                px[x + 1, y] = c
    glow = Image.new("L", (w, h), 0)
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-w * 0.35, -h * 0.25, w * 0.75, h * 0.35], fill=70)
    gd.ellipse([w * 0.45, h * 0.7, w * 1.35, h * 1.25], fill=46)
    glow = glow.filter(ImageFilter.GaussianBlur(160))
    bg = Image.composite(Image.new("RGB", (w, h), (255, 200, 180)), bg, glow)
    return bg


def draw_waves(img):
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for cx, cy, alpha in [(W * 0.98, H * 0.06, 16), (W * 0.02, H * 0.96, 14)]:
        for r in range(120, 620, 52):
            d.arc([cx - r, cy - r, cx + r, cy + r], 0, 360,
                  fill=(255, 255, 255, alpha), width=3)
    img.alpha_composite(layer)


def qr_matrix(text):
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_H, box_size=1, border=0)
    qr.add_data(text)
    qr.make(fit=True)
    return qr.get_matrix()


def draw_qr(img, text, box, fg_top, fg_bottom):
    m = qr_matrix(text)
    n = len(m)
    x0, y0, size = box
    cell = size / n
    d = ImageDraw.Draw(img)
    finders = [(0, 0), (0, n - 7), (n - 7, 0)]
    finder_cells = set()
    for fx, fy in finders:
        for dy in range(-1, 8):
            for dx in range(-1, 8):
                finder_cells.add((fx + dx, fy + dy))
    for y in range(n):
        for x in range(n):
            if not m[y][x] or (x, y) in finder_cells:
                continue
            color = lerp(fg_top, fg_bottom, y / n)
            px, py = x0 + x * cell, y0 + y * cell
            d.rounded_rectangle([px, py, px + cell - 0.4, py + cell - 0.4],
                                radius=cell * 0.18, fill=color)
    for fx, fy in finders:
        def rrect(cx, cy, span, radius, fill):
            px = x0 + cx * cell
            py = y0 + cy * cell
            d.rounded_rectangle([px, py, px + span * cell, py + span * cell],
                                radius=radius * cell, fill=fill)
        rrect(fx, fy, 7, 2.0, fg_top)
        rrect(fx + 1, fy + 1, 5, 1.4, (255, 255, 255))
        rrect(fx + 2, fy + 2, 3, 0.9, fg_top)


def center_text(d, y, text, f, fill):
    bb = d.textbbox((0, 0), text, font=f)
    d.text(((W - (bb[2] - bb[0])) / 2, y), text, font=f, fill=fill)


def read_version():
    vp = os.path.join(ROOT, "android", "version.properties")
    vn = vc = None
    with open(vp, encoding="utf-8") as fh:
        for line in fh:
            m = re.match(r"versionName\s*=\s*(\S+)", line.strip())
            if m:
                vn = m.group(1)
            m = re.match(r"versionCode\s*=\s*(\S+)", line.strip())
            if m:
                vc = m.group(1)
    if not vn or not vc:
        raise SystemExit("❌ 读不到 android/version.properties 的版本号")
    return vn, vc


def main():
    args = list(sys.argv[1:])
    generic = False
    if args and args[0] == "--generic":
        generic = True
        args = args[1:]
    if len(args) >= 2:
        vn, vc = args[0], args[1]
    else:
        vn, vc = read_version()
    if generic:
        # 长期通用链接：不带 ?v= 版本号 —— 服务端 /breezeradio.apk 是单文件覆盖式
        # 存放（publish_apk.py 每次覆盖同一文件 + no-store 头），扫码永远拿到最新生产包
        url = f"{APK_DOMAIN}/{APK_BASENAME}"
        version_line = "安卓 App 下载 · 最新版"
        out_name = "寰宇听风-APK下载二维码-通用.png"
    else:
        url = f"{APK_DOMAIN}/{APK_BASENAME}?v={vc}"
        version_line = f"安卓 App 下载 · v{vn}"
        out_name = f"寰宇听风-APK下载二维码-{vn}.png"

    os.makedirs(OUT_DIR, exist_ok=True)
    img = gradient_bg(W, H).convert("RGBA")
    draw_waves(img)
    d = ImageDraw.Draw(img)

    # ── 品牌区 ──
    icon = Image.open(os.path.join(ROOT, "www", "icon-512.png")).convert("RGBA").resize((132, 132), Image.LANCZOS)
    img.alpha_composite(icon, (int((W - 132) / 2), 86))
    center_text(d, 244, "寰宇听风", font(84, bold=True), WHITE)
    center_text(d, 358, "G L O B A L B R E E Z E R A D I O", font(24), (255, 236, 230))
    center_text(d, 404, version_line, font(46, bold=True), WHITE)

    # ── 二维码卡片 ──
    card_w, card_h = 860, 800
    cx, cy = (W - card_w) / 2, 540
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [cx + 6, cy + 18, cx + card_w + 6, cy + card_h + 18], radius=48, fill=(60, 10, 5, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(28))
    img.alpha_composite(shadow)
    card = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(card).rounded_rectangle([cx, cy, cx + card_w, cy + card_h], radius=48, fill=WHITE)
    img.alpha_composite(card)

    qr_size = 640
    draw_qr(img, url, ((W - qr_size) / 2, cy + 56, qr_size), C_DARK, C_MAIN)
    # 下方直接显示二维码编码的完整链接（通用版=不带 ?v= 的长期链接；版本版=带 ?v= 的锁定链接）
    center_text(d, cy + 56 + qr_size + 26, url, font(30, bold=True), C_DARK)
    center_text(d, cy + 56 + qr_size + 72, "扫码下载 · 无广告 · 全球电台", font(22), (150, 120, 115))

    # ── 底部文案 ──
    center_text(d, 1392, "电台也体检，越听越舒服", font(46, bold=True), WHITE)
    center_text(d, 1466, "无广告，舒服听，更懂你", font(30), (255, 240, 236))

    out = os.path.join(OUT_DIR, out_name)
    img.convert("RGB").save(out, quality=95)
    print(f"二维码内容: {url}")
    print(f"saved {out}")
    return out


if __name__ == "__main__":
    main()
