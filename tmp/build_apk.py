# -*- coding: utf-8 -*-
"""构建 Release APK 并安装到手机"""
import os
import subprocess
import sys

ROOT = r'D:\Working\Claw\radio-pwa'
ANDROID = os.path.join(ROOT, 'android')

def run(cmd, cwd=None, timeout=600):
    print('>>>', ' '.join(cmd) if isinstance(cmd, list) else cmd)
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=timeout)
    out = r.stdout.decode('utf-8', errors='replace')
    err = r.stderr.decode('utf-8', errors='replace')
    if r.returncode != 0:
        # 只打印最后 30 行错误
        lines = (out + '\n' + err).splitlines()
        print('\n'.join(lines[-30:]))
        raise SystemExit(f'命令失败: {cmd} (exit={r.returncode})')
    print(out[-2000:] if len(out) > 2000 else out)
    return out

# 1. 构建
gradle = os.path.join(ANDROID, 'gradlew.bat')
run([gradle, 'assembleRelease', '--console=plain'], cwd=ANDROID, timeout=900)

# 2. 找 APK
apk_dir = os.path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'release')
apks = [f for f in os.listdir(apk_dir) if f.endswith('.apk')]
print('APKs:', apks)
apk = os.path.join(apk_dir, apks[0]) if apks else None
if not apk:
    raise SystemExit('未找到 APK')
print(f'APK: {apk} ({os.path.getsize(apk)} bytes)')

# 3. 安装
ADB = r'D:\Working\Claw\android-sdk\platform-tools\adb.exe'
r = subprocess.run([ADB, 'install', '-r', apk], capture_output=True, timeout=300)
print(r.stdout.decode('utf-8', errors='replace'))
if r.returncode != 0:
    print('STDERR:', r.stderr.decode('utf-8', errors='replace'))
    raise SystemExit(r.returncode)

# 4. 验证版本
r = subprocess.run([ADB, 'shell', 'dumpsys', 'package', 'com.globalbreeze.radio'],
                   capture_output=True, timeout=60)
dumpsys = r.stdout.decode('utf-8', errors='replace')
for line in dumpsys.splitlines():
    if 'versionName' in line or 'versionCode' in line:
        print(line.strip())
print('安装并验证完成')
