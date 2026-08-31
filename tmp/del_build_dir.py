#!/usr/bin/env python3
"""进度式删除插件 build 目录"""
import os
import sys

BUILD = r"d:\Working\Claw\radio-pwa\android\capacitor-cordova-android-plugins\build"

def walk_and_delete(root):
    n = 0
    for dp, dn, fn in os.walk(root, topdown=False):
        for f in fn:
            p = os.path.join(dp, f)
            try:
                os.unlink(p)
                n += 1
                if n % 100 == 0:
                    print("deleted:", n, flush=True)
            except Exception as e:
                print("skip:", p, repr(e), flush=True)
        for dd in dn:
            p = os.path.join(dp, dd)
            try:
                os.rmdir(p)
            except Exception:
                pass
    try:
        os.rmdir(root)
    except Exception:
        pass
    print("total deleted:", n, flush=True)

if os.path.exists(BUILD):
    walk_and_delete(BUILD)
    print("build removed:", not os.path.exists(BUILD), flush=True)
else:
    print("build absent", flush=True)

print("DONE", flush=True)
