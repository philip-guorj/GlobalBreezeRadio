#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 docs/appstore-assets 下的素材按「语言 / 尺寸」结构打包，供 App Store Connect 手动上传。

产物：
  docs/appstore-assets/_upload_bundle/     目录版
  docs/appstore-assets/appstore-upload.zip 压缩包版（含 上传步骤.md）
"""
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'docs', 'appstore-assets')
PROJ = os.path.join(SRC, '_upload_bundle')
ZIP = os.path.join(SRC, 'appstore-upload.zip')
STEPS = '上传步骤.md'

# 顶层分组: (源目录, 目标目录名)
GROUPS = [('screenshots', 'screenshots'),
          ('preview', 'app-preview-frames'),
          ('hero', 'promotional')]

LOCALE = {'zh': 'zh-Hans', 'en': 'en-US'}


def build():
    shutil.rmtree(PROJ, ignore_errors=True)

    def cp(src, rel):
        d = os.path.join(PROJ, rel)
        os.makedirs(os.path.dirname(d), exist_ok=True)
        shutil.copy(src, d)

    counts = {}
    for srcdir, dstdir in GROUPS:
        base = os.path.join(SRC, srcdir)
        if not os.path.isdir(base):
            continue
        n = 0
        for size in sorted(os.listdir(base)):
            sp = os.path.join(base, size)
            if not os.path.isdir(sp):
                continue
            for fn in sorted(os.listdir(sp)):
                if not fn.lower().endswith('.png'):
                    continue
                lang = fn.split('-')[0]
                cp(os.path.join(sp, fn),
                   os.path.join(dstdir, LOCALE.get(lang, lang), size, fn))
                n += 1
        counts[dstdir] = n

    steps = os.path.join(SRC, STEPS)
    if os.path.isfile(steps):
        shutil.copy(steps, os.path.join(PROJ, STEPS))

    if os.path.exists(ZIP):
        os.remove(ZIP)
    with zipfile.ZipFile(ZIP, 'w', zipfile.ZIP_DEFLATED) as z:
        for b, _d, fs in os.walk(PROJ):
            for fn in fs:
                p = os.path.join(b, fn)
                z.write(p, os.path.relpath(p, PROJ))

    print('打包完成 ->', PROJ)
    for k, v in counts.items():
        print(f'  {k:<20} {v} 张')
    print('zip ->', ZIP, f'({os.path.getsize(ZIP) // 1024 // 1024} MB)')


if __name__ == '__main__':
    build()
