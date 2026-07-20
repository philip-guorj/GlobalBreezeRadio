#!/usr/bin/env python3
"""
bump_version.py - 自动升级版本号

用法:
  python scripts/bump_version.py          # patch 升级 (3.50.0 → 3.50.1)
  python scripts/bump_version.py --minor   # minor 升级 (3.50.0 → 3.51.0)
  python scripts/bump_version.py --patch   # patch 升级 (显式指定)
  python scripts/bump_version.py --dry-run # 仅预览，不写入

新功能/新模块 → minor 升级
bug fix/JS 优化 → patch 升级
versionCode 同步 +1
"""
import argparse
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent
VERSION_PROPS = ROOT / "android" / "version.properties"


def parse_version(text: str):
    """从 version.properties 文本中解析版本号"""
    version_name = "0.0.0"
    version_code = 1
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("versionCode="):
            version_code = int(line.split("=", 1)[1])
        elif line.startswith("versionName="):
            version_name = line.split("=", 1)[1]
    parts = version_name.split(".")
    major, minor, patch = int(parts[0]), int(parts[1]), int(parts[2])
    return major, minor, patch, version_code, version_name


def bump(major: int, minor: int, patch: int, version_code: int, bump_type: str):
    """执行版本升级"""
    vc = version_code + 1
    if bump_type == "minor":
        vm = minor + 1
        vp = 0
    else:  # patch
        vm = minor
        vp = patch + 1
    vn = f"{major}.{vm}.{vp}"
    return major, vm, vp, vc, vn


def main():
    parser = argparse.ArgumentParser(description="自动升级版本号")
    parser.add_argument("--minor", action="store_true", help="minor 升级（默认 patch）")
    parser.add_argument("--patch", action="store_true", help="显式指定 patch 升级")
    parser.add_argument("--dry-run", action="store_true", help="仅预览，不写入")
    parser.add_argument("--deploy", action="store_true", help="部署模式：自动检测改动范围决定 minor/patch")
    args = parser.parse_args()

    if not VERSION_PROPS.exists():
        print(f"[ERROR] 找不到 {VERSION_PROPS}")
        sys.exit(1)

    orig_text = VERSION_PROPS.read_text(encoding="utf-8")
    major, minor, patch, version_code, old_name = parse_version(orig_text)

    # 判断升级类型
    if args.minor:
        bump_type = "minor"
    elif args.deploy:
        # 检测 www/ 和 server/ 的文件改动范围决定升级类型
        bump_type = _detect_bump_type()
    else:
        bump_type = "patch"

    major2, minor2, patch2, vc2, vn2 = bump(major, minor, patch, version_code, bump_type)

    print(f"  旧版本: {old_name} (code={version_code})")
    print(f"  新版本: {vn2} (code={vc2}) [{bump_type}]")

    if args.dry_run:
        print("  [DRY-RUN] 未写入文件")
        _changelog_reminder(old_name, vn2, bump_type)
        return

    # 写入 version.properties
    new_text = f"versionCode={vc2}\nversionName={vn2}\n"
    VERSION_PROPS.write_text(new_text, encoding="utf-8")
    print(f"  [OK] version.properties 已更新")

    # 同步到 index.html 和 capacitor.config.json
    _sync_to_files(vn2, vc2)

    # 同时更新 server/version.py（如果存在）
    _update_server_version(vn2, vc2)

    # 提醒追加 CHANGELOG
    _changelog_reminder(old_name, vn2, bump_type)

    print(f"  [OK] 版本升级完成: {old_name} → {vn2}")


def _changelog_reminder(old_ver: str, new_ver: str, bump_type: str):
    """升版后提醒用户追加更新记录"""
    changelog = ROOT / "CHANGELOG.md"
    if not changelog.exists():
        return
    print()
    print(f"  ╔═══════════════════════════════════════════╗")
    print(f"  ║  请记得在 CHANGELOG.md 追加更新记录       ║")
    print(f"  ║  {old_ver} → {new_ver} ({bump_type})              ║")
    print(f"  ║  路径: CHANGELOG.md                       ║")
    print(f"  ╚═══════════════════════════════════════════╝")
    print()


def _detect_bump_type() -> str:
    """简单检测：如果 server/ 有变化则 minor，否则 patch"""
    import subprocess
    try:
        result = subprocess.run(
            ["git", "diff", "--name-only", "HEAD"],
            capture_output=True, text=True, timeout=10,
            cwd=str(ROOT)
        )
        changed_files = result.stdout.strip().split("\n")
        # 如果 server/ 目录下有新增文件或 api_server_v2.py/server/* 有变化 → minor
        for f in changed_files:
            if f.startswith("server/") or f == "api_server_v2.py":
                return "minor"
        return "patch"
    except Exception:
        return "patch"  # 默认 patch


def _sync_to_files(version_name: str, version_code: int):
    """将新版本号同步到 index.html 和 capacitor.config.json"""
    # 更新 index.html
    index_html = ROOT / "www" / "index.html"
    if index_html.exists():
        content = index_html.read_text(encoding="utf-8")
        # 替换 version meta
        content = re.sub(
            r'(<meta\s+name="version"\s+content=")[^"]*(")',
            rf'\g<1>{version_name}\g<2>', content
        )
        # 替换 app-version-code meta
        content = re.sub(
            r'(<meta\s+name="app-version-code"\s+content=")\d+(")',
            rf'\g<1>{version_code}\g<2>', content
        )
        # 刷新所有 script ?v= 缓存参数
        def _bump(m):
            return f'{m.group(1)}?v={version_name}{m.group(2)}'
        content = re.sub(r'(<script[^>]*\ssrc="[^"]+?)\?v=[^"]*(")', _bump, content)
        # 刷新 styles.css ?v= 缓存参数
        content = re.sub(r'(<link[^>]*\shref="styles\.css)\?v=[^"]*(")', rf'\1?v={version_name}\2', content)
        index_html.write_text(content, encoding="utf-8")
        print(f"  [OK] index.html 已同步为 {version_name}")

    # 更新 capacitor.config.json
    cap_config = ROOT / "capacitor.config.json"
    if cap_config.exists():
        import json
        config = json.loads(cap_config.read_text(encoding="utf-8"))
        config["version"] = version_name
        cap_config.write_text(
            json.dumps(config, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        print(f"  [OK] capacitor.config.json 已同步为 {version_name}")


def _update_server_version(version_name: str, version_code: int):
    """更新 server/version.py（如果需要）"""
    ver_py = ROOT / "server" / "version.py"
    if ver_py.exists():
        content = ver_py.read_text(encoding="utf-8")
        content = re.sub(
            r'VERSION_NAME\s*=\s*"[^"]*"',
            f'VERSION_NAME = "{version_name}"', content
        )
        content = re.sub(
            r'VERSION_CODE\s*=\s*\d+',
            f'VERSION_CODE = {version_code}', content
        )
        ver_py.write_text(content, encoding="utf-8")
        print(f"  [OK] server/version.py 已同步")


if __name__ == "__main__":
    main()
