#!/usr/bin/env python3
"""安装 APK 到手机（避免 PowerShell 中文路径编码问题）"""
import os
import subprocess
import sys

if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ADB = r"D:\Working\Claw\android-sdk\platform-tools\adb.exe"
APK = r"d:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release\寰宇听风-5.15.0.apk"

if not os.path.exists(APK):
    print("❌ APK 不存在:", APK)
    sys.exit(1)

# 1. 确认设备
r = subprocess.run([ADB, "devices"], capture_output=True, text=True)
print("=== adb devices ===")
print(r.stdout or r.stderr)
if "device" not in r.stdout:
    print("❌ 无设备连接")
    sys.exit(1)

# 2. 安装
print("\n=== 安装 APK ===")
r = subprocess.run([ADB, "install", "-r", APK], capture_output=True, text=True, timeout=180)
print(r.stdout or r.stderr)
if "Success" not in (r.stdout or ""):
    print("❌ 安装失败")
    sys.exit(1)

# 3. 验证已安装版本
print("\n=== 验证版本 ===")
r = subprocess.run([ADB, "shell", "dumpsys", "package", "com.globalbreeze.radio", "|", "grep", "versionName"], capture_output=True, text=True)
print(r.stdout or r.stderr)
print("✅ 安装完成")
