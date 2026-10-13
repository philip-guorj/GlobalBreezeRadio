#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本
#
# ⚠️ 两个已实测确认的环境事实：
#   1) $CI_WORKSPACE 在 Xcode Cloud 上是【空值】，不能依赖它 cd
#      （脚本实际运行在 ci_scripts 所在目录，即 ios/App/）
#   2) Xcode Cloud 默认【没有 node】，需 brew install node（约 1 分钟）
#
# 因此本脚本用 git rev-parse 定位仓库根，再用相对路径兜底。
#
# Pods 已入库，且 Podfile 用 :path 引用 node_modules，
# 所以只要 npm install 成功即可构建，pod install 仅作尽力而为。
#
# 排查：日志搜 [BR-CI]
# ============================================================
set -x

export HOMEBREW_NO_AUTO_UPDATE=1
export HOMEBREW_NO_ENV_HINTS=1
export HOMEBREW_NO_INSTALL_CLEANUP=1

echo "[BR-CI] ===== ci_post_clone 开始 ====="
echo "[BR-CI] CI_WORKSPACE = '${CI_WORKSPACE}'（可能为空，不能依赖）"

# ---------- 0) 定位仓库根 ----------
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
echo "[BR-CI] 脚本目录 = ${SCRIPT_DIR}"

ROOT=""
if [ -n "${CI_WORKSPACE}" ] && [ -f "${CI_WORKSPACE}/package.json" ]; then
    ROOT="${CI_WORKSPACE}"
else
    ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
fi
if [ -z "${ROOT}" ] || [ ! -f "${ROOT}/package.json" ]; then
    ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
fi

echo "[BR-CI] 仓库根 = ${ROOT}"
cd "${ROOT}" || exit 1
echo "[BR-CI] 当前目录 = $(pwd)"
echo "[BR-CI] www 存在: $(test -d www && echo 是 || echo 否)"
echo "[BR-CI] package.json 存在: $(test -f package.json && echo 是 || echo 否)"

export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export LANG=en_US.UTF-8
echo "[BR-CI] node = $(command -v node) $(node -v 2>/dev/null)"
echo "[BR-CI] npm  = $(command -v npm)  $(npm -v 2>/dev/null)"

# ---------- 1) node（CI 默认没有）----------
if ! command -v node >/dev/null 2>&1; then
    echo "[BR-CI] 未找到 node，brew install node…"
    brew install node 2>&1 | tail -8
    echo "[BR-CI] brew 退出码 = $?"
    hash -r 2>/dev/null
fi
echo "[BR-CI] 安装后 node = $(node -v 2>/dev/null) / npm = $(npm -v 2>/dev/null)"

# ---------- 2) 依赖（唯一必需步骤）----------
npm install --ignore-scripts --no-audit --no-fund 2>&1 | tail -15
echo "[BR-CI] npm install 退出码 = $?"
echo "[BR-CI] node_modules/@capacitor/ios 存在: $(test -d node_modules/@capacitor/ios && echo 是 || echo 否)"

# ---------- 2.5) 修复 Pods 脚本可执行权限 ----------
# 背景：Pods 已入库，但 .sh（如 Pods-App-frameworks.sh）以 644 进入 git，
#       全新 checkout 后无 +x 位，[CP] Embed Pods Frameworks 阶段会报
#       "Permission denied" 导致 exit 65。这里兜底 chmod +x（幂等）。
find ios/App/Pods -name '*.sh' -exec chmod +x {} + 2>/dev/null
echo "[BR-CI] Pods .sh 可执行权限已兜底: $(find ios/App/Pods -name '*.sh' 2>/dev/null | head -1)"

# ---------- 3) 网页资源 + 插件资产（关键）----------
# 必须用 cap copy，不能用裸 cp www/.：
#   cap copy 会把 www 复制到 public，并把 Cordova 插件（cordova-plugin-purchase）
#   的 web 资产 + cordova.js / cordova_plugins.js 一并拷入。
#   否则打包出的 App 里 window.CdvPurchase 不存在，IAP 在真机完全无法工作。
if [ -x ./node_modules/.bin/cap ]; then
    ./node_modules/.bin/cap copy ios 2>&1 | tail -15
    echo "[BR-CI] ✅ cap copy 完成（含 Cordova 插件资产）"
else
    echo "[BR-CI] ⚠️ 未找到 cap，回退裸 cp（IAP 插件资产可能缺失！）"
    mkdir -p ios/App/App/public
    cp -R www/. ios/App/App/public/
fi

# config.xml：Cordova 兼容需要；已入库则跳过（cap copy 不生成它）
if [ ! -f "ios/App/App/config.xml" ]; then
    echo "[BR-CI] ⚠️ config.xml 缺失，尝试 cap copy 兜底"
    ./node_modules/.bin/cap copy ios 2>&1 | tail -10
    echo "[BR-CI] 生成后 config.xml 存在: $(test -f ios/App/App/config.xml && echo 是 || echo 否)"
else
    echo "[BR-CI] ✅ config.xml 已存在（已入库）"
fi

# ---------- 4) pod install：尽力而为 ----------
cd ios/App || exit 1
if command -v pod >/dev/null 2>&1; then
    pod install 2>&1 | tail -20
    echo "[BR-CI] pod install 退出码 = $?（非 0 不阻断，Pods 已入库）"
else
    echo "[BR-CI] ⚠️ 无 pod 命令，跳过"
fi
cd "${ROOT}" || exit 1

# ---------- 5) 关闭签名要求（仅 CI）----------
# 背景与本地实测结论见 ci_pre_xcodebuild.sh：
#   CI 用临时签名 + 工程 Automatic signing → "requires a development certificate"
#   追加 CODE_SIGNING_ALLOWED=NO / CODE_SIGNING_REQUIRED=NO 后 BUILD SUCCEEDED
# 这里再补一次，作为 pre-xcodebuild 未被执行时的兜底（追加前先检查，幂等）。
# 只改 Pods 的 xcconfig，不动 App.xcodeproj，本地签名不受影响。
# 两个都要打：defaultConfigurationName 为 Release，只改 debug 无效
for SCCFG in "ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig" \
             "ios/App/Pods/Target Support Files/Pods-App/Pods-App.release.xcconfig"; do
    if [ ! -f "$SCCFG" ]; then
        echo "[BR-CI] ⚠️ xcconfig 不存在: $SCCFG"
        continue
    fi
    if grep -q "CODE_SIGNING_ALLOWED" "$SCCFG"; then
        echo "[BR-CI] 签名设置已存在，跳过: $SCCFG"
    else
        printf '\n// Xcode Cloud: 临时签名下关闭签名要求（仅 CI，不改动工程文件）\nCODE_SIGNING_ALLOWED = NO\nCODE_SIGNING_REQUIRED = NO\n' >> "$SCCFG"
        echo "[BR-CI] ✅ 已追加签名设置: $SCCFG"
    fi
done

# ---------- 6) 校验 ----------
# 注意：这里必须显式定义路径。上一版曾误用未初始化的 $XCCONFIG，导致明明全部
# 成功却走到"xcconfig 缺失"分支并以 exit 1 结束（CI 记录为脚本失败）。
XCCONFIG_DEBUG="ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"
XCCONFIG_RELEASE="ios/App/Pods/Target Support Files/Pods-App/Pods-App.release.xcconfig"
if [ -f "$XCCONFIG_DEBUG" ] && [ -f "$XCCONFIG_RELEASE" ]; then
    echo "[BR-CI] ✅ debug/release xcconfig 均已存在，脚本成功"
    set +x
    exit 0
fi
echo "[BR-CI] ❌ xcconfig 缺失（debug 存在: $(test -f "$XCCONFIG_DEBUG" && echo 是 || echo 否)，"
echo "                release 存在: $(test -f "$XCCONFIG_RELEASE" && echo 是 || echo 否)）"
ls -la ios/App/Pods 2>&1 | head -10
set +x
exit 1
