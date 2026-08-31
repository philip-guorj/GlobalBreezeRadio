# -*- coding: utf-8 -*-
"""手动执行 cap sync 的 web assets 部分：将 www/ 完整同步到 android/app/src/main/assets/public/"""
import os
import shutil
import sys

WWW = r"d:/Working/Claw/radio-pwa/www"
DEST = r"d:/Working/Claw/radio-pwa/android/app/src/main/assets/public"

def main():
    if not os.path.isdir(WWW):
        print("错误: www 目录不存在:", WWW)
        sys.exit(1)

    # 1. 清空目标目录（含隐藏文件）
    if os.path.isdir(DEST):
        for name in os.listdir(DEST):
            p = os.path.join(DEST, name)
            if os.path.isdir(p):
                shutil.rmtree(p, ignore_errors=True)
            else:
                os.remove(p)
    else:
        os.makedirs(DEST, exist_ok=True)
    print("已清空:", DEST)

    # 2. 复制 www 下所有内容
    copied = 0
    for name in os.listdir(WWW):
        src = os.path.join(WWW, name)
        dst = os.path.join(DEST, name)
        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
        copied += 1
    print("已复制顶层条目数:", copied)

    # 3. 校验数量与大小
    def count_and_size(root):
        n, sz = 0, 0
        for dirpath, _dirs, files in os.walk(root):
            for f in files:
                fp = os.path.join(dirpath, f)
                try:
                    sz += os.path.getsize(fp)
                except OSError:
                    pass
                n += 1
        return n, sz

    n1, s1 = count_and_size(WWW)
    n2, s2 = count_and_size(DEST)
    print(f"www  文件数={n1} 总大小={s1}")
    print(f"dest 文件数={n2} 总大小={s2}")
    if n1 == n2 and s1 == s2:
        print("✅ 同步成功，文件数/大小完全一致")
    else:
        print("❌ 校验不一致！")
        sys.exit(1)

if __name__ == "__main__":
    main()
