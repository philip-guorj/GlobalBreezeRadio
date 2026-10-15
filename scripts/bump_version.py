#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
bump_version.py - 升级版本号（**唯一升版入口**）。

用法:
  python scripts/bump_version.py                    # patch 升级 (5.31.14 → 5.31.15)
  python scripts/bump_version.py --minor            # minor 升级 (5.31.14 → 5.32.0)
  python scripts/bump_version.py --deploy           # 按改动范围自动判定 minor/patch
  python scripts/bump_version.py --dry-run          # 仅预览，不写入
  python scripts/bump_version.py --note "修复xx"     # 同时填写 CHANGELOG 说明

版本规则:
  新功能/新模块 → minor 升级
  bug fix/JS 优化 → patch 升级
  versionCode 每次 +1

流程:
  1. 读唯一真源 android/version.properties
  2. versionCode +1、versionName 按类型递增
  3. 写回真源
  4. 同步全部派生副本（www/index.html、capacitor.config.json、package.json）
  5. 在 CHANGELOG.md 表格顶部插入一条待填记录

注意：任何代码改动（JS / Python / server / www）都必须先升版。不升版会导致热更
死锁——老设备已标记旧 versionCode，只有检测到更新的版本号才会放行下载。

相关: version_sync.py（同步实现 + `--check` 一致性校验）、sync_version.py（只同步不自增）
"""
import argparse
import subprocess
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from version_sync import (  # noqa: E402
    ROOT, changelog_prepend, read_version, sync_all, write_version_props,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def next_version(version_name: str, version_code: int, bump_type: str):
    """按升级类型计算下一个版本号，返回 (new_version_name, new_version_code)。"""
    parts = version_name.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise ValueError(f"versionName 应为 MAJOR.MINOR.PATCH 格式，当前为 {version_name!r}")
    major, minor, patch = (int(p) for p in parts)
    if bump_type == "major":
        major, minor, patch = major + 1, 0, 0
    elif bump_type == "minor":
        minor, patch = minor + 1, 0
    else:
        patch += 1
    return f"{major}.{minor}.{patch}", version_code + 1


def detect_bump_type() -> str:
    """按 git 改动范围判定升级类型：服务端 / 原生代码有改动 → minor，否则 patch。

    仅用于 --deploy 模式；正常的显式升版（--minor / 默认 patch）不依赖此判定。
    """
    try:
        out = subprocess.run(
            ["git", "diff", "--name-only", "HEAD"],
            capture_output=True, text=True, timeout=10, cwd=str(ROOT),
        ).stdout
    except Exception:
        return "patch"
    for f in out.splitlines():
        f = f.strip()
        if (f.startswith("server/") or f == "api_server_v2.py"
                or f.startswith("android/app/src/main/java/")):
            return "minor"
    return "patch"


def main():
    ap = argparse.ArgumentParser(description="升级版本号（唯一升版入口）")
    ap.add_argument("--major", action="store_true", help="major 升级（如 5.48.0 → 6.0.0）")
    ap.add_argument("--minor", action="store_true", help="minor 升级（默认 patch）")
    ap.add_argument("--patch", action="store_true", help="显式指定 patch 升级")
    ap.add_argument("--deploy", action="store_true", help="按改动范围自动判定 minor/patch")
    ap.add_argument("--dry-run", action="store_true", help="仅预览，不写入")
    ap.add_argument("--note", default="", help="CHANGELOG 条目说明（默认留 TODO 待填）")
    args = ap.parse_args()

    old_name, old_code = read_version()

    if args.major:
        bump_type = "major"
    elif args.minor:
        bump_type = "minor"
    elif args.deploy:
        bump_type = detect_bump_type()
    else:
        bump_type = "patch"

    new_name, new_code = next_version(old_name, old_code, bump_type)

    print(f"  旧版本: {old_name} (code={old_code})")
    print(f"  新版本: {new_name} (code={new_code}) [{bump_type}]")

    if args.dry_run:
        print("  [DRY-RUN] 未写入任何文件")
        return

    # 1) 写回唯一真源
    write_version_props(new_name, new_code)
    print("  [改写] android/version.properties")

    # 2) 同步全部派生副本（含行尾归一化）
    sync_all(new_name, new_code)

    # 3) 版本台账
    if changelog_prepend(new_name, new_code, bump_type, date.today().isoformat(),
                         args.note or "TODO: 填写改动摘要"):
        print("  [改写] CHANGELOG.md（已插入待填条目）")
    else:
        print("  [WARN] CHANGELOG.md 不存在或缺少表格，跳过台账记录")

    print(f"\n  [DONE] 版本升级完成: {old_name} → {new_name}")


if __name__ == "__main__":
    main()
