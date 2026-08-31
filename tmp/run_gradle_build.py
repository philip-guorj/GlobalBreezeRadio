#!/usr/bin/env python3
"""执行 gradle assembleRelease 构建签名 APK"""
import os
import subprocess
import sys

ROOT = r"d:\Working\Claw\radio-pwa"
ANDROID = os.path.join(ROOT, "android")

GRADLEW = os.path.join(ANDROID, "gradlew.bat")

cmd = [GRADLEW, "assembleRelease"]
print(">>> CMD:", " ".join(cmd), flush=True)

proc = subprocess.run(
    cmd,
    cwd=ANDROID,
    capture_output=True,
    text=True,
    encoding="utf-8",
    errors="replace",
    timeout=900,  # 15 分钟上限
)

out = (proc.stdout or "").strip()
err = (proc.stderr or "").strip()
print(">>> exit:", proc.returncode)
if out:
    # 只打印关键行避免刷屏
    for line in out.splitlines():
        low = line.lower()
        if any(k in low for k in ("error", "fail", "warning", "> task", "build", "apk", "release")):
            print("OUT:", line)
print("--- stderr tail ---")
if err:
    print(err[-3000:])

# 验证 APK 产物
apk = os.path.join(ANDROID, "app", "build", "outputs", "apk", "release", "app-release.apk")
if os.path.exists(apk):
    print("APK:", apk)
    print("SIZE:", os.path.getsize(apk))
    sys.exit(0 if proc.returncode == 0 else 1)
else:
    # 查找其他可能的产物
    for root, _, files in os.walk(os.path.join(ANDROID, "app", "build", "outputs")):
        for f in files:
            if f.endswith(".apk"):
                print("FOUND APK:", os.path.join(root, f), os.path.getsize(os.path.join(root, f)))
    print("!! APK NOT FOUND")
    sys.exit(1)
