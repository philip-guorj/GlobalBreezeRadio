#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_play_aab.py — 产出 Google Play 合规 AAB（独立于常规 APK/热更流程）。

与常规构建的差异（仅本脚本的临时改动，构建后自动还原）：
  1) AndroidManifest 去除 REQUEST_INSTALL_PACKAGES（受限权限，禁止自更新用途）；
  2) www/index.html 注入 <script>window.BR_PLAY_BUILD=true;</script>
     - vip-wechat.js：isSupported() 返回 false → 隐藏微信充值入口（Play 要求数字内容走 Play Billing）
     - settings.js：_brAutoHotUpdate 直接返回 → 不自动热更
     - station-categories-3.js：隐藏「版本更新」卡 → 无 App 内更新入口

用法：
    python3 scripts/build_play_aab.py            # 构建当前版本
    python3 scripts/build_play_aab.py --keep     # 构建后不还原（调试用，慎用）

产物：
    releases/寰宇听风-<version>-play.aab

注意：
  - 不升版、不改 version.properties；与常规版共用同一个 versionCode/签名；
  - 上传 Google Play 前请在 Console 确认线上 versionCode 小于本版；
  - 与 build_apk / build_sandbox_apk 共用 tmp/build.lock，避免并发换 www。
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from build_lock import acquire  # noqa: E402

WWW_INDEX = ROOT / "www" / "index.html"
MANIFEST = ROOT / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
VERSION_PROP = ROOT / "android" / "version.properties"
BUNDLE_DIR = ROOT / "android" / "app" / "build" / "outputs" / "bundle" / "release"
RELEASES = ROOT / "releases"
ANDROID_DIR = ROOT / "android"
PERMISSION = "android.permission.REQUEST_INSTALL_PACKAGES"
FLAG_SCRIPT = "<script>window.BR_PLAY_BUILD=true;</script>"


def log(msg):
    print(msg, flush=True)


def read_version():
    txt = VERSION_PROP.read_text(encoding="utf-8")
    vc = re.search(r"versionCode\s*=\s*(\d+)", txt)
    vn = re.search(r"versionName\s*=\s*([^\s]+)", txt)
    if not vc or not vn:
        sys.exit("❌ 无法读取 android/version.properties")
    return vc.group(1), vn.group(1)


def run(cmd, cwd=None, timeout=1800):
    log(f"\n$ {' '.join(cmd)}")
    r = subprocess.run(cmd, cwd=str(cwd) if cwd else None,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout)
    tail = "\n".join((r.stdout or "").splitlines()[-12:])
    if tail:
        log(tail)
    if r.returncode != 0:
        raise RuntimeError(f"命令失败({r.returncode}): {' '.join(cmd)}")


def find_aapt2():
    sdk = os.environ.get("ANDROID_HOME") or os.path.expanduser("~/Library/Android/sdk")
    bt = Path(sdk) / "build-tools"
    if not bt.is_dir():
        return None
    cands = sorted([p / "aapt2" for p in bt.iterdir() if (p / "aapt2").exists()])
    return str(cands[-1]) if cands else None


def verify_aab(aab: Path, want_code: str, aapt2):
    """校验包名/版本号/权限，并确认 Play 开关已注入。返回问题列表。"""
    problems = []
    with zipfile.ZipFile(aab) as z:
        names = z.namelist()
        if "base/manifest/AndroidManifest.xml" not in names:
            problems.append("AAB 缺少 base/manifest/AndroidManifest.xml")
        manifest_bytes = z.read("base/manifest/AndroidManifest.xml") if "base/manifest/AndroidManifest.xml" in names else b""
        idx = z.read("base/assets/public/index.html") if "base/assets/public/index.html" in names else b""
        if b"BR_PLAY_BUILD" not in idx:
            problems.append("AAB 内 index.html 未包含 BR_PLAY_BUILD 开关")
        if b"vip-wechat" in idx:
            pass  # 入口由运行时开关控制，脚本仍存在属正常
    dump = ""
    if aapt2 and manifest_bytes:
        with tempfile.TemporaryDirectory() as td:
            m = Path(td) / "AndroidManifest.xml"
            m.write_bytes(manifest_bytes)
            apk = Path(td) / "m.zip"
            with zipfile.ZipFile(apk, "w") as z:
                z.write(m, "AndroidManifest.xml")
            r = subprocess.run([aapt2, "dump", "xmltree", str(apk), "--file", "AndroidManifest.xml"],
                               capture_output=True, text=True)
            dump = r.stdout or ""
        if 'package="com.globalbreeze.radio"' not in dump:
            problems.append("包名不是 com.globalbreeze.radio")
        if f"versionCode(0x0101021b)={want_code}" not in dump:
            problems.append(f"versionCode 不等于 {want_code}")
        if "REQUEST_INSTALL_PACKAGES" in dump:
            problems.append("仍包含 REQUEST_INSTALL_PACKAGES")
        if "targetSdkVersion(0x01010270)=36" not in dump:
            problems.append("targetSdk 不是 36")
    else:
        problems.append("无法校验 AAB 清单（aapt2 缺失或清单为空）")
    return problems


def main():
    keep = "--keep" in sys.argv
    acquire("build_play_aab (Play)")
    vc, vn = read_version()
    log(f"📦 Play 合规 AAB 构建: {vn} (code={vc})")

    index_backup = WWW_INDEX.read_bytes()
    manifest_backup = MANIFEST.read_bytes()
    aab_copy = None
    try:
        # 1) 注入 Play 开关
        html = index_backup.decode("utf-8")
        if "<head" not in html:
            raise RuntimeError("index.html 缺少 <head>")
        html_play = re.sub(r"(<head[^>]*>)", r"\1\n    " + FLAG_SCRIPT, html, count=1)
        if FLAG_SCRIPT not in html_play:
            raise RuntimeError("注入 BR_PLAY_BUILD 失败")
        WWW_INDEX.write_text(html_play, encoding="utf-8")

        # 2) 移除受限权限
        mf = manifest_backup.decode("utf-8")
        mf_play = re.sub(
            r"[ \t]*<uses-permission\s+android:name=\"android\.permission\.REQUEST_INSTALL_PACKAGES\"\s*/>\s*\n?",
            "", mf)
        if PERMISSION in mf_play:
            raise RuntimeError("移除 REQUEST_INSTALL_PACKAGES 失败")
        MANIFEST.write_text(mf_play, encoding="utf-8")

        # 3) 同步前端并构建 AAB
        run(["npx", "cap", "sync", "android"], cwd=ROOT, timeout=600)
        run(["/bin/sh", "./gradlew", "bundleRelease"], cwd=ANDROID_DIR, timeout=1800)

        aabs = sorted(BUNDLE_DIR.glob("*.aab"), key=lambda p: p.stat().st_mtime)
        if not aabs:
            raise RuntimeError(f"未找到 AAB 产物: {BUNDLE_DIR}")
        newest = aabs[-1]
        RELEASES.mkdir(exist_ok=True)
        aab_copy = RELEASES / f"寰宇听风-{vn}-play.aab"
        shutil.copy2(newest, aab_copy)
        log(f"\n✅ 已产出 {aab_copy} ({aab_copy.stat().st_size} bytes)")

        # 4) 校验
        aapt2 = find_aapt2()
        problems = verify_aab(aab_copy, vc, aapt2)
        # 签名
        try:
            keytool = str(Path(os.environ.get("JAVA_HOME", "/usr")) / "bin" / "keytool")
            kt = shutil.which("keytool") or keytool
            r = subprocess.run([kt, "-printcert", "-jarfile", str(aab_copy)],
                               capture_output=True, text=True)
            if r.returncode != 0 or "SHA256" not in (r.stdout or ""):
                problems.append("签名校验失败")
        except Exception as e:  # noqa: BLE001
            problems.append(f"签名校验异常: {e}")

        if problems:
            log("\n❌ 校验未通过:")
            for p in problems:
                log(f"  - {p}")
            sys.exit(1)
        log("  ✅ 包名/versionCode/targetSdk 正确")
        log("  ✅ REQUEST_INSTALL_PACKAGES 已移除")
        log("  ✅ BR_PLAY_BUILD 开关已注入")
        log("  ✅ 签名有效")
        log("\n📤 下一步: Play Console → 生产/测试轨道 → 上传该 AAB")
    finally:
        if keep:
            log("⚠️ --keep: 跳过还原（记得手动恢复 www/index.html 与 AndroidManifest.xml）")
        else:
            WWW_INDEX.write_bytes(index_backup)
            MANIFEST.write_bytes(manifest_backup)
            try:
                run(["npx", "cap", "sync", "android"], cwd=ROOT, timeout=600)
                log("↩️ 已还原 www/AndroidManifest 并重新同步 Android 资源")
            except Exception as e:  # noqa: BLE001
                log(f"⚠️ 还原后 cap sync 失败（请手动跑 npx cap sync android）: {e}")


if __name__ == "__main__":
    main()
