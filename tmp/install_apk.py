# -*- coding: utf-8 -*-
"""通过 adb 安装 APK 到手机"""
import os
import subprocess
import sys

ADB = r"D:/Working/Claw/android-sdk/platform-tools/adb.exe"
APK = r"d:/Working/Claw/radio-pwa/android/app/build/outputs/apk/release/寰宇听风-5.14.0.apk"

def main():
    if not os.path.isfile(APK):
        print("错误: APK 不存在:", APK)
        sys.exit(1)
    size = os.path.getsize(APK)
    print(f"APK: {APK} 大小={size} 字节 ({size/1024/1024:.2f} MB)")

    # 1. 确认设备连接
    r1 = subprocess.run([ADB, "devices"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    print("--- adb devices ---")
    print(r1.stdout)
    if r1.returncode != 0:
        print("adb devices 失败:", r1.stderr)
        sys.exit(1)

    # 2. 安装（保留数据）
    print("--- 开始安装 (adb install -r) ---")
    r2 = subprocess.run([ADB, "install", "-r", APK], capture_output=True, text=True, encoding="utf-8", errors="replace")
    print(r2.stdout)
    if r2.stderr:
        print("stderr:", r2.stderr)
    if r2.returncode != 0 or "Success" not in r2.stdout:
        print("安装失败")
        sys.exit(1)
    print("安装成功")

    # 3. 验证已安装版本
    r3 = subprocess.run([ADB, "shell", "dumpsys", "package", "com.globalbreeze.radio", "|", "grep", "-E", "versionName|versionCode"],
                        capture_output=True, text=True, encoding="utf-8", errors="replace")
    print("--- 已安装版本 ---")
    print(r3.stdout)

if __name__ == "__main__":
    main()
