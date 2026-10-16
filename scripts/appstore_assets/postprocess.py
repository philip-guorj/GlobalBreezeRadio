#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""App Store 素材合规后处理与自检。

Apple 官方要求（developer.apple.com Screenshot specifications）：
  - 格式 PNG / JPG，且**不能包含 alpha 通道或透明像素**
单尺寸上限 <=10 张，随 Video/Preview 另有规格。

本脚本做两件事：
  1. 去掉 alpha 通道（若有），统一转为不透明 RGB
  2. 校验每张图的实际像素尺寸与文件名一致，输出汇总
"""
import os
import re
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.abspath(__file__))          # .../scripts/appstore_assets
ROOT = os.path.dirname(os.path.dirname(ROOT))              # 仓库根
OUT = os.path.join(ROOT, 'docs', 'appstore-assets')


def main():
    total = fixed = bad = 0
    sizes = {}
    for dirpath, _dirs, files in os.walk(OUT):
        for fn in sorted(files):
            if not fn.lower().endswith('.png'):
                continue
            total += 1
            path = os.path.join(dirpath, fn)
            im = Image.open(path)
            orig_mode = im.mode
            changed = False
            if im.mode in ('RGBA', 'LA') or 'transparency' in im.info:
                im = im.convert('RGBA')
                bg = Image.new('RGB', im.size, (255, 255, 255))
                bg.paste(im, mask=im.split()[3])
                im = bg.convert('RGB')
                changed = True
            elif im.mode != 'RGB':
                im = im.convert('RGB')
                changed = True
            if changed:
                im.save(path, 'PNG', optimize=True)
                fixed += 1

            m = re.search(r'_(\d+)x(\d+)\.png$', fn)
            im2 = Image.open(path)
            w, h = im2.size
            key = f'{w}x{h}'
            sizes[key] = sizes.get(key, 0) + 1
            if m and (int(m.group(1)), int(m.group(2))) != (w, h):
                bad += 1
                print(f'  ❌ 尺寸不符 {fn}: 实际 {w}x{h}')
            # 二次确认无 alpha
            if Image.open(path).mode != 'RGB':
                bad += 1
                print(f'  ❌ 仍有 alpha: {fn} (曾为 {orig_mode})')

    print(f'\n合计 {total} 张，去除 alpha {fixed} 张，异常 {bad} 张')
    print('尺寸分布：')
    for k in sorted(sizes, key=lambda s: (int(s.split('x')[0]), int(s.split('x')[1]))):
        print(f'  {k:<12} {sizes[k]} 张')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
