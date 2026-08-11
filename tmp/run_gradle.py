#!/usr/bin/env python3
"""执行 Gradle 构建 Release APK + AAB（v5.13.1）"""
import subprocess
import sys
import os
from pathlib import Path

ROOT = Path(r"d:\Working\Claw\radio-pwa")
ANDROID_DIR = ROOT / "android"
GRADLEW = ANDROID_DIR / "gradlew.bat"


def run(cmd_args, cwd):
    print(f"\n>>> {' '.join(cmd_args)}")
    r = subprocess.run(cmd_args, cwd=str(cwd), shell=False)
    if r.returncode != 0:
        print(f"[ERROR] 命令失败，退出码: {r.returncode}")
        sys.exit(1)
    return r


def main():
    print("=" * 60)
    print("Gradle 构建 Release (v5.13.1, code=666)")
    print("=" * 60)

    # 1. 构建 APK
    print("\n[1/2] assembleRelease ...")
    run([str(GRADLEW), "assembleRelease"], ANDROID_DIR)

    apk_dir = ANDROID_DIR / "app" / "build" / "outputs" / "apk" / "release"
    apks = list(apk_dir.glob("*.apk"))
    if not apks:
        print("[ERROR] 未找到 APK")
        sys.exit(1)
    apk = apks[0]
    print(f"\nAPK: {apk.name}  {apk.stat().st_size/1024/1024:.2f} MB")

    # 2. 构建 AAB
    print("\n[2/2] bundleRelease ...")
    run([str(GRADLEW), "bundleRelease"], ANDROID_DIR)

    aab_dir = ANDROID_DIR / "app" / "build" / "outputs" / "bundle" / "release"
    aabs = list(aab_dir.glob("*.aab"))
    if not aabs:
        print("[ERROR] 未找到 AAB")
        sys.exit(1)
    aab = aabs[0]
    print(f"\nAAB: {aab.name}  {aab.stat().st_size/1024/1024:.2f} MB")

    print("\n" + "=" * 60)
    print("构建完成！")
    print(f"APK: {apk}")
    print(f"AAB: {aab}")
    print("=" * 60)


if __name__ == "__main__":
    main()
