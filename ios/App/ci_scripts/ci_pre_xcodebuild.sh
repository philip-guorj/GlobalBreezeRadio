#!/bin/sh
# ============================================================
# Xcode Cloud — xcodebuild 之前执行
#
# 解决的问题：
#   Xcode Cloud 的 Build action 使用临时签名（CODE_SIGN_IDENTITY=-），
#   而工程是 Automatic signing + 后台音频 entitlements，两者冲突：
#     error: "App" has entitlements that require signing with a
#            development certificate.
#     error: No profiles for 'com.globalbreeze.radio' were found.
#   本地实测：追加 CODE_SIGNING_ALLOWED=NO / CODE_SIGNING_REQUIRED=NO 后
#   BUILD SUCCEEDED。
#
# 做法：
#   只把这两项追加进 Pods 的 debug xcconfig（它是 App target 的 base
#   configuration）。不修改 App.xcodeproj，因此本地/真机签名不受影响。
#
# 注意：
#   · 这里只处理 debug（Xcode Cloud 的 Build action 用 Debug）。
#     若以后启用 Archive action，不要对 release 做同样处理，否则无法签名。
#   · 正式上架前仍需配置好自动签名（Xcode 登录开发者账号 + 选择团队）。
# ============================================================
set -x

echo "[BR-CI] ===== ci_pre_xcodebuild 开始 ====="

# $CI_WORKSPACE 实测为空，用 git 定位仓库根
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "${ROOT}" ] || [ ! -f "${ROOT}/package.json" ]; then
    ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
fi
echo "[BR-CI] 仓库根 = ${ROOT}"
cd "${ROOT}" || exit 1

CFG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"

if [ ! -f "$CFG" ]; then
    echo "[BR-CI] ⚠️ 找不到 $CFG，跳过（构建可能仍因签名失败）"
    set +x
    exit 0
fi

if grep -q "CODE_SIGNING_ALLOWED" "$CFG"; then
    echo "[BR-CI] 已包含签名设置，跳过"
else
    printf '\n// Xcode Cloud: 临时签名下关闭签名要求（仅 CI，不改动工程文件）\nCODE_SIGNING_ALLOWED = NO\nCODE_SIGNING_REQUIRED = NO\n' >> "$CFG"
    echo "[BR-CI] ✅ 已追加签名设置到 $CFG"
fi

echo "[BR-CI] ---- 追加后的尾部 ----"
tail -5 "$CFG"

echo "[BR-CI] ===== ci_pre_xcodebuild 完成 ====="
set +x
exit 0
