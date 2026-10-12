#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本
#
# 背景：ios/.gitignore 忽略了 4 类生成物，GitHub 上一个都没有，
# Xcode Cloud clone 完必须重新生成，否则报
#   "Unable to open base configuration reference file
#    '.../Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig'"
#
#   App/Pods                        → xcconfig（本次报错根因）
#   App/App/public                  → 网页资源
#   App/App/capacitor.config.json   → Capacitor 运行配置
#   capacitor-cordova-ios-plugins   → Cordova 插件（内购）的原生桥接；
#                                     Podfile 会引用它，缺失时 pod install 直接失败
#
# 排查提示：构建日志里应能看到下面的 [BR-CI] 标记。
#   看不到 → 脚本没被 Xcode Cloud 执行（多半是 ci_scripts 位置问题）
#   看得到 → 脚本跑了，看它卡在哪一步
# ============================================================
set -e

echo "[BR-CI] ========== ci_post_clone 开始 =========="
echo "[BR-CI] CI_WORKSPACE = ${CI_WORKSPACE}"

cd "${CI_WORKSPACE}"

# Xcode Cloud 的 PATH 可能不含 node / pod
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export LANG=en_US.UTF-8

if ! command -v node >/dev/null 2>&1; then
    echo "[BR-CI] 未找到 node，尝试 Homebrew 安装…"
    brew install node || { echo "[BR-CI] ❌ 安装 node 失败"; exit 1; }
fi
echo "[BR-CI] node $(node -v) / npm $(npm -v)"

# 注意两点：
#   1) 用 --ignore-scripts：仓库依赖里有 playwright，正常 npm install 会在
#      postinstall 下载上百 MB 浏览器，CI 上容易超时/失败，而 cap sync 并不需要它。
#   2) 不能用 npm ci：package-lock.json 被 .gitignore 忽略、不在仓库里。
echo "[BR-CI] ▶ npm install（忽略 postinstall 脚本）"
npm install --ignore-scripts --no-audit --no-fund

echo "[BR-CI] ▶ npx cap sync ios（会生成 public / config / cordova 插件 / Pods）"
npx cap sync ios || {
    echo "[BR-CI] ⚠️ cap sync 失败，尝试手动兜底"
    mkdir -p ios/App/App/public
    cp -R www/. ios/App/App/public/
    cp capacitor.config.json ios/App/App/capacitor.config.json
    cd ios/App
    pod install --repo-update
    cd "${CI_WORKSPACE}"
}

# ---- 显式校验：xcconfig 必须真的存在 ----
XCCONFIG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"
if [ ! -f "$XCCONFIG" ]; then
    echo "[BR-CI] ❌ 仍未生成 $XCCONFIG"
    echo "[BR-CI] Pods 目录内容："
    ls -la ios/App/Pods 2>&1 | head -20
    echo "[BR-CI] 尝试直接 pod install 补救…"
    cd ios/App
    pod install --repo-update
    cd "${CI_WORKSPACE}"
fi

if [ -f "$XCCONFIG" ]; then
    echo "[BR-CI] ✅ $XCCONFIG 已生成"
else
    echo "[BR-CI] ❌ 补救后仍缺失，构建必定失败；请检查上面 pod 的输出"
    exit 1
fi

echo "[BR-CI] ========== ci_post_clone 完成 =========="
