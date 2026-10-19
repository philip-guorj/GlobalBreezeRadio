#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成「寰宇听风」推广二维码海报（主题色 · 1080×1404 比例 1200×1560）。

用法: python3 scripts/make_promo_qr.py
输出: promo/寰宇听风-推广二维码.png

设计要点:
  - 主题色取自 www/styles.css: --primary-dark #a02e1f / --primary #d5432f / --primary-light #e8897a
  - 二维码内容 https://globalbreezeradio.com，H 级纠错 + 圆角码点 + 圆角定位点
  - 白色圆角卡片托底，保证扫码识别率；四周文案: 电台也体检…/智能全球网络收音机/无广告…
"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import qrcode

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "promo")
OUT = os.path.join(OUT_DIR, "寰宇听风-推广二维码.png")

W, H = 1200, 1560
C_DARK = (160, 46, 31)     # --primary-dark
C_MAIN = (213, 67, 47)     # --primary
C_LIGHT = (232, 137, 122)  # --primary-light
WHITE = (255, 255, 255)

FONT = "/System/Library/Fonts/Hiragino Sans GB.ttc"
URL = "https://globalbreezeradio.com"


def font(size, bold=False):
    return ImageFont.truetype(FONT, size, index=2 if bold else 0)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient_bg(w, h):
    """135° 三色渐变 + 两处柔光。"""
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
    """低透明度同心圆（电台声波意象），放在四角。"""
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
    """圆角码点 + 圆角定位点。box = (x, y, size)。"""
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
            t = y / n
            color = lerp(fg_top, fg_bottom, t)
            px, py = x0 + x * cell, y0 + y * cell
            d.rounded_rectangle([px, py, px + cell - 0.4, py + cell - 0.4],
                                radius=cell * 0.18, fill=color)

    for fx, fy in finders:
        def rrect(cx, cy, span, radius, fill):
            px = x0 + cx * cell
            py = y0 + cy * cell
            d.rounded_rectangle([px, py, px + span * cell, py + span * cell],
                                radius=radius * cell, fill=fill)
        rrect(fx, fy, 7, 2.0, fg_top)                       # 外环
        rrect(fx + 1, fy + 1, 5, 1.4, (255, 255, 255))      # 白环
        rrect(fx + 2, fy + 2, 3, 0.9, fg_top)               # 中心点


def center_text(d, y, text, f, fill):
    bb = d.textbbox((0, 0), text, font=f)
    d.text(((W - (bb[2] - bb[0])) / 2, y), text, font=f, fill=fill)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    img = gradient_bg(W, H).convert("RGBA")
    draw_waves(img)
    d = ImageDraw.Draw(img)

    # ── 品牌区 ──
    icon = Image.open(os.path.join(ROOT, "www", "icon-512.png")).convert("RGBA").resize((132, 132), Image.LANCZOS)
    img.alpha_composite(icon, (int((W - 132) / 2), 86))

    center_text(d, 244, "寰宇听风", font(84, bold=True), WHITE)
    center_text(d, 358, "G L O B A L B R E E Z E R A D I O", font(24), (255, 236, 230))

    # ── 标签 pill ──
    tag = "智能全球网络收音机"
    f_tag = font(32, bold=True)
    bb = d.textbbox((0, 0), tag, font=f_tag)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    pw, ph = tw + 76, 66
    px, py = (W - pw) / 2, 412
    pill = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(pill).rounded_rectangle([px, py, px + pw, py + ph], radius=33,
                                           fill=(255, 255, 255, 46), outline=(255, 255, 255, 120), width=2)
    img.alpha_composite(pill)
    d.text(((W - tw) / 2, py + (ph - th) / 2 - bb[1]), tag, font=f_tag, fill=WHITE)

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
    draw_qr(img, URL, ((W - qr_size) / 2, cy + 56, qr_size), C_DARK, C_MAIN)

    center_text(d, cy + 56 + qr_size + 26, "globalbreezeradio.com", font(30, bold=True), C_DARK)
    center_text(d, cy + 56 + qr_size + 72, "扫码收听 · 免安装 · 无广告", font(22), (150, 120, 115))

    # ── 底部文案 ──
    center_text(d, 1392, "电台也体检，越听越舒服", font(46, bold=True), WHITE)
    center_text(d, 1466, "无广告，舒服听，更懂你。试试看", font(30), (255, 240, 236))

    img.convert("RGB").save(OUT, quality=95)
    print("saved", OUT)


if __name__ == "__main__":
    main()
