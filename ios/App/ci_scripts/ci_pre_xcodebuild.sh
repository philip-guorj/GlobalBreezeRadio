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

# 两个都要打：实测 App.xcodeproj 与 Pods.xcodeproj 的
# defaultConfigurationName 均为 Release，未指定 -configuration 时
# xcodebuild 用的是 Release，只改 debug 那份完全无效（这是上一版失败原因）。
for CFG in "ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig" \
           "ios/App/Pods/Target Support Files/Pods-App/Pods-App.release.xcconfig"; do
    if [ ! -f "$CFG" ]; then
        echo "[BR-CI] ⚠️ 不存在: $CFG"
        continue
    fi
    if grep -q "CODE_SIGNING_ALLOWED" "$CFG"; then
        echo "[BR-CI] 已有签名设置，跳过: $CFG"
    else
        printf '\n// Xcode Cloud: 临时签名下关闭签名要求（仅 CI，不改动工程文件）\nCODE_SIGNING_ALLOWED = NO\nCODE_SIGNING_REQUIRED = NO\n' >> "$CFG"
        echo "[BR-CI] ✅ 已追加签名设置: $CFG"
    fi
    echo "[BR-CI] ---- $CFG 尾部 ----"
    tail -3 "$CFG"
done

echo "[BR-CI] ===== ci_pre_xcodebuild 完成 ====="
set +x
exit 0
