#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""步骤4：生成 _tmp_icon_preview/preview.html（图标 / 闪屏 / 主题色 / 新旧对照）。

同时构建 old_theme/www（旧主题副本）用于并排对照。
注意：所有图片 URL 先算好再插入，不在 f-string 表达式里做路径转换
（Python < 3.12 的 f-string 不允许表达式内含反斜杠）。
"""
import shutil
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"d:/Working/Claw/radio-pwa")
PREV = ROOT / "_tmp_icon_preview"
OLDT = PREV / "old_theme/www"
PACK_REL = "../_tmp_icons/icons_full"

# —— 预先算好 URL（不含反斜杠）——
URL_OLD_ICON512 = "old/www/icon-512.png"
URL_NEW_ICON512 = "../www/icon-512.png"
URL_SQ_ICON512 = "new/square/icon-512.png"
URL_CY_ICON512 = PACK_REL + "/青色/web/icon_512x512.png"
URL_OLD_AND = "old/android/mipmap-xxxhdpi/ic_launcher.png"
URL_NEW_AND = "../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png"
URL_AD_BG = PACK_REL + "/品牌蓝加亮/android/adaptive/ic_launcher_background_xxxhdpi.png"
URL_AD_FG = PACK_REL + "/品牌蓝加亮/android/adaptive/ic_launcher_foreground_xxxhdpi.png"
URL_SP_B_PORT = "new/splash/B/port.png"
URL_SP_B_LAND = "new/splash/B/land.png"
URL_SP_A_PORT = "new/splash/A/port.png"
URL_SP_A_LAND = "new/splash/A/land.png"
URL_SP_OLD_NATIVE = "new/splash/old/port_native.png"
URL_SP_OLD_STRETCH = "new/splash/old/port_stretched.png"
URL_SIZES = [("../www/icon-48.png", 48), ("../www/icon-72.png", 72), ("../www/icon-96.png", 96),
             ("../www/icon-144.png", 144), ("../www/icon-192.png", 192), ("../www/app-icon.png", 96)]

CSS = """
:root{--bg:#12141a;--panel:#1b1e26;--line:#2b2f3a;--tx:#e6e8ee;--mut:#98a0b0;--acc:#2ec4b6}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--tx);
 font:14px/1.6 -apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:28px 20px 80px}
h1{font-size:24px;margin:0 0 6px}
h2{font-size:17px;margin:38px 0 14px;padding-left:10px;border-left:3px solid var(--acc)}
h3{font-size:14px;margin:22px 0 10px;color:#98a0b0}
.sub{color:var(--mut);margin:0 0 8px}
.note{background:#1d2430;border:1px solid #2d3a4a;border-radius:10px;padding:12px 14px;color:#b9c6d6;font-size:13px}
.grid{display:flex;flex-wrap:wrap;gap:22px;align-items:flex-start}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
.cap{color:var(--mut);font-size:12px;margin-top:9px;text-align:center}
.badge{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;background:#26303d;color:#9fb2c6;margin-left:6px}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border-bottom:1px solid var(--line);padding:8px 10px;text-align:left}
th{color:var(--mut);font-weight:600}
.chip{display:inline-block;width:16px;height:16px;border-radius:4px;vertical-align:-3px;margin-right:6px;border:1px solid #0004}
code{background:#0e1015;border:1px solid var(--line);border-radius:5px;padding:1px 5px;font-size:12px}
.mock{width:236px;border-radius:14px;overflow:hidden;border:1px solid var(--line)}
.mhead{padding:12px 14px;color:#fff;font-weight:600;font-size:13px}
.mrow{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#161922;border-top:1px solid #232733}
.mdot{width:34px;height:34px;border-radius:50%;flex:0 0 34px}
.mname{font-size:12.5px;font-weight:600}
.mmeta{font-size:11px;color:var(--mut)}
.mplay{margin-left:auto;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:12px}
.mtagrow{display:flex;gap:6px;padding:10px 14px;background:#161922;border-top:1px solid #232733;flex-wrap:wrap}
.mtag{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid transparent}
.pair{display:flex;gap:16px;flex-wrap:wrap}
iframe{border:1px solid var(--line);border-radius:14px;background:#fff}
"""

HEX_ROWS = [
    ("#4b7fb3", "#d5432f", "主色 primary", "页面主色 / 渐变起点 / 阴影 / 图标描边"),
    ("#2d4c6b", "#a02e1f", "主色·深 primary-dark", "顶栏渐变起点、深色底"),
    ("#90b0d0", "#e8897a", "主色·浅 primary-light", "渐变终点、浅色描边"),
    ("#b1c7de", "#f5cbc3", "主色·最浅", "极浅底、分隔"),
    ("#60a5fa", "#f0764f", "强调 accent", "激活态、播放条、链接、进度高亮"),
    ("#3b82f6", "#e2563f", "强调·深", "选中态、focus 环、按钮"),
    ("#0d3060", "#a02e1f", "深品牌 navy", "卡片激活文字/底色"),
    ("#1e3a5f", "#7a1f12", "录音态深底", "播放页录音按钮底"),
    ("#0b2a63", "#a02e1f", "PWA 主题色", "manifest theme/background_color"),
    ("#7eb8e0", "#f0a08f", "注册页链接", "station-register 链接/强调"),
    ("#667eea / #764ba2", "#e2563f / #a02e1f", "歌单 Hero 渐变", "播放页歌单头图渐变"),
]

KEEP_ROWS = [
    ("#1c5ea6 / #8ec4ff / #274bd4", "HQ · 无损音质徽章", "音质语义色，与品牌色区分更易辨识"),
    ("#64748b / #94a3b8 / #334155", "中性灰（次要文字、边框）", "非品牌色，保持中性"),
    ("#0f172a / #1b1f27 / #040a1c", "深色底板", "近黑中性底，避免整屏泛红"),
    ("分类瓷片调色板", "category-tiles 分类专属色", "多色体系，不属于品牌蓝"),
]


def build_old_theme():
    if OLDT.exists():
        shutil.rmtree(OLDT)
    shutil.copytree(ROOT / "www", OLDT)
    n = 0
    src = PREV / "old/www"
    for f in sorted(src.rglob("*")):
        if f.is_file():
            dst = OLDT / f.relative_to(src)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, dst)
            n += 1
    return n


def img(src, w=None, extra=""):
    style = "width:%dpx;" % w if w else ""
    return '<img src="%s" style="%s%s">' % (src, style, extra)


def img_sizes():
    return "".join(img(u, w) for u, w in URL_SIZES)


def table(rows, head):
    tr = ""
    for a, b, c, d in rows:
        tr += (
            "<tr><td><span class='chip' style='background:%s'></span><code>%s</code></td>"
            "<td><span class='chip' style='background:%s'></span><code>%s</code></td>"
            "<td>%s</td><td style='color:#98a0b0'>%s</td></tr>" % (a, a, b, b, c, d))
    return ("<table><tr><th style='width:210px'>%s</th><th style='width:210px'>%s</th>"
            "<th style='width:170px'>%s</th><th>%s</th></tr>%s</table>" % (head[0], head[1], head[2], head[3], tr))


def mock(old):
    P = "#4b7fb3" if old else "#d5432f"
    A = "#60a5fa" if old else "#f0764f"
    PD = "#2d4c6b" if old else "#a02e1f"
    PL = "#90b0d0" if old else "#e8897a"
    return """<div class="mock">
 <div class="mhead" style="background:linear-gradient(135deg,%(pd)s 0%%,%(p)s 40%%,%(pl)s 100%%)">寰宇听风</div>
 <div class="mrow"><div class="mdot" style="background:%(p)s"></div>
   <div><div class="mname">正在播放</div><div class="mmeta" style="color:%(a)s">128 kbps · 延迟 240ms</div></div>
   <div class="mplay" style="background:%(a)s">❚❚</div></div>
 <div class="mtagrow">
   <span class="mtag" style="background:%(p)s">中国</span>
   <span class="mtag" style="border-color:%(p)s;color:%(p)s">音乐</span>
   <span class="mtag" style="background:%(a)s">HQ</span>
   <span class="mtag" style="border-color:#334155;color:#94a3b8">收藏</span>
 </div></div>""" % {"p": P, "a": A, "pd": PD, "pl": PL}


def main():
    n = build_old_theme()
    print("old_theme/www 构建完成，覆盖旧文件 %d 个" % n)

    keep_rows = "".join(
        "<tr><td><code>%s</code></td><td>%s</td><td style='color:#98a0b0'>%s</td></tr>" % r
        for r in KEEP_ROWS)

    H = []
    H.append('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">')
    H.append('<title>寰宇听风 · 图标/闪屏/主题色 本地预览</title><style>' + CSS + '</style></head><body><div class="wrap">')
    H.append('<h1>寰宇听风 · 本地预览（未部署）</h1>')
    H.append('<p class="sub">图标套装「品牌蓝加亮」· 闪屏重做 · 主题色 品牌蓝 → 品牌红</p>')
    H.append('<div class="note">本页仅用于本地核对，<b>尚未上传服务器</b>。图标与主题色可走热更；'
             '<b>闪屏属于 Android 原生资源，需重新构建 APK 才生效</b>。</div>')

    H.append('<h2>1. 应用图标</h2><div class="grid">')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">旧（品牌蓝）</div>'
             + img(URL_OLD_ICON512, 120) + '<div class="cap">512 · 原几何</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">新（品牌红渐变，已采用）'
             '<span class="badge">品牌蓝加亮</span></div>' + img(URL_NEW_ICON512, 120)
             + '<div class="cap">512 · 圆形遮罩（与现有几何一致）</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">新 · 方形版（备选）</div>'
             + img(URL_SQ_ICON512, 120) + '<div class="cap">512 · 不做遮罩</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">新 · 青色点缀版（备选）</div>'
             + img(URL_CY_ICON512, 120) + '<div class="cap">右上点缀色为青而非蓝</div></div>')
    H.append('</div>')

    H.append('<div class="grid" style="margin-top:18px">')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">新 · 多尺寸（实际使用）</div>'
             '<div style="display:flex;gap:14px;align-items:flex-end">' + img_sizes() + '</div>'
             '<div class="cap">icon-48 / 72 / 96 / 144 / 192 / app-icon(192，应用内 logo)</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">Android 启动图标</div>'
             '<div style="display:flex;gap:14px;align-items:center">'
             '<div>' + img(URL_OLD_AND, 96) + '<div class="cap">旧</div></div>'
             '<div>' + img(URL_NEW_AND, 96) + '<div class="cap">新·传统</div></div>'
             '<div>' + img(URL_AD_BG, 96) + '<div class="cap">新·自适应底</div></div>'
             '<div>' + img(URL_AD_FG, 96) + '<div class="cap">新·自适应前</div></div>'
             '</div><div class="cap" style="text-align:left">顺带修复：favicon.ico 旧文件实为 HTML（125KB），'
             '已重建为真 ICO（16/32/48/64）</div></div>')
    H.append('</div>')

    H.append('<h2>2. 闪屏重做</h2>')
    H.append('<div class="note">旧做法：<code>splash.png</code> 按 dpi 出图，Android 把窗口背景位图拉满屏幕 → 图形被拉成椭圆。'
             '新做法：<code>splash.xml</code>（layer-list）= 渐变底 + <b>按 dp 定尺寸的居中图形（bitmap gravity=center，不缩放）</b>，'
             '任何屏幕比例都不变形，背景永远铺满。</div>')
    H.append('<div class="pair" style="margin-top:16px">')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">方案 B（已采用）：品牌渐变底 + 白图形</div>'
             '<div class="pair">' + img(URL_SP_B_PORT, 210) + img(URL_SP_B_LAND, 360) + '</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">方案 A（备选）：浅暖白底 + 圆形图标</div>'
             '<div class="pair">' + img(URL_SP_A_PORT, 210) + img(URL_SP_A_LAND, 360) + '</div></div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">旧闪屏：原图比例 vs 拉满现代屏幕</div>'
             '<div class="pair">' + img(URL_SP_OLD_NATIVE, 210) + img(URL_SP_OLD_STRETCH, 210) + '</div>'
             '<div class="cap">右图即旧方案在 1080×2340 屏上的实际效果（图形被拉长）</div></div>')
    H.append('</div>')

    H.append('<h2>3. 主题色对照</h2>')
    H.append(table(HEX_ROWS, ("旧色", "新色", "语义", "使用位置")))
    H.append('<h3>保持不变（有意保留）</h3>')
    H.append('<table><tr><th style="width:290px">色值</th><th style="width:250px">说明</th><th>理由</th></tr>'
             + keep_rows + '</table>')
    H.append('<div class="grid" style="margin-top:18px">')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">旧主题 UI</div>' + mock(True) + '</div>')
    H.append('<div class="card"><div class="cap" style="margin:0 0 10px">新主题 UI</div>' + mock(False) + '</div>')
    H.append('</div>')

    H.append('<h2>4. 真实 App 对照（左：旧主题，右：新主题）</h2>')
    H.append('<p class="sub">旧侧是改动前的本地副本；个别未备份文件可能仍带新色，属正常（仅颜色对照用）。</p>')
    H.append('<div class="pair">'
             '<div><div class="cap" style="margin:0 0 8px">旧主题</div>'
             '<iframe src="old_theme/www/index.html" width="390" height="760"></iframe></div>'
             '<div><div class="cap" style="margin:0 0 8px">新主题</div>'
             '<iframe src="../www/index.html" width="390" height="760"></iframe></div>'
             '</div>')
    H.append('<p class="sub" style="margin-top:10px">窗口太窄时可直接打开：'
             '<a style="color:#2ec4b6" href="old_theme/www/index.html" target="_blank">旧主题</a> · '
             '<a style="color:#2ec4b6" href="../www/index.html" target="_blank">新主题</a></p>')
    H.append('</div></body></html>')

    out = PREV / "preview.html"
    out.write_text("\n".join(H), encoding="utf-8", newline="")
    print("written %s (%d bytes)" % (out, out.stat().st_size))


if __name__ == "__main__":
    main()
