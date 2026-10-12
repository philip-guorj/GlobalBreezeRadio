#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本
#
# 核心思路：
#   Pods 目录已提交进仓库（约 260K），而 Podfile 里的 pod 都是 :path
#   引用 ../../node_modules/@capacitor/ios —— 所以只要 node_modules 存在，
#   用仓库里现成的 Pods 就能构建，**不依赖 pod install**。
#   因此本脚本把 pod install 降级为「尽力而为」，失败不阻断构建。
#
# 唯一必需的一步：npm install（node_modules 无法入库，107M）
#
# 排查：日志搜 [BR-CI]
# ============================================================
set -x

echo "[BR-CI] ===== ci_post_clone 开始 ====="

cd "${CI_WORKSPACE}" || exit 1

export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export LANG=en_US.UTF-8

echo "[BR-CI] pwd  = $(pwd)"
echo "[BR-CI] node = $(command -v node) $(node -v 2>/dev/null)"
echo "[BR-CI] npm  = $(command -v npm)  $(npm -v 2>/dev/null)"
echo "[BR-CI] pod  = $(command -v pod)  $(pod --version 2>/dev/null)"

# ---------- 1) 依赖（唯一必需步骤）----------
if command -v npm >/dev/null 2>&1; then
    npm install --ignore-scripts --no-audit --no-fund 2>&1 | tail -25
    echo "[BR-CI] npm install 退出码 = $?"
else
    echo "[BR-CI] ❌ 找不到 npm，尝试 Homebrew 安装"
    brew install node 2>&1 | tail -5
    npm install --ignore-scripts --no-audit --no-fund 2>&1 | tail -25
    echo "[BR-CI] 重装后 npm install 退出码 = $?"
fi
echo "[BR-CI] node_modules/@capacitor/ios 存在: $(test -d node_modules/@capacitor/ios && echo 是 || echo 否)"

# ---------- 2) 网页资源与配置 ----------
mkdir -p ios/App/App/public
cp -R www/. ios/App/App/public/ && echo "[BR-CI] ✅ public 已生成"
cp capacitor.config.json ios/App/App/capacitor.config.json && echo "[BR-CI] ✅ capacitor.config.json 已生成"

# ---------- 3) pod install：尽力而为，失败不阻断 ----------
cd ios/App || exit 1
if command -v pod >/dev/null 2>&1; then
    pod install 2>&1 | tail -25
    echo "[BR-CI] pod install 退出码 = $?（非 0 也不阻断，Pods 已入库）"
else
    echo "[BR-CI] ⚠️ 无 pod 命令，跳过（依赖已入库的 Pods）"
fi
cd "${CI_WORKSPACE}" || exit 1

# ---------- 4) 校验 ----------
XCCONFIG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"
if [ -f "$XCCONFIG" ]; then
    echo "[BR-CI] ✅ xcconfig 已存在，脚本成功"
    set +x
    exit 0
fi

echo "[BR-CI] ❌ xcconfig 缺失，最后一次尝试 pod install --repo-update"
cd ios/App && pod install --repo-update 2>&1 | tail -25
cd "${CI_WORKSPACE}"

if [ -f "$XCCONFIG" ]; then
    echo "[BR-CI] ✅ 补救成功"
    set +x
    exit 0
fi
echo "[BR-CI] ❌ 仍缺失，构建会失败"
set +x
exit 1
