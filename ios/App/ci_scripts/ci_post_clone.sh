#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本
#
# 为什么需要：ios/.gitignore 忽略了这些生成物，GitHub 上都没有：
#   App/Pods                        → 缺 xcconfig 就报 "Unable to open base
#                                     configuration reference file"
#   App/App/public                  → 网页资源（否则装出来是空白 App）
#   App/App/capacitor.config.json   → Capacitor 运行配置
#   node_modules                    → Podfile 用 :path 直接引用它，pod install 必需
#
# 设计原则：只用 npm install + pod install 两个标准命令，
# 不依赖 npx cap（CI 上解析/网络问题较多）。
# capacitor-cordova-ios-plugins 已改为入库（仅 88K），因此无需 cap sync 生成。
#
# 排查：日志中搜索 [BR-CI]
#   看不到 → 脚本没被执行（ci_scripts 位置问题）
#   看得到 → 看它停在哪一步
# ============================================================
set -e

echo "[BR-CI] ========== ci_post_clone 开始 =========="
echo "[BR-CI] CI_WORKSPACE = ${CI_WORKSPACE}"

cd "${CI_WORKSPACE}"

export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export LANG=en_US.UTF-8

if ! command -v node >/dev/null 2>&1; then
    echo "[BR-CI] 未找到 node，尝试 Homebrew 安装…"
    brew install node || { echo "[BR-CI] ❌ 安装 node 失败"; exit 1; }
fi
echo "[BR-CI] node $(node -v) / npm $(npm -v)"

# 1) 依赖：--ignore-scripts 跳过 playwright 下载浏览器（CI 上易超时且本步骤不需要）
#    不能用 npm ci：package-lock.json 被 .gitignore 忽略、不在仓库里
echo "[BR-CI] ▶ npm install"
npm install --ignore-scripts --no-audit --no-fund

# 2) 网页资源 + Capacitor 配置（两者都被 gitignore，这里手工生成）
echo "[BR-CI] ▶ 生成 App/App/public 与 capacitor.config.json"
mkdir -p ios/App/App/public
cp -R www/. ios/App/App/public/
cp capacitor.config.json ios/App/App/capacitor.config.json

# 3) Cordova 插件目录（已入库，做一次存在性检查）
if [ ! -d "ios/capacitor-cordova-ios-plugins" ]; then
    echo "[BR-CI] ⚠️ 缺少 ios/capacitor-cordova-ios-plugins，尝试 cap sync 补救"
    ./node_modules/.bin/cap sync ios || true
fi

# 4) pod install —— 生成 Pods 与 xcconfig
echo "[BR-CI] ▶ pod install"
cd ios/App
pod install
cd "${CI_WORKSPACE}"

# 5) 显式校验
XCCONFIG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"
if [ -f "$XCCONFIG" ]; then
    echo "[BR-CI] ✅ $XCCONFIG 已生成"
else
    echo "[BR-CI] ❌ 缺失 $XCCONFIG；Pods 目录如下："
    ls -la ios/App/Pods 2>&1 | head -20
    exit 1
fi

echo "[BR-CI] ========== ci_post_clone 完成 =========="
