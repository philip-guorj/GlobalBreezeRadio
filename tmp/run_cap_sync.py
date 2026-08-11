#!/usr/bin/env python3
"""执行 npx cap sync android（完整同步前端资源+插件）"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(r"d:\Working\Claw\radio-pwa")


def main():
    print("=" * 60)
    print("npx cap sync android (v5.13.1)")
    print("=" * 60)

    # 用 cmd /c 执行以兼容 npx.cmd
    cmd = "npx cap sync android"
    r = subprocess.run(
        f'cmd /c "cd /d {ROOT} && {cmd}"',
        shell=True, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=300,
    )
    print("--- STDOUT ---")
    print(r.stdout)
    print("--- STDERR ---")
    print(r.stderr)
    print(f"--- exit code: {r.returncode} ---")

    if r.returncode != 0:
        print("[ERROR] cap sync 失败")
        sys.exit(1)

    # 验证插件目录已生成
    plugins_dir = ROOT / "android" / "capacitor-cordova-android-plugins"
    gradle_file = plugins_dir / "cordova.variables.gradle"
    print(f"\ncordova.variables.gradle 存在: {gradle_file.exists()}")
    if gradle_file.exists():
        print("大小:", gradle_file.stat().st_size)
        print("[OK] cap sync 完整完成")
    else:
        print("[ERROR] 插件文件未生成")
        sys.exit(1)


if __name__ == "__main__":
    main()
