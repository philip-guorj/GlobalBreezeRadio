#!/bin/bash
# 一键推送 BreezeRadio 到 iPhone 真机（CoreDevice 自愈 → 等设备 → 安装 → 启动）
# 用法：./scripts/push_to_iphone.sh [App.app路径]
#   不带参数时自动找最新产物：优先 CLI 构建目录，其次 Xcode 界面 DerivedData
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="BreezeRadio"

# 1) CoreDevice 自愈：devicectl 不通就重启系统服务
if ! xcrun devicectl list devices >/dev/null 2>&1; then
  echo "CoreDevice 不在线，重启服务..."
  sudo -n launchctl kickstart -k system/com.apple.CoreDevice 2>/dev/null \
    || sudo launchctl kickstart -k system/com.apple.CoreDevice
  sleep 5
fi

# 2) 找连接中的真机
DEV="$(xcrun devicectl list devices 2>/dev/null | grep -E 'connected|available' | grep 'physical' | tr -s ' ' | awk '{print $2}' | head -1)"
[ -n "$DEV" ] || { echo "❌ 没有可用真机（USB 连接或同 Wi-Fi/Tailscale 可达）"; exit 1; }
echo "设备: $DEV"

# 3) 定位 App.app
APP="${1:-}"
if [ -z "$APP" ]; then
  CLI_APP="$ROOT/build/derived_cli/Build/Products/Debug-iphoneos/App.app"
  GUI_APP="$(ls -dt "$HOME"/Library/Developer/Xcode/DerivedData/App-*/Build/Products/Debug-iphoneos/App.app 2>/dev/null | head -1)"
  if [ -d "$CLI_APP" ]; then APP="$CLI_APP"; elif [ -n "$GUI_APP" ]; then APP="$GUI_APP"; else
    echo "❌ 找不到 App.app，请先构建（./scripts/build_ios_cli.sh 或 Xcode 界面 Run 一次设备）"; exit 1; fi
fi
[ -d "$APP" ] || { echo "❌ $APP 不存在"; exit 1; }
echo "安装: $APP"

# 4) 安装 + 启动
xcrun devicectl device install app --device "$DEV" "$APP" | grep -E 'bundleID|installationURL|ERROR'
xcrun devicectl device process launch --device "$DEV" "$BUNDLE" | tail -1
