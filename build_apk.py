#!/usr/bin/env python3
"""
构建 APK 完整流程：同步版本号 → cap sync → gradlew assembleRelease → bundleRelease
用法: python build_apk.py

跨平台（macOS / Linux / Windows）：命令统一走 shell=True（Windows 自动 cmd.exe /c，
POSIX 自动 /bin/sh -c），Gradle 包装器按平台选 gradlew.bat / ./gradlew。
Android SDK 由 gradle 自行从 ANDROID_HOME 或 android/local.properties 的 sdk.dir 解析。
"""
import os
import re
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认 GBK，强制 UTF-8 输出，避免日志含中文/特殊字符时 UnicodeEncodeError 崩溃
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).parent
ANDROID_DIR = ROOT / "android"

sys.path.insert(0, str(ROOT / "scripts"))
from build_lock import acquire  # noqa: E402

# 「已沙箱化」的 www/ 特征。生产包绝不能包含沙箱**交换/改写**后的内容
# （2026-10-17 事故：沙箱构建 swap_www_in 换 www/ 期间，本脚本 cap sync
# 把 dev 域名 + &sb=token + sandbox-bridge.js 打进了生产包）。
#
# 注意（2026-10-31 修正）：index.html 里的 sandbox-bridge.js 与 &sb= token 是
# **正常产品内容**——生产 web 的 API 域名本就是 dev（api-manager.js），靠沙箱桥
# 给 dev 请求补 token；据此判定会对每次生产构建永久误报。真正的沙箱交换特征是
# deploy_sandbox._rewrite_domain 把生产域名改写成 dev 域名，以 settings.js /
# iap-apple.js 里的法务 URL 为锚点精确判别。
SANDBOX_SWAP_MARKERS = {
    "dev.breezeradio.com.cn/privacy/": "法务 URL 已被改写为 dev 域名（沙箱交换态）",
}
# 生产内容必须保留的生产域名锚点（被沙箱改写后会消失）
PROD_DOMAIN_ANCHORS = ("settings.js", "iap-apple.js")


def assert_www_is_production():
    """cap sync 前守卫：仓库 www/ 必须是生产内容，否则拒绝构建。"""
    index = ROOT / "www" / "index.html"
    if not index.exists():
        sys.exit(f"[ERROR] 找不到 {index}")
    hit = []
    for fname in PROD_DOMAIN_ANCHORS:
        p = ROOT / "www" / fname
        if not p.exists():
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        for marker, desc in SANDBOX_SWAP_MARKERS.items():
            if marker in txt:
                hit.append(f"{fname}: {desc}")
        if "https://breezeradio.com.cn" not in txt:
            hit.append(f"{fname}: 缺生产域名锚点（www/ 可能被沙箱改写）")
    if hit:
        sys.exit(
            "[ERROR] 仓库 www/ 看起来是「沙箱版」（命中：" + "；".join(hit) + "）。\n"
            "        已阻止用它构建生产包。可能沙箱构建（build_sandbox_apk.py）正在"
            "换 www/ 且尚未还原，请等它结束、确认 www/ 为生产内容后重试。")
    print("[OK] www/ 生产内容校验通过（法务 URL 为生产域名、无沙箱改写特征）")

# 关键修复：CodeBuddy 通过 NODE_OPTIONS 注入 node-language-shim.cjs，
# 它会劫持 Node 的 fs.rmdir → 转成 Windows 回收站(trash)操作，
# 目标目录不存在时报 "系统找不到指定的文件"，导致 npx cap sync 必挂。
# 因此运行 cap sync 前必须清空 NODE_OPTIONS。
def _clean_env():
    env = os.environ.copy()
    for k in ("NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS"):
        env.pop(k, None)
    return env


import time

LOG_DIR = ROOT / "tmp"
LOG_DIR.mkdir(exist_ok=True)

# 每步超时（秒）：sync_version 120s / cap sync 600s / gradle 900s
STEP_TIMEOUTS = {
    "sync_version": 120,
    "cap_sync": 600,
    "gradle": 900,
}


def run(cmd, cwd=None, step="", timeout=None):
    """执行命令，实时打印输出，超时保护，输出落日志"""
    timeout = timeout or STEP_TIMEOUTS.get(step, 600)
    log_file = LOG_DIR / f"build_{step or 'cmd'}.log"
    print(f"\n>>> {cmd}  (超时 {timeout}s, 日志: {log_file.name})", flush=True)
    t0 = time.time()
    # cap sync 必须绕过 CodeBuddy 的 NODE_OPTIONS shim（见 _clean_env 注释）
    env = _clean_env() if step == "cap_sync" else None
    try:
        with open(log_file, "w", encoding="utf-8") as f:
            # shell=True 本身就会在 Windows 走 cmd.exe /c、在 POSIX 走 /bin/sh -c，
            # 不能再手写 "cmd /c"（那样脚本只能在 Windows 上跑）。
            r = subprocess.run(
                cmd, shell=True, cwd=str(cwd or ROOT), env=env,
                stdout=f, stderr=subprocess.STDOUT, timeout=timeout,
            )
        dur = time.time() - t0
        print(f"    完成 exit={r.returncode} 耗时={dur:.1f}s", flush=True)
        # 打印日志尾部供快速查看
        lines = log_file.read_text(encoding="utf-8", errors="replace").strip().splitlines()
        for l in lines[-8:]:
            print("    | " + l, flush=True)
        if r.returncode != 0:
            print(f"[ERROR] 命令失败，退出码: {r.returncode}，完整日志见 {log_file}")
            sys.exit(1)
        return r
    except subprocess.TimeoutExpired:
        print(f"[ERROR] 命令超时(>{timeout}s)，已终止！日志见 {log_file}")
        sys.exit(1)


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--sandbox", action="store_true", help="沙箱构建：用独立签名（与生产隔离）+ 包名加 -sandbox 后缀")
    args = parser.parse_args()
    label = "沙箱" if args.sandbox else "生产"
    acquire(f"build_apk ({label})")
    print("=" * 60)
    print(f"构建 APK 完整流程（{label}签名）")
    print("=" * 60)

    # 1. 同步版本号
    print("\n[1/4] 同步版本号...")
    run(f'"{sys.executable}" scripts/sync_version.py', step="sync_version")

    # 2. Capacitor 同步（cap sync 只认仓库 www/，先确保它是生产内容）
    print("\n[2/4] Capacitor 同步...")
    assert_www_is_production()
    run("npx cap sync android", step="cap_sync")

    # 3. Gradle 构建 Release APK...
    print("\n[3/4] Gradle 构建 Release APK...")
    gradle = "gradlew.bat" if sys.platform == "win32" else "./gradlew"
    if sys.platform != "win32":
        # POSIX 下 gradlew 需可执行位（git 通常已带，缺失时补上）
        try:
            os.chmod(ANDROID_DIR / "gradlew", 0o755)
        except OSError:
            pass
    gradle_cmd = f"{gradle} assembleRelease --console=plain"
    if args.sandbox:
        # 沙箱：独立签名（build.gradle 读 BR_SANDBOX_SIGN 环境变量选 sandbox signingConfig）
        # + 包名 -sandbox 后缀（build.gradle 读 -PBR_APP_ID_SUFFIX 加到 applicationId，与生产包并存互不覆盖）
        # + 更新域名指向沙箱（build.gradle 读 -PBR_UPDATE_HOST，原生桥 getUpdateHost() 注入 WebView）
        os.environ["BR_SANDBOX_SIGN"] = "true"
        os.environ["BR_SANDBOX_STORE_PASSWORD"] = os.environ.get("BR_SANDBOX_STORE_PASSWORD", "breeze-sandbox-2026")
        os.environ["BR_SANDBOX_KEY_PASSWORD"] = os.environ.get("BR_SANDBOX_KEY_PASSWORD", "breeze-sandbox-2026")
        gradle_cmd += " -PBR_APP_ID_SUFFIX=.sandbox -PBR_UPDATE_HOST=https://dev.breezeradio.com.cn"
    run(gradle_cmd, cwd=ANDROID_DIR, step="gradle")

    # 3.5 沙箱：追加 v1(JAR) 签名（AGP 8 默认只 v2，Android 7 不认 v2 → 必须 v1+v2 双签）
    if args.sandbox:
        print("\n[3.5/4] 追加 v1 签名（兼容 Android 7）...")
        apk_dir = ANDROID_DIR / "app" / "build" / "outputs" / "apk" / "release"
        apk_files = list(apk_dir.glob("*.apk"))
        if apk_files:
            apk = apk_files[0]
            apksigner = ANDROID_DIR / "gradlew"  # 用 sdk 自带 apksigner
            # 找 apksigner（build-tools 最新）
            bt_dir = os.path.expanduser("~/Library/Android/sdk/build-tools")
            if os.path.isdir(bt_dir):
                bts = sorted([d for d in os.listdir(bt_dir) if os.path.isdir(os.path.join(bt_dir, d))], reverse=True)
                if bts:
                    apksigner = os.path.join(bt_dir, bts[0], "apksigner")
            keystore = ANDROID_DIR / "keystore" / "breeze-sandbox.jks"
            store_pass = os.environ.get("BR_SANDBOX_STORE_PASSWORD", "breeze-sandbox-2026")
            key_pass = os.environ.get("BR_SANDBOX_KEY_PASSWORD", "breeze-sandbox-2026")
            # apksigner 默认 v1+v2 双签
            r = run(f'"{apksigner}" sign --ks "{keystore}" --ks-pass "pass:{store_pass}" --key-pass "pass:{key_pass}" --v1-signing-enabled true --v2-signing-enabled true --out "{apk}" "{apk}"', step="apksigner_v1")
            print(f"v1 签名追加完成: {apk.name}")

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
    run(f"{gradle} bundleRelease --console=plain", cwd=ANDROID_DIR, step="gradle")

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