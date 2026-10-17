#!/bin/bash
# 一键产出可上传 App Store Connect 的 IPA，并可自动上传。
#
# 签名背景：target 已设为 Manual 签名 + 手动管理的 App Store 描述文件
# 「BreezeRadio Store Manual」（由 ASC API 新建、UUID 3994fc21-…），
# 因此归档即 store 签名；导出时用同一手动描述文件打出 .ipa。
#
# 用法：
#   cd ios/App && ./build_ipa.sh            # 仅构建+导出，产出 build/ipa/App.ipa（store 签名）
#   cd ios/App && ./build_ipa.sh --upload   # 上面步骤 + 用 API Key 自动上传到 ASC（无需 2FA）
#
# 自动上传依赖：
#   - 使用 xcrun altool（本机 Xcode 自带，可直接吃 .ipa）
#   - API Key 必须位于 ~/private_keys/AuthKey_95S8VNN67G.p8
#   - 对应 issuer: 5f3668fd-1db2-4620-a366-412dc1ba5ec5
# 说明：上传只会把 build 推到 ASC，不会自动提交审核；仍需到 ASC 后台选 build、补元数据、提交。
# 注意：若 CFBundleVersion 已被使用过，重传同名 build 可能被拒，发版前请先自增 build 号。
set -euo pipefail
cd "$(dirname "$0")"

UPLOAD=0
for a in "$@"; do [ "$a" = "--upload" ] && UPLOAD=1; done

rm -rf build/App.xcarchive build/ipa

echo "== 1/3 归档 (Release, Manual + App Store 描述文件) =="
xcodebuild archive \
  -workspace App.xcworkspace -scheme App \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath build/App.xcarchive

echo "== 2/3 导出 .ipa (store 签名) =="
xcodebuild -exportArchive \
  -archivePath build/App.xcarchive \
  -exportOptionsPlist exportOptions.plist \
  -exportPath build/ipa
IPA=$(ls build/ipa/*.ipa | head -1)
echo "✅ IPA: $(pwd)/$IPA"

if [ "$UPLOAD" = "1" ]; then
  echo "== 3/3 自动上传 ASC (altool + API Key, 无需 2FA) =="
  xcrun altool --upload-app -f "$IPA" -t ios \
    --apiKey 95S8VNN67G --apiIssuer 5f3668fd-1db2-4620-a366-412dc1ba5ec5
  echo "✅ 已上传到 App Store Connect。到 ASC 后台选中该 build、补全元数据后提交审核。"
else
  echo "提示：加 --upload 可直接用 API Key 上传到 ASC（无需 2FA）。"
fi
