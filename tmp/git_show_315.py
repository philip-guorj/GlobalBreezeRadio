# -*- coding: utf-8 -*-
import subprocess

def git(*args):
    r = subprocess.run(['git', '--no-pager'] + list(args), capture_output=True, text=True, encoding='utf-8', errors='replace')
    return r.stdout

# v3.15.1 的 index.html 我的页面区域（pageMine 附近 100 行）
out = git('show', '5b0defa:www/index.html')
lines = out.splitlines()
for i, ln in enumerate(lines):
    if 'pageMine' in ln:
        start = max(0, i - 2)
        end = min(len(lines), i + 60)
        print(f"--- pageMine 位置 line {i+1} ---")
        for j in range(start, end):
            print(f"{j+1}: {lines[j]}")
        break

print("\n=== v3.15.1 中 settingsAutoPlay 相关行 ===")
for i, ln in enumerate(lines):
    if 'settingsAutoPlay' in ln or 'radioAutoPlay' in ln:
        print(f"{i+1}: {ln}")
