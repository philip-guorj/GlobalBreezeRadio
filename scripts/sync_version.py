#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
sync_version.py - 只同步、不自增。

从唯一真源 `android/version.properties` 读取版本号，同步到全部派生副本：
`www/index.html`（版本 meta + 所有 ?v= 缓存指纹）、`capacitor.config.json`、
`package.json`，并把各文件行尾归一为 LF。

与 bump_version.py 的分工：
    bump_version.py  → 升级版本号（versionCode +1 并写回真源）+ 同步 + 记台账
    sync_version.py  → 仅同步（绝不修改真源），用于构建 APK 前对齐副本

同步实现统一在 version_sync.py，本脚本只是入口。
被 build_apk.py 在 cap sync / gradle 之前调用。

用法:
    python scripts/sync_version.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from version_sync import read_version, sync_all  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def main():
    vn, vc = read_version()
    print(f"[INFO] 真源 android/version.properties: {vn} (code={vc})")
    sync_all(vn, vc)
    print(f"\n[DONE] 版本同步完成: {vn} (code={vc})")


if __name__ == "__main__":
    main()
