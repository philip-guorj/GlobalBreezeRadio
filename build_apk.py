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

# 「已沙箱化」的 www/ 特征。生产包绝不能包含这些（2026-10-17 事故：
# 沙箱构建 swap_www_in 换 www/ 期间，本脚本 cap sync 把 dev 域名 + &sb=token
# + sandbox-bridge.js 打进了生产包）。
# 注意：www/sw.js 里合法地出现 dev.breezeradio.com.cn（仅沙箱域名才追加 token），
# 所以不按 dev 域名泛判，只认沙箱注入特征。
SANDBOX_INDEX_MARKERS = {
    "sandbox-bridge.js": "沙箱桥引用",
    "&sb=": "沙箱 token 参数",
}


def assert_www_is_production():
    """cap sync 前守卫：仓库 www/ 必须是生产内容，否则拒绝构建。"""
    index = ROOT / "www" / "index.html"
    if not index.exists():
        sys.exit(f"[ERROR] 找不到 {index}")
    html = index.read_text(encoding="utf-8", errors="replace")
    # 先剥掉 HTML 注释再判定：注释里出现 "sandbox-bridge.js" 只是文字说明
    # （sandbox-media-fix.js 上方那句），并非真的引用；不剥就会误杀生产构建。
    html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
    hit = [name for marker, name in SANDBOX_INDEX_MARKERS.items() if marker in html]
    proxy = ROOT / "www" / "proxy-config.js"
    if proxy.exists() and "dev.breezeradio.com.cn" in proxy.read_text(
            encoding="utf-8", errors="replace"):
        hit.append("proxy-config.js 指向 dev 域名")
    if hit:
        sys.exit(
            "[ERROR] 仓库 www/ 看起来是「沙箱版」（命中：" + "、".join(hit) + "）。\n"
            "        已阻止用它构建生产包。可能沙箱构建（build_sandbox_apk.py）正在"
            "换 www/ 且尚未还原，请等它结束、确认 www/ 为生产内容后重试。")
    print("[OK] www/ 生产内容校验通过（无沙箱桥 / 无 &sb= token / 非 dev 域名）")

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
    acquire("build_apk (生产)")
    print("=" * 60)
    print("构建 APK 完整流程")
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
    run(f"{gradle} assembleRelease --console=plain", cwd=ANDROID_DIR, step="gradle")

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