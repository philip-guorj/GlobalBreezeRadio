#!/bin/bash
# ========================================
# 寰宇听风 PWA 部署脚本
# 同步 www/ 到服务器 breezeradio.com.cn
# ========================================
set -e

SERVER="ubuntu@43.159.51.5"
TARGET="/var/www/breezeradio/"
SSH_KEY="$HOME/.ssh/tencent-vpn"
WEB_DIR="www"

echo "🚀 部署 寰宇听风 PWA 到 breezeradio.com.cn ..."
echo "   源: $(pwd)/${WEB_DIR}/"
echo "   目标: ${SERVER}:${TARGET}"
echo ""

# 同步文件
# ⚠️ 必须排除 server/ ：--delete 会删除目标目录里所有不在 www/ 中的文件，
#    曾因此把后台 admin_server.py + admin_templates 整个删掉，导致 br-admin 服务
#    CHDIR 失败、无限重启、管理后台 502。exclude 同时可保护这些目录不被删除。
# ⚠️ 必须加 --chmod ：本地仓库部分文件是 700（仅属主可读），rsync -a 会原样带上，
#    导致 nginx(www-data) 读不到这些 .js 而 403。强制设为 目录755 / 文件644。
rsync -avz --delete \
    --chmod=D755,F644 \
    --exclude 'server/' \
    --exclude 'releases/' \
    -e "ssh -i ${SSH_KEY}" \
    "${WEB_DIR}/" \
    "${SERVER}:${TARGET}"

echo ""
echo "✅ 部署完成！"
echo "   访问: https://breezeradio.com.cn"
