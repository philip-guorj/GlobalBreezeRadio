# -*- coding: utf-8 -*-
"""通过 ADB 安装 APK 到手机"""
import os
import subprocess

ADB = r'D:\Working\Claw\android-sdk\platform-tools\adb.exe'
APK_DIR = r'D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release'

# 找到 5.13.4 的 APK
candidates = [f for f in os.listdir(APK_DIR) if f.endswith('.apk')]
print('APKs found:', candidates)
apk = None
for f in candidates:
    if '5.13.4' in f:
        apk = os.path.join(APK_DIR, f)
        break
if not apk:
    raise SystemExit('未找到 5.13.4 APK')

print('Installing:', apk, f'({os.path.getsize(apk)} bytes)')
r = subprocess.run([ADB, 'install', '-r', apk], capture_output=True)
print(r.stdout.decode('utf-8', errors='replace'))
if r.returncode != 0:
    print('STDERR:', r.stderr.decode('utf-8', errors='replace'))
    raise SystemExit(r.returncode)
print('安装成功')
