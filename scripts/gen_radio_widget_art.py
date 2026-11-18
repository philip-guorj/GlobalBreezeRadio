#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成桌面小部件素材（方案 C：背景图瘦身 + 比例化布局）。

历史（1611 之前）：整张 widget_radio_body.png 用 fitXY 拉伸，而 RemoteViews 的
TextView/图标用固定 dp margin 落位——用户把 widget 拖成接近正方形时，背景图
随格子自由拉伸、文字坐标不动，导致「台名跑出台名窗、切源标签压上喇叭」错位。

1612 起改为：机身底色用 shape drawable（拉伸无损），所有需要对齐的元素
（喇叭、三旋钮=底座+图标合一、台名窗、切源胶囊、品牌字）都做成独立素材，
由布局按 weight 比例落位 + fitCenter 保持纵横比——任意尺寸不错位、不变形。

素材清单（dp 基准）：
  · widget_speaker      96×96  左列喇叭（黑底横条网罩）
  · widget_knob_prev    36×36  左旋钮：底座 r13 + ‹ 图标合一
  · widget_knob_play    36×36  中旋钮：底座 r16 + ▶ 图标合一
  · widget_knob_pause   36×36  中旋钮：底座 r16 + ❚❚ 图标合一
  · widget_knob_next    36×36  右旋钮：底座 r13 + › 图标合一
  · widget_preview      250×180 组件选择器预览图（完整设计稿 + 示意文字）

机身渐变/描边、台名窗、切源胶囊为 res/drawable/*.xml shape，不在本脚本生成。
"""
import os
import math
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

DENS_SCALE = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}

# 配色：亮银主题（用户 1621 指定「颜色用亮银色」）
# 约束：亮银机身上白色文字/图标对比度不足 → 前景一律改深灰。
# 台名窗与换源胶囊保持深灰，使浅绿台名与白字仍有足够对比。
C_BODY_0 = (0xF2, 0xF3, 0xF6)   # 渐变起点：高光亮银
C_BODY_1 = (0xA8, 0xAD, 0xB8)   # 渐变终点：中银灰
C_OUTLINE = (0x6E, 0x72, 0x7C)  # 深灰描边
C_SPKR_RING = (0xC6, 0xCA, 0xD2)  # 喇叭外环：银
C_SPKR_INNER = (0x2A, 0x2D, 0x33)  # 喇叭内芯：深灰黑
C_SPKR_SLAT = (0xE8, 0xEA, 0xEF)   # 网罩横条：亮银
C_SPKR_HILITE = (0xFF, 0xFF, 0xFF)  # 喇叭高光
C_KNOB_FILL = (0xE2, 0xE5, 0xEB)   # 旋钮：亮银
C_KNOB_HILITE = (0xFF, 0xFF, 0xFF)  # 旋钮高光
C_ICON = (0x33, 0x36, 0x3D)        # 旋钮图标：深灰（亮银底上必须用深色）
C_ARROW = (0xF5, 0xF6, 0xF8)       # 胶囊箭头：近白（深灰底上必须用亮色）
C_BRAND = (0x33, 0x36, 0x3D)       # 品牌字：深灰

FONT_PATH = "/System/Library/Fonts/Hiragino Sans GB.ttc"


def font(size):
    try:
        return ImageFont.truetype(FONT_PATH, size)
    except Exception:
        return ImageFont.load_default()


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def diagonal_gradient(w, h, c0, c1):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            t = (x / float(w - 1) + y / float(h - 1)) / 2.0
            px[x, y] = lerp(c0, c1, t)
    return img


def center_text(d, xy, txt, fnt, fill):
    b = d.textbbox((0, 0), txt, font=fnt)
    w, h = b[2] - b[0], b[3] - b[1]
    d.text((xy[0] - w / 2, xy[1] - h / 2 - b[1]), txt, font=fnt, fill=fill)


# ---------------------------------------------------------------- 喇叭
def draw_speaker(px_size):
    """96dp 见方透明画布，喇叭圆心 (48,48) 外径 r46。"""
    S = px_size
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def sc(v):
        return v * S / 96.0

    cx = cy = S / 2.0
    r = sc(46)
    d.ellipse([cx - r, cy - r, cx + r, cy + r],
              fill=C_SPKR_RING + (255,), outline=C_OUTLINE + (255,), width=max(1, int(sc(3))))
    ir = sc(40)
    d.ellipse([cx - ir, cy - ir, cx + ir, cy + ir], fill=C_SPKR_INNER + (255,))
    # 横条网罩（横向百叶），逐条画并裁在圆内
    step = sc(6)
    y = cy - ir + step
    while y < cy + ir:
        half = int((ir * ir - (y - cy) ** 2) ** 0.5)
        d.line([(cx - half + sc(2), y), (cx + half - sc(2), y)],
               fill=C_SPKR_SLAT + (255,), width=max(1, int(sc(2))))
        y += step
    d.ellipse([cx - ir, cy - ir, cx + ir, cy + ir],
              outline=C_SPKR_HILITE + (180,), width=max(1, int(sc(2))))
    return img


# ---------------------------------------------------------------- 旋钮（底座+图标合一）
def _knob_glyph(d, kind, u, cx, cy):
    """在 36dp 基准（u=px/dp）上画白色图标本体。"""
    white = C_ICON + (255,)
    if kind == "play":
        d.polygon([(cx - 5.5 * u, cy - 7 * u), (cx + 7.5 * u, cy), (cx - 5.5 * u, cy + 7 * u)], fill=white)
    elif kind == "pause":
        d.rectangle([cx - 6 * u, cy - 7 * u, cx - 2.5 * u, cy + 7 * u], fill=white)
        d.rectangle([cx + 2.5 * u, cy - 7 * u, cx + 6 * u, cy + 7 * u], fill=white)
    elif kind == "prev":
        d.polygon([(cx + 6.5 * u, cy - 6.5 * u), (cx - 2 * u, cy), (cx + 6.5 * u, cy + 6.5 * u)], fill=white)
        d.rectangle([cx - 7 * u, cy - 6.5 * u, cx - 4.5 * u, cy + 6.5 * u], fill=white)
    elif kind == "next":
        d.polygon([(cx - 6.5 * u, cy - 6.5 * u), (cx + 2 * u, cy), (cx - 6.5 * u, cy + 6.5 * u)], fill=white)
        d.rectangle([cx + 4.5 * u, cy - 6.5 * u, cx + 7 * u, cy + 6.5 * u], fill=white)


def draw_arrow(px_size, direction="right"):
    """16dp 见方透明画布：白色箭头（换源胶囊两端用）。direction=left/right。"""
    S = px_size
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = S / 16.0
    w = C_ARROW + (255,)
    lw = max(2, int(round(2.4 * u)))
    if direction == "right":
        d.line([(4 * u, 3 * u), (10 * u, 8 * u)], fill=w, width=lw)
        d.line([(10 * u, 8 * u), (4 * u, 13 * u)], fill=w, width=lw)
    else:
        d.line([(11 * u, 3 * u), (5 * u, 8 * u)], fill=w, width=lw)
        d.line([(5 * u, 8 * u), (11 * u, 13 * u)], fill=w, width=lw)
    return img


def draw_knob(px_size, kind):
    """36dp 见方透明画布：play/pause 底座 r16，prev/next 底座 r13。"""
    S = px_size
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = S / 36.0
    cx = cy = S / 2.0
    r_dp = 16 if kind in ("play", "pause") else 13
    r = r_dp * u
    d.ellipse([cx - r, cy - r, cx + r, cy + r],
              fill=C_KNOB_FILL + (255,), outline=C_OUTLINE + (255,), width=max(1, int(2 * u)))
    d.arc([cx - r + 2 * u, cy - r + 2 * u, cx + r - 2 * u, cy + r - 2 * u],
          start=200, end=300, fill=C_KNOB_HILITE + (190,), width=max(1, int(2 * u)))
    _knob_glyph(d, kind, u, cx, cy)
    return img


# ---------------------------------------------------------------- 预览图（仅组件选择器用）
def draw_preview(scale):
    """250×110 dp（4×2）完整设计稿（含示意文字），供 launcher 组件选择器 previewImage。"""
    W, H = int(250 * scale), int(110 * scale)

    def sc(v):
        return v * W / 250.0

    img = diagonal_gradient(W, H, C_BODY_0, C_BODY_1).convert("RGBA")
    d = ImageDraw.Draw(img)
    m = sc(4)
    d.rounded_rectangle([m, m, W - m, H - m], radius=sc(14),
                        fill=None, outline=C_OUTLINE + (255,), width=int(sc(3)))
    # 内面板：不透明浅银（略暗于机身，形成凹陷感）。
    # 注意：不能用半透明 fill —— ImageDraw 在 RGBA 图上直接写像素、不做 alpha 混合，
    # 半透明黑会让该区域在转 RGB / launcher 显示时发黑。
    d.rounded_rectangle([sc(8), sc(8), sc(242), sc(102)], radius=sc(10),
                        fill=(0xDC, 0xE0, 0xE6, 255), outline=(0xFF, 0xFF, 0xFF, 255),
                        width=max(1, int(sc(1))))
    # 左喇叭（4×2 下约 62dp）
    sp_size = int(sc(62))
    sp = draw_speaker(sp_size).resize((sp_size, sp_size), Image.LANCZOS)
    img.paste(sp, (int(sc(8 + (74 - 62) / 2)), int(sc(9))), sp)
    center_text(d, (sc(45), sc(78)), "寰宇听风", font(int(sc(13))), C_BRAND + (245,))
    center_text(d, (sc(45), sc(92)), "GLOBAL BREEZE", font(int(sc(8))), (0x4A, 0x4E, 0x57, 220))
    # 台名窗
    d.rounded_rectangle([sc(88), sc(12), sc(242), sc(40)], radius=sc(5),
                        fill=(0x23, 0x26, 0x2B, 255), outline=C_OUTLINE + (255,), width=max(1, int(sc(2))))
    center_text(d, (sc(165), sc(26)), "寰宇听风电台", font(int(sc(14))), (0xB8, 0xF0, 0xC8, 255))
    # 三旋钮（cy≈56）
    for kx, kind in ((112, "prev"), (165, "play"), (218, "next")):
        k = draw_knob(int(sc(34)), kind)
        img.paste(k, (int(sc(kx - 17)), int(sc(56 - 17))), k)
    # 换源胶囊（含左右箭头）
    d.rounded_rectangle([sc(88), sc(74), sc(242), sc(102)], radius=sc(14),
                        fill=(0x4A, 0x4E, 0x57, 255), outline=C_OUTLINE + (255,), width=max(1, int(sc(2))))
    al = draw_arrow(int(sc(12)), "left"); img.paste(al, (int(sc(93)), int(sc(82))), al)
    ar = draw_arrow(int(sc(12)), "right"); img.paste(ar, (int(sc(225)), int(sc(82))), ar)
    center_text(d, (sc(165), sc(88)), "我的收藏", font(int(sc(15))), (0xFF, 0xF3, 0xE8, 255))
    return img


def main():
    outs = {"widget_speaker": (96, lambda s: draw_speaker(s)),
            "widget_knob_prev": (36, lambda s: draw_knob(s, "prev")),
            "widget_knob_play": (36, lambda s: draw_knob(s, "play")),
            "widget_knob_pause": (36, lambda s: draw_knob(s, "pause")),
            "widget_knob_next": (36, lambda s: draw_knob(s, "next")),
            "widget_arrow_next": (16, lambda s: draw_arrow(s, "right")),
            "widget_arrow_prev": (16, lambda s: draw_arrow(s, "left"))}
    for dens, k in DENS_SCALE.items():
        out_dir = os.path.join(RES, "drawable-" + dens)
        os.makedirs(out_dir, exist_ok=True)
        for name, (dp, fn) in outs.items():
            size = int(round(dp * k))
            path = os.path.join(out_dir, name + ".png")
            fn(size).save(path, "PNG", optimize=True)
            print("生成", path, size, "x", size)
        prev = draw_preview(k)
        ppath = os.path.join(out_dir, "widget_preview.png")
        prev.save(ppath, "PNG", optimize=True)
        print("生成", ppath, prev.size[0], "x", prev.size[1])


if __name__ == "__main__":
    main()
