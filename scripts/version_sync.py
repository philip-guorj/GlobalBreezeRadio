#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
version_sync.py - 版本号读写的唯一实现。

设计原则
--------
1. **唯一真源**：`android/version.properties`（versionCode + versionName）。
   `android/app/build.gradle` 直接读它决定 APK 版本，因此它只能被显式升版
   改写，绝不能被任何派生副本反向覆盖。
2. **派生副本集中同步**：所有副本的写入逻辑集中在本模块。历史上
   `bump_version.py` / `sync_version.py` / `android/bump-version.js` 三套工具
   的同步范围互不相同，导致 `capacitor.config.json`、`package.json` 各自落后。
   派生副本共 4 处：`www/index.html`、`capacitor.config.json`、`package.json`、
   `ios/App/App.xcodeproj/project.pbxproj`
   （MARKETING_VERSION <- versionName，CURRENT_PROJECT_VERSION <- versionCode）。
3. **行尾稳定**：所有写入统一 `newline=""`。Python 在 Windows 上默认会把 `\\n`
   翻译成 `\\r\\n`，曾导致 `www/index.html` 被悄悄改成 CRLF
   （70208 → 71455 字节），使本地文件与线上/热更包字节不一致。
4. **缓存指纹统一**：`index.html` 中所有 `?v=xxx`（js / css / manifest.json /
   sw.js）一律跟随版本号，避免只改 `<script>` 而漏掉 manifest/sw.js 导致缓存不失效。

用法
----
    python scripts/version_sync.py           # 从真源同步到所有副本
    python scripts/version_sync.py --check   # 只校验一致性，不写入
"""
import argparse
import json
import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK，强制 UTF-8 输出，避免日志含 emoji/中文时 UnicodeEncodeError 崩溃
# （与 build_apk.py 的既有做法保持一致）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent

VERSION_PROPS = ROOT / "android" / "version.properties"
INDEX_HTML = ROOT / "www" / "index.html"
CAPACITOR_JSON = ROOT / "capacitor.config.json"
PACKAGE_JSON = ROOT / "package.json"
CHANGELOG_MD = ROOT / "CHANGELOG.md"
# Xcode 工程（iOS 版本号落点）——由 setup_ios.sh 生成，可能尚不存在
PBXPROJ = ROOT / "ios" / "App" / "App.xcodeproj" / "project.pbxproj"

# index.html 中的版本 meta
RE_META_VERSION = re.compile(r'(<meta\s+name="version"\s+content=")([^"]*)(")')
RE_META_CODE = re.compile(r'(<meta\s+name="app-version-code"\s+content=")(\d+)(")')
# 所有静态资源的缓存指纹参数（js / css / manifest.json / sw.js 统一跟随版本）
RE_CACHE_BUST = re.compile(r"\?v=[0-9A-Za-z.]+")
# Xcode 工程中的版本号：CFBundleShortVersionString / CFBundleVersion
RE_MARKETING_VERSION = re.compile(r"(MARKETING_VERSION = )([^;]+)(;)")
RE_PROJECT_VERSION = re.compile(r"(CURRENT_PROJECT_VERSION = )([^;]+)(;)")

CHANGELOG_HEADER = "| versionCode | versionName | 日期 | 类型 | 说明 |"


# ──────────────────────────── 读 ────────────────────────────

def read_version():
    """从唯一真源读取版本号，返回 (version_name, version_code)。"""
    if not VERSION_PROPS.exists():
        raise FileNotFoundError(f"找不到版本真源: {VERSION_PROPS}")
    props = {}
    for line in VERSION_PROPS.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if "=" in line:
            k, v = line.split("=", 1)
            props[k.strip()] = v.strip()
    vn = props.get("versionName", "")
    raw_code = props.get("versionCode", "")
    if not vn or not raw_code.isdigit():
        raise ValueError(
            f"version.properties 内容异常: versionName={vn!r} versionCode={raw_code!r}")
    return vn, int(raw_code)


def read_copies():
    """读取各派生副本当前值，用于 --check 与漂移检测。返回 dict。"""
    out = {}
    if INDEX_HTML.exists():
        html = INDEX_HTML.read_text(encoding="utf-8")
        m1 = RE_META_VERSION.search(html)
        m2 = RE_META_CODE.search(html)
        out["index.html"] = {
            "version": m1.group(2) if m1 else None,
            "code": int(m2.group(2)) if m2 else None,
        }
        fp = sorted(set(RE_CACHE_BUST.findall(html)))
        out["index.html"]["指纹"] = fp
    if CAPACITOR_JSON.exists():
        try:
            out["capacitor.config.json"] = {
                "version": json.loads(CAPACITOR_JSON.read_text(encoding="utf-8")).get("version")}
        except Exception as e:
            out["capacitor.config.json"] = {"version": f"<解析失败: {e}>"}
    if PACKAGE_JSON.exists():
        try:
            out["package.json"] = {
                "version": json.loads(PACKAGE_JSON.read_text(encoding="utf-8")).get("version")}
        except Exception as e:
            out["package.json"] = {"version": f"<解析失败: {e}>"}
    if PBXPROJ.exists():
        try:
            pbx = PBXPROJ.read_text(encoding="utf-8")
            m1 = RE_MARKETING_VERSION.search(pbx)
            m2 = RE_PROJECT_VERSION.search(pbx)
            code_raw = m2.group(2).strip() if m2 else ""
            out["ios"] = {
                "version": m1.group(2).strip() if m1 else None,
                "code": int(code_raw) if code_raw.isdigit() else None,
            }
        except Exception as e:
            out["ios"] = {"version": f"<解析失败: {e}>"}
    return out


# ──────────────────────────── 写 ────────────────────────────

def _write(path: Path, text: str):
    """统一写文件：newline='' 保留 LF，禁止 Windows 自动转 CRLF。"""
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def eol_stat(path: Path):
    """返回 (CRLF 处数, LF 总行数)。"""
    if not path.exists():
        return 0, 0
    data = path.read_bytes()
    return data.count(b"\r\n"), data.count(b"\n")


def ensure_lf(path: Path) -> bool:
    """把文件的 CRLF 行尾归一为 LF（只改行尾，不改内容）。返回是否有改动。"""
    if not path.exists():
        return False
    data = path.read_bytes()
    if b"\r\n" not in data:
        return False
    with open(path, "wb") as f:
        f.write(data.replace(b"\r\n", b"\n"))
    return True


def write_version_props(vn: str, vc: int):
    """写回唯一真源（只有 bump 流程会调用）。"""
    _write(VERSION_PROPS, f"versionCode={vc}\nversionName={vn}\n")


def sync_index_html(vn: str, vc: int):
    """同步 index.html 的版本 meta 与所有静态资源 ?v= 缓存指纹。"""
    if not INDEX_HTML.exists():
        return False, [f"[SKIP] 未找到 {INDEX_HTML}"]
    html = orig = INDEX_HTML.read_text(encoding="utf-8")
    logs = []

    html, n1 = RE_META_VERSION.subn(rf'\g<1>{vn}\g<3>', html)
    logs.append(f"meta version -> {vn}" if n1 else '[WARN] 未找到 meta name="version"')
    html, n2 = RE_META_CODE.subn(rf'\g<1>{vc}\g<3>', html)
    logs.append(f"meta app-version-code -> {vc}" if n2
                else '[WARN] 未找到 meta name="app-version-code"')
    html, n3 = RE_CACHE_BUST.subn(f"?v={vn}", html)
    logs.append(f"?v= 缓存指纹 {n3} 处 -> {vn}")

    if html == orig:
        return False, logs
    _write(INDEX_HTML, html)
    return True, logs


def sync_capacitor(vn: str):
    """同步 capacitor.config.json（保持 indent=2、LF、无尾部换行）。"""
    if not CAPACITOR_JSON.exists():
        return False, [f"[SKIP] 未找到 {CAPACITOR_JSON}"]
    cfg = json.loads(CAPACITOR_JSON.read_text(encoding="utf-8"))
    if cfg.get("version") == vn:
        return False, [f"version 已是 {vn}"]
    cfg["version"] = vn
    _write(CAPACITOR_JSON, json.dumps(cfg, indent=2, ensure_ascii=False))
    return True, [f"version -> {vn}"]


def sync_package_json(vn: str):
    """同步 package.json（保持 indent=2、LF、有尾部换行）。"""
    if not PACKAGE_JSON.exists():
        return False, [f"[SKIP] 未找到 {PACKAGE_JSON}"]
    pkg = json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))
    if pkg.get("version") == vn:
        return False, [f"version 已是 {vn}"]
    pkg["version"] = vn
    _write(PACKAGE_JSON, json.dumps(pkg, indent=2, ensure_ascii=False) + "\n")
    return True, [f"version -> {vn}"]


def sync_ios(vn: str, vc: int):
    """同步 iOS 工程版本号：
      MARKETING_VERSION       <- versionName（CFBundleShortVersionString，商店可见版本）
      CURRENT_PROJECT_VERSION <- versionCode（CFBundleVersion，App Store 要求逐版递增）

    pbxproj 由 Xcode 维护，这里只替换版本号字面量本身，不改结构、不动行尾。
    工程尚未生成（未跑 setup_ios.sh）时跳过，不影响 Android/web 同步。
    """
    rel = PBXPROJ.relative_to(ROOT).as_posix()
    if not PBXPROJ.exists():
        return False, [f"[SKIP] 未找到 {rel}（请先执行 ./setup_ios.sh 生成工程）"]
    text = orig = PBXPROJ.read_text(encoding="utf-8")
    logs = []
    text, n1 = RE_MARKETING_VERSION.subn(rf"\g<1>{vn}\g<3>", text)
    logs.append(f"MARKETING_VERSION {n1} 处 -> {vn}" if n1
                else "[WARN] 未找到 MARKETING_VERSION")
    text, n2 = RE_PROJECT_VERSION.subn(rf"\g<1>{vc}\g<3>", text)
    logs.append(f"CURRENT_PROJECT_VERSION {n2} 处 -> {vc}" if n2
                else "[WARN] 未找到 CURRENT_PROJECT_VERSION")
    if text == orig:
        return False, logs
    _write(PBXPROJ, text)
    return True, logs


def sync_all(vn: str, vc: int, *, verbose: bool = True):
    """把真源版本号同步到全部派生副本。返回是否有任何文件被改写。"""
    changed = False

    # 先归一化行尾：真源与副本都必须是 LF，否则本地文件与线上/热更包字节不一致
    for p in (VERSION_PROPS, INDEX_HTML, CAPACITOR_JSON, PACKAGE_JSON):
        if ensure_lf(p):
            changed = True
            if verbose:
                print(f"  [改写] {p.relative_to(ROOT).as_posix()}: CRLF -> LF")

    for name, (did, logs) in (
        ("www/index.html", sync_index_html(vn, vc)),
        ("capacitor.config.json", sync_capacitor(vn)),
        ("package.json", sync_package_json(vn)),
        ("ios/App/App.xcodeproj/project.pbxproj", sync_ios(vn, vc)),
    ):
        if did:
            changed = True
        if verbose:
            mark = "改写" if did else "跳过"
            print(f"  [{mark}] {name}: " + "; ".join(logs))
    return changed


# ──────────────────────── 台账（CHANGELOG）────────────────────────

def changelog_prepend(vn: str, vc: int, bump_type: str, date_str: str,
                      note: str = "TODO: 填写改动摘要") -> bool:
    """在 CHANGELOG.md 的表格顶部插入一条新版本记录（供 bump 流程调用）。"""
    if not CHANGELOG_MD.exists():
        return False
    lines = CHANGELOG_MD.read_text(encoding="utf-8").splitlines()
    row = f"| {vc} | {vn} | {date_str} | {bump_type} | {note} |"
    for i, line in enumerate(lines):
        # 定位表头分隔行（| --- | --- | ...），在其后插入最新版本行
        if line.strip() == CHANGELOG_HEADER and i + 1 < len(lines) \
                and set(lines[i + 1].replace("|", "").replace(" ", "")) <= {"-"}:
            lines.insert(i + 2, row)
            _write(CHANGELOG_MD, "\n".join(lines) + "\n")
            return True
    return False


# ──────────────────────────── CLI ────────────────────────────

def check() -> int:
    """校验真源与各副本是否一致，返回不一致项数量。"""
    vn, vc = read_version()
    copies = read_copies()
    bad = []
    print(f"真源 android/version.properties: {vn} (code={vc})")
    for name, val in copies.items():
        got_v, got_c = val.get("version"), val.get("code")
        if name == "index.html":
            if got_v != vn or got_c != vc:
                bad.append(f"{name}: {got_v}/{got_c} != {vn}/{vc}")
            else:
                print(f"  ✅ {name}: {got_v}/{got_c}")
            fps = val.get("指纹") or []
            stale = [f for f in fps if f != f"?v={vn}"]
            if stale:
                bad.append(f"{name} 缓存指纹不一致: {stale}")
            else:
                print(f"  ✅ {name} ?v= 指纹全部为 ?v={vn} ({len(fps)} 种)")
        elif name == "ios":
            if got_v != vn or got_c != vc:
                bad.append(f"{name}: {got_v}/{got_c} != {vn}/{vc}")
            else:
                print(f"  ✅ {name}: {got_v}/{got_c}")
        else:
            if got_v != vn:
                bad.append(f"{name}: {got_v} != {vn}")
            else:
                print(f"  ✅ {name}: {got_v}")
    print("\n行尾检查（应全部为 LF，CRLF 会导致本地与线上字节不一致）:")
    for p in (VERSION_PROPS, INDEX_HTML, CAPACITOR_JSON, PACKAGE_JSON):
        rel = p.relative_to(ROOT).as_posix()
        crlf, lf = eol_stat(p)
        if crlf:
            bad.append(f"{rel} 含 {crlf} 处 CRLF（应为 LF）")
            print(f"  ❌ {rel}: CRLF={crlf} / 行数={lf}")
        else:
            print(f"  ✅ {rel}: 纯 LF（{lf} 行）")

    if bad:
        print("\n❌ 发现不一致:")
        for b in bad:
            print("  - " + b)
        return len(bad)
    print("\n✅ 全部落点一致")
    return 0


def main():
    ap = argparse.ArgumentParser(description="从 version.properties 同步版本号到所有派生副本")
    ap.add_argument("--check", action="store_true", help="只校验一致性，不写入")
    args = ap.parse_args()

    if args.check:
        sys.exit(check())

    vn, vc = read_version()
    print(f"[INFO] 真源 android/version.properties: {vn} (code={vc})")
    sync_all(vn, vc)
    print(f"\n[DONE] 版本同步完成: {vn} (code={vc})")


if __name__ == "__main__":
    main()
