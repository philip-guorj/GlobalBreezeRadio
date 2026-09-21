#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对比改造前后 android 图标相关 XML：判断原做法与自适应图标约定。"""
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(r"d:/Working/Claw/radio-pwa")

FILES = [
    "android/app/src/main/res/drawable/ic_launcher_background.xml",
    "android/app/src/main/res/drawable/ic_launcher_foreground.xml",
    "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml",
    "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml",
    "android/app/src/main/res/values/ic_launcher_background.xml",
    "android/app/src/main/res/values/colors.xml",
]


def head(rel):
    r = subprocess.run(["git", "--no-pager", "show", f"HEAD:{rel}"],
                       cwd=str(ROOT), capture_output=True)
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else "(HEAD 中不存在)"


for rel in FILES:
    p = ROOT / rel
    print("\n" + "=" * 78)
    print(f"■ {rel}")
    print("--- HEAD（改造前）---")
    print(head(rel).strip())
    print("--- 当前（改造后）---")
    if p.exists():
        t = p.read_text(encoding="utf-8", errors="replace").strip()
        print(t[:1600] + ("\n...(截断)" if len(t) > 1600 else ""))
    else:
        print("(已删除)")
