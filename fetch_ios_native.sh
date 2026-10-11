#!/usr/bin/env bash
# ============================================================
# 任务1：取回 iOS 原生配置  (服务器: ubuntu@43.159.51.5)
# 远程: /var/www/breezeradio/ios-native/
#   实际文件（2026-10-10 核实）:
#     - AppDelegate.swift          2172B  后台音频，整体覆盖
#     - Info.plist-additions.xml    502B  待合并片段（不可整体覆盖 Info.plist）
#     - README.md                  1494B  套用说明（行动列表未记载，需阅读）
#   注意: 服务器上没有 sync-web.sh（与行动列表描述不符）
# ============================================================
set -e
cd "$(dirname "$0")"

KEY="${TENCVPN_KEY:-$HOME/.ssh/tencent-vpn}"
SERVER="${IOS_SERVER:-ubuntu@43.159.51.5}"
REMOTE="/var/www/breezeradio/ios-native"
DEST="ios-native"

# 1. 认证方式：优先私钥，缺失则回退密码认证
SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)
if [ -f "$KEY" ]; then
  chmod 600 "$KEY" 2>/dev/null || true
  SSH_OPTS+=(-i "$KEY")
  echo "🔑 使用私钥: $KEY"
else
  echo "⚠️  未找到私钥 $KEY → 回退密码认证（会提示输入服务器密码）"
fi

# 2. 取回全部文件
mkdir -p "$DEST"
echo "🔌 scp  $SERVER:$REMOTE/*  →  ./$DEST/"
scp "${SSH_OPTS[@]}" "$SERVER:$REMOTE/*" "$DEST/"

echo
# 清理 scp 产生的 macOS AppleDouble 元数据文件（._*，无实际内容）
find "$DEST" -name '._*' -delete 2>/dev/null || true

echo "✅ 已取回至 $DEST/，内容核对："
ls -la "$DEST"

# 3. 打印 README（套用说明，务必先看）
if [ -f "$DEST/README.md" ]; then
  echo
  echo "================ ios-native/README.md ================"
  cat "$DEST/README.md"
  echo "====================================================="
fi
