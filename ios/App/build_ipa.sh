#!/bin/bash
# 一键产出可上传 App Store Connect 的 IPA。
# 说明：Xcode 的 Automatic 签名无法在 `xcodebuild archive` 阶段强制 store 签名，
# 必须由 `exportArchive`（method=app-store-connect）用发布证书重新签名。
# 若想让 `xcodebuild archive` 直接产出 store 签名归档，需改用 Manual 签名并指定
# 一份「手动管理」的 App Store 描述文件（见 exportOptions.plist / 项目签名配置）。
set -euo pipefail
cd "$(dirname "$0")"

rm -rf build/App.xcarchive build/ipa

echo "== 1/2 归档 (Release) =="
xcodebuild archive \
  -workspace App.xcworkspace -scheme App \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath build/App.xcarchive -allowProvisioningUpdates

echo "== 2/2 导出 IPA (app-store-connect, 自动用发布证书重签) =="
xcodebuild -exportArchive \
  -archivePath build/App.xcarchive \
  -exportOptionsPlist exportOptions.plist \
  -exportPath build/ipa -allowProvisioningUpdates

echo "✅ 可上传 IPA: $(pwd)/build/ipa/App.ipa"
ls -lh build/ipa/App.ipa
