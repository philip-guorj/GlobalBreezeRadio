# -*- coding: utf-8 -*-
import subprocess

def git(*args):
    r = subprocess.run(['git', '--no-pager'] + list(args), capture_output=True, text=True, encoding='utf-8', errors='replace')
    return r.stdout

print("=== radioAutoPlay 历史 ===")
print(git('log', '--oneline', '-S', 'radioAutoPlay', '--', 'www/'))
print("=== index.html 中 settingsAutoPlay/自动播放 历史 ===")
print(git('log', '--oneline', '-S', 'settingsAutoPlay', '--', 'www/index.html'))
print("=== 我的页面自动播放开关历史（搜 mine page 卡片）===")
print(git('log', '--oneline', '-S', '自动播放', '--', 'www/index.html'))
