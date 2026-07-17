#!/usr/bin/env python3
"""
构建 APK 完整流程：同步版本号 → cap sync → gradlew assembleRelease
用法: python build_apk.py
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent
ANDROID_DIR = ROOT / "android"


def run(cmd, cwd=None):
    """执行命令并打印输出"""
    print(f"\n>>> {cmd}")
    r = subprocess.run(f"cmd /c {cmd}", shell=True, cwd=str(cwd or ROOT))
    if r.returncode != 0:
        print(f"[ERROR] 命令失败，退出码: {r.returncode}")
        sys.exit(1)
    return r


def main():
    print("=" * 60)
    print("构建 APK 完整流程")
    print("=" * 60)

    # 1. 同步版本号
    print("\n[1/3] 同步版本号...")
    run(f'"{sys.executable}" scripts/sync_version.py')

    # 2. Capacitor 同步
    print("\n[2/3] Capacitor 同步...")
    run("npx cap sync android")

    # 3. Gradle 构建 Release APK...
    print("\n[3/3] Gradle 构建 Release APK...")
    gradle = "gradlew.bat" if sys.platform == "win32" else "./gradlew"
    run(f"{gradle} assembleRelease", cwd=ANDROID_DIR)

    # 显示结果
    apk_dir = ANDROID_DIR / "app" / "build" / "outputs" / "apk" / "release"
    apk_files = list(apk_dir.glob("*.apk"))

    if apk_files:
        apk = apk_files[0]
        size_mb = apk.stat().st_size / 1024 / 1024
        print(f"\n{'=' * 60}")
        print(f"构建成功!")
        print(f"APK: {apk.name}")
        print(f"大小: {size_mb:.2f} MB")
        print(f"路径: {apk}")
        print(f"{'=' * 60}")
    else:
        print("\n[ERROR] 未找到 APK 文件")
        sys.exit(1)

    # 4. 构建 AAB
    print("\n[4/4] Gradle 构建 Release AAB...")
    run(f"{gradle} bundleRelease", cwd=ANDROID_DIR)

    # 显示 AAB 结果
    aab_dir = ANDROID_DIR / "app" / "build" / "outputs" / "bundle" / "release"
    aab_files = list(aab_dir.glob("*.aab"))

    if aab_files:
        aab = aab_files[0]
        size_mb = aab.stat().st_size / 1024 / 1024
        print(f"\n{'=' * 60}")
        print(f"AAB 构建成功!")
        print(f"AAB: {aab.name}")
        print(f"大小: {size_mb:.2f} MB")
        print(f"路径: {aab}")
        print(f"{'=' * 60}")
    else:
        print("\n[ERROR] 未找到 AAB 文件")


if __name__ == "__main__":
    main()