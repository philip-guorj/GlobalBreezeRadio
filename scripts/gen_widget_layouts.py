#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_widget_layouts.py — 由 radio_widget.xml 生成三份主题布局（widget_layout4_silver / orange / dark）。

版本代号规则：每次布局**新增控件**（改动 XML 结构）必须升一代资源名（3→4→5…），
不能原地覆盖。原因：AppWidgetHostView 按 layoutId 判断要不要重新 inflate，
同名时 launcher 复用旧 View 树，新控件的 findViewById 返回 null → apply 抛异常
→ 桌面显示「载入窗口小部件时出现问题」。仅改颜色/字号等属性可沿用同一代。
本代（4）新增：widget_eq 正在播放均衡器标识。

背景（务必先读再改布局）：
    Android 的 AppWidgetHostView.updateAppWidget() 会比较 RemoteViews 的 layoutId，
    **layoutId 相同就复用 launcher 里已有的 View 树**，只 apply actions（不重新 inflate）。
    1622 把布局根从 LinearLayout 改成 FrameLayout + ImageView 背景，但 layout 资源 id
    仍是 0x7f0d003d —— 桌面上 1620 时代 inflate 的旧树里没有 widget_body_img，
    新代码 setImageViewResource(R.id.widget_body_img, ...) 生成的 action 在 launcher
    里 findViewById 返回 null → 整棵 RemoteViews apply 抛异常（App 侧 catch 不到）
    → 表现为「能添加小组件但换不了配色」。

    解法：每个主题一份独立布局（不同资源 id）。切换主题时 layoutId 变化，launcher
    必须重新 inflate —— 换色生效，且旧的 LinearLayout 实例也会借此自动重生，
    无需用户删掉重拖。

用法：
    改完 radio_widget.xml（silver 版，作为模板）后运行
        python3 scripts/gen_widget_layouts.py
    会覆盖 res/layout/widget_layout3_{silver,orange,dark}.xml。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'android/app/src/main/res/layout/radio_widget.xml')
OUT_DIR = os.path.dirname(SRC)

THEMES = {
    # 1668：时钟/倒计时区改白色（三主题统一 #FFFFFF），字号 11→13sp
    'silver': dict(body='widget_body_bg_silver', name='widget_name_box_bg_silver',
                   src='widget_src_box_bg_silver', cn='#33363D', en='#4A4E57', time='#FFFFFF'),
    'orange': dict(body='widget_body_bg_orange', name='widget_name_box_bg_orange',
                   src='widget_src_box_bg_orange', cn='#FFF3E8', en='#F0DDD2', time='#FFFFFF'),
    'dark': dict(body='widget_body_bg_dark', name='widget_name_box_bg_dark',
                 src='widget_src_box_bg_dark', cn='#E8EAEF', en='#A8ADB8', time='#FFFFFF'),
}

HEADER = (
    '<!-- 小组件布局·{theme} 主题。由 scripts/gen_widget_layouts.py 从 radio_widget.xml 生成，勿手改。\n'
    '     每个主题独立 layout 资源 id：主题切换时 layoutId 变化会强制 launcher 重新 inflate，\n'
    '     从而绕开「同 layoutId 复用旧视图树 → findViewById 拿到 null → apply 失败」。 -->\n'
)


def main():
    with open(SRC, encoding='utf-8') as f:
        base = f.read()

    if 'widget_body_bg_silver' not in base:
        raise SystemExit('模板 radio_widget.xml 未指向 silver 主题，请先确认')

    for theme, c in THEMES.items():
        s = base
        s = s.replace('android:src="@drawable/widget_body_bg_silver"',
                      'android:src="@drawable/%s"' % c['body'])
        s = s.replace('android:src="@drawable/widget_name_box_bg_silver"',
                      'android:src="@drawable/%s"' % c['name'])
        s = s.replace('android:src="@drawable/widget_src_box_bg_silver"',
                      'android:src="@drawable/%s"' % c['src'])
        s = s.replace('android:textColor="#33363D"', 'android:textColor="%s"' % c['cn'])
        s = s.replace('android:textColor="#4A4E57"', 'android:textColor="%s"' % c['en'])
        # 1667：widget_time（台名行右端时钟/倒计时区）字色按主题，模板基色 #5A5E68 现两处
        # （1673 双时钟叠放：widget_time_sys + widget_time 各一处），全部替换
        s = s.replace('android:textColor="#5A5E68"', 'android:textColor="%s"' % c['time'])
        s = re.sub(r'^<FrameLayout', HEADER.format(theme=theme) + '<FrameLayout', s, count=1)

        out = os.path.join(OUT_DIR, 'widget_layout4_%s.xml' % theme)
        with open(out, 'w', encoding='utf-8') as f:
            f.write(s)
        print('  生成 layout/widget_layout4_%s.xml' % theme)

    print('\n提醒：Provider 的 updateOne 按主题选布局，须与 THEMES 的 key 保持一致。')


if __name__ == '__main__':
    main()
