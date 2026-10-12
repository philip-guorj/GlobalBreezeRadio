#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本（诊断版）
#
# 本版目标：一次构建就定位失败点。
#   · set -x 打开命令追踪，每一步都会打印
#   · 不设 set -e，失败后继续执行，把全部环境信息打完
#   · 只在最后 xcconfig 仍缺失时才 exit 1
#
# 排查：日志里搜 [BR-CI]，看最后一条是哪一步。
# ============================================================
set -x

echo "[BR-CI] ===== ci_post_clone 开始 ====="

cd "${CI_WORKSPACE}" || exit 1

export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export LANG=en_US.UTF-8

echo "[BR-CI] PATH = $PATH"
echo "[BR-CI] pwd  = $(pwd)"
echo "[BR-CI] node = $(command -v node)  $(node -v 2>/dev/null)"
echo "[BR-CI] npm  = $(command -v npm)   $(npm -v 2>/dev/null)"
echo "[BR-CI] pod  = $(command -v pod)   $(pod --version 2>/dev/null)"
echo "[BR-CI] ruby = $(command -v ruby)  $(ruby -v 2>/dev/null | head -1)"

echo "[BR-CI] ---- 仓库根目录 ----"
ls -la | head -25

# ---------- 1) 依赖 ----------
if command -v npm >/dev/null 2>&1; then
    npm install --ignore-scripts --no-audit --no-fund 2>&1 | tail -25
    echo "[BR-CI] npm install 退出码 = $?"
else
    echo "[BR-CI] ❌ 找不到 npm"
fi
echo "[BR-CI] node_modules/@capacitor/ios 是否存在: $(test -d node_modules/@capacitor/ios && echo 是 || echo 否)"

# ---------- 2) 网页资源与配置 ----------
mkdir -p ios/App/App/public
cp -R www/. ios/App/App/public/ && echo "[BR-CI] ✅ public 已生成"
cp capacitor.config.json ios/App/App/capacitor.config.json && echo "[BR-CI] ✅ capacitor.config.json 已生成"

# ---------- 3) Cordova 插件目录 ----------
echo "[BR-CI] ---- capacitor-cordova-ios-plugins ----"
ls -la ios/capacitor-cordova-ios-plugins 2>&1 | head -10

# ---------- 4) pod install ----------
cd ios/App || exit 1
pod install 2>&1 | tail -40
echo "[BR-CI] pod install 退出码 = $?"
cd "${CI_WORKSPACE}" || exit 1

# ---------- 5) 校验 ----------
echo "[BR-CI] ---- Pods 目录 ----"
ls -la ios/App/Pods 2>&1 | head -20

XCCONFIG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"
if [ -f "$XCCONFIG" ]; then
    echo "[BR-CI] ✅ xcconfig 已生成，脚本成功"
    set +x
    exit 0
else
    echo "[BR-CI] ❌ xcconfig 仍缺失 —— 请根据上面的 [BR-CI] 输出定位失败步骤"
    set +x
    exit 1
fi
