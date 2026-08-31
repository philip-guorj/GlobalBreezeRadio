# -*- coding: utf-8 -*-
"""模拟 npx cap sync android 的 web assets 复制步骤（绕过 node safe-delete shim）"""
import os
import shutil

ROOT = r'D:\Working\Claw\radio-pwa'
SRC = os.path.join(ROOT, 'www')
DST = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'public')

def main():
    # 1. 清空 public 目录
    if os.path.exists(DST):
        for name in os.listdir(DST):
            p = os.path.join(DST, name)
            if os.path.isdir(p):
                shutil.rmtree(p)
            else:
                os.remove(p)
    else:
        os.makedirs(DST)
    print('cleared:', DST)

    # 2. 递归复制 www 全部内容
    copied = 0
    for root, dirs, files in os.walk(SRC):
        # 跳过 .git 等隐藏目录
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        rel = os.path.relpath(root, SRC)
        target_dir = DST if rel == '.' else os.path.join(DST, rel)
        os.makedirs(target_dir, exist_ok=True)
        for f in files:
            if f.startswith('.'):
                continue
            src_f = os.path.join(root, f)
            dst_f = os.path.join(target_dir, f)
            shutil.copy2(src_f, dst_f)
            copied += 1
    print(f'copied {copied} files from {SRC} -> {DST}')

    # 3. 校验关键文件
    for key in ['index.html', 'station-manager.js', 'app-version.json']:
        p = os.path.join(DST, key)
        if os.path.exists(p):
            print(f'OK  {key} ({os.path.getsize(p)} bytes)')
        else:
            print(f'MISSING {key}')
            raise SystemExit(1)

if __name__ == '__main__':
    main()
