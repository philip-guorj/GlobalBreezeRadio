#!/bin/sh
# ============================================================
# Xcode Cloud — clone 之后执行的构建脚本
#
# 为什么必须有这个脚本：
# ios/.gitignore 忽略了下面 4 类「生成物」，它们都不在 GitHub 上，
# Xcode Cloud clone 完不会自动产生，必须本地重新生成：
#
#   App/Pods                       → 缺 Pods-App.debug.xcconfig 就会报
#                                    "Unable to open base configuration
#                                     reference file"（本次报错的根因）
#   App/App/public                 → 缺网页资源，装出来是空白 App
#   App/App/capacitor.config.json  → 缺 Capacitor 运行配置
#   capacitor-cordova-ios-plugins  → 缺 Cordova 插件（如 cordova-plugin-purchase）
#                                    的原生桥接代码，内购会失效
#
# `npx cap sync ios` = cap copy（生成 public + cordova 插件文件）
#                    + cap update（pod install，生成 Pods 与 xcconfig）
# 一条命令覆盖上面全部四项，因此不要在 CI 上只跑 pod install。
# ============================================================
set -e

echo "▶ CI_WORKSPACE = ${CI_WORKSPACE}"
cd "${CI_WORKSPACE}"

# Xcode Cloud 的 PATH 可能不含 node，补上常见安装位置
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

if ! command -v node >/dev/null 2>&1; then
    echo "⚠️ 未找到 node，尝试用 Homebrew 安装…"
    brew install node || { echo "❌ 安装 node 失败"; exit 1; }
fi
echo "▶ node $(node -v) / npm $(npm -v)"

# 安装依赖（含 @capacitor/cli、cordova-plugin-purchase）
# 注意：package-lock.json 被 .gitignore 忽略、不在仓库里，
# 所以这里必须用 npm install，不能用 npm ci（npm ci 会因缺 lock 文件直接失败）。
npm install

# 重新生成所有被 gitignore 的 iOS 工程内容
npx cap sync ios

echo "✅ ci_post_clone 完成"
