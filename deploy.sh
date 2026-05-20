#!/bin/bash
# ========================================
# 寰宇听风 PWA 部署脚本
# 同步 www/ 到服务器 breezeradio.com.cn
# ========================================
set -e

SERVER="ubuntu@43.156.131.60"
TARGET="/var/www/breezeradio/"
SSH_KEY="$HOME/.ssh/tencent-vpn"
WEB_DIR="www"

echo "🚀 部署 寰宇听风 PWA 到 breezeradio.com.cn ..."
echo "   源: $(pwd)/${WEB_DIR}/"
echo "   目标: ${SERVER}:${TARGET}"
echo ""

# 同步文件
rsync -avz --delete \
    -e "ssh -i ${SSH_KEY}" \
    "${WEB_DIR}/" \
    "${SERVER}:${TARGET}"

echo ""
echo "✅ 部署完成！"
echo "   访问: https://breezeradio.com.cn"
