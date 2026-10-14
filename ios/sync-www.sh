#!/bin/sh
# 每次 Xcode 编译前，把最新 www 同步进 iOS 工程。
# 设计原则：永不拖垮构建——任何异常只告警并 exit 0，
# 构建始终使用 public 中已有的资源（通常已是最新）。

log() { echo "sync-www: $*"; }

# 定位仓库根：向上查找 capacitor.config.*
ROOT=""
if [ -n "$PROJECT_DIR" ]; then
  for d in "${PROJECT_DIR}/../../.." "${PROJECT_DIR}/../.." "${PROJECT_DIR}/.." "${PROJECT_DIR}"; do
    if [ -f "$d/capacitor.config.json" ] || [ -f "$d/capacitor.config.ts" ]; then
      ROOT="$d"; break
    fi
  done
fi
# 回退：从脚本文件位置（ios/sync-www.sh）向上找
if [ -z "$ROOT" ]; then
  HERE=$(cd "$(dirname "$0")" 2>/dev/null && pwd)
  for d in "$HERE" "$HERE/.." "$HERE/../.." "$HERE/../../.."; do
    if [ -f "$d/capacitor.config.json" ] || [ -f "$d/capacitor.config.ts" ]; then
      ROOT="$d"; break
    fi
  done
fi

if [ -z "$ROOT" ]; then
  log "未找到仓库根(capacitor.config.*)，跳过"
  exit 0
fi

SRC="$ROOT/www"
DST="$ROOT/ios/App/App/public"

if [ ! -d "$SRC" ]; then log "找不到 $SRC，跳过"; exit 0; fi
if [ ! -d "$DST" ]; then log "找不到 $DST，请先 npx cap sync ios 初始化，跳过"; exit 0; fi

# 优先 rsync（快、可删旧文件）；失败或不可用时回退 cp。
#
# ⚠️ 关键：public/ 里除了 www 的副本，还有 Capacitor 生成的 Cordova 插件文件：
#    cordova.js / cordova_plugins.js / plugins/
# 它们不在 www/ 中，绝不能被清掉，否则所有 Cordova 插件失效 ——
# 例如 cordova-plugin-purchase 的 window.CdvPurchase 丢失，内购与「恢复已购」
# 会直接报“当前环境不支持”。
# 因此：--delete 必须配合 --exclude 保护这些文件；回退分支也不能 rm -rf 整个目录。
# 所有失败均只告警，不返回非零，避免中断 Xcode 构建。
RSYNC_EXCLUDES="--exclude=cordova.js --exclude=cordova_plugins.js --exclude=plugins"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete $RSYNC_EXCLUDES "$SRC/" "$DST/" 2>/dev/null
  if [ $? -ne 0 ]; then
    log "rsync 失败，改用 cp"
    cp -R "$SRC/." "$DST/" 2>/dev/null
  fi
else
  cp -R "$SRC/." "$DST/" 2>/dev/null
fi

log "已将 $SRC 同步到 $DST"
exit 0
