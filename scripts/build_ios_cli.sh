#!/bin/bash
# CLI 真机包构建 + 手动签名（本机 Xcode 27.2 xcodebuild -workspace 损坏、
# DVT profile 加载损坏的绕行方案；securityd 重启后 codesign 可用）
# 用法：./scripts/build_ios_cli.sh
set -uo pipefail
cd "$(dirname "$0")/../ios/App"
ROOT="$(cd ../.. && pwd)"
DD="$ROOT/build/derived_cli"
DDP="$DD/Build/Products"
# 与 Xcode GUI 一致的签名身份（philip 证书可安装；RENJUN 新证书私钥疑似损坏）
IDENTITY="Apple Development: philip.guorj@gmail.com (2323T6M5RQ)"

# 0) securityd 自愈：codesign 找不到身份就重启服务
PROBE="$(mktemp /tmp/sgn_probe.XXXX)"; echo test > "$PROBE"
if ! codesign -s "$IDENTITY" "$PROBE" 2>/dev/null; then
  echo "签名身份不可用，重启 securityd..."
  rm -f "$PROBE"
  sudo -n killall securityd 2>/dev/null || sudo killall securityd
  sleep 3
fi
PROBE="$(mktemp /tmp/sgn_probe.XXXX)"; echo test > "$PROBE"
codesign -s "$IDENTITY" "$PROBE" 2>/dev/null || { echo "❌ 仍无法签名：请在终端手动执行 sudo killall securityd 后重试"; rm -f "$PROBE"; exit 1; }
rm -f "$PROBE"

# 1) 构建 Pods 框架 → 共享 BUILD_DIR
echo "== 1/3 构建 Pods (iPhoneOS) =="
xcodebuild -project Pods/Pods.xcodeproj -scheme Pods-App \
  -sdk iphoneos -configuration Debug \
  BUILD_DIR="$DDP" -derivedDataPath "$DD" build 2>&1 | tail -3

# 2) 构建 App（不签名，稍后手动签）
echo "== 2/3 构建 App（无签名）=="
xcodebuild -project App.xcodeproj -scheme App \
  -configuration Debug -destination 'generic/platform=iOS' \
  CODE_SIGNING_ALLOWED=NO -derivedDataPath "$DD" build 2>&1 | tail -3
APP="$DDP/Debug-iphoneos/App.app"
[ -d "$APP" ] || { echo "❌ App.app 构建失败"; exit 1; }

# 3) 手动签名：内嵌 profile + codesign 深度签名
echo "== 3/3 手动签名 =="
PDIR="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
PROFILE=""
while IFS= read -r f; do
  [ -n "$f" ] || continue
  grep -q -a 'BreezeRadio' "$f" 2>/dev/null && { PROFILE="$f"; break; }
done < <(ls -t "$PDIR"/*.mobileprovision 2>/dev/null)
[ -n "$PROFILE" ] || { echo "❌ 找不到含 BreezeRadio 的 profile，先在 Xcode 里重新拉一次"; exit 1; }
echo "用 profile: $(basename "$PROFILE")"
cp "$PROFILE" "$APP/embedded.mobileprovision"
# 生成 entitlements（无签名构建不带 application-identifier，真机会拒装）
ENT="$DDP/entitlements.plist"
python3 - "$PROFILE" "$ENT" <<'PYEOF'
import subprocess, plistlib, sys
raw = subprocess.run(['openssl','smime','-verify','-inform','DER','-in',sys.argv[1],'-noverify'], capture_output=True).stdout
d = plistlib.loads(raw)
appid = d['Entitlements']['application-identifier']
ent = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>application-identifier</key><string>%s</string><key>get-task-allow</key><true/></dict></plist>' % appid
open(sys.argv[2],'w').write(ent)
print('entitlements:', appid)
PYEOF

# 逐层签名：内嵌 dylib/framework 先签，bundle 后签（本机 codesign 深度签名不可靠）
for fw in "$APP/Frameworks"/*.framework; do
  [ -d "$fw" ] || continue
  codesign --force --sign "$IDENTITY" --entitlements "$ENT" --timestamp=none "$fw" || { echo "❌ 签名 $fw 失败"; exit 1; }
done
[ -f "$APP/App.debug.dylib" ] && codesign --force --sign "$IDENTITY" --entitlements "$ENT" --timestamp=none "$APP/App.debug.dylib"
codesign --force --sign "$IDENTITY" --entitlements "$ENT" --timestamp=none "$APP" || { echo "❌ codesign 失败"; exit 1; }
codesign --verify --verbose=1 "$APP" 2>&1 | tail -1
echo "✅ 构建并签名完成: $APP"
