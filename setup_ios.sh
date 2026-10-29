#!/usr/bin/env bash
# ============================================================
# 任务2：生成 iOS 壳并套用原生配置（Capacitor）
# 依据服务器 ios-native/ 实际内容（2026-10-10 核实）:
#   - AppDelegate.swift          整体覆盖 ios/App/App/AppDelegate.swift
#   - Info.plist-additions.xml   合并（非覆盖！）进 ios/App/App/Info.plist
#   - README.md                  套用说明
# 前置（Mac）: macOS 15+ / Xcode 16+ / Node 20+ / CocoaPods / $99 开发者账号
# ============================================================
set -e
cd "$(dirname "$0")"

echo "== 0. 环境检查 =="
command -v node >/dev/null 2>&1 || { echo "❌ 未找到 node：brew install node@20"; exit 1; }
NODE_MAJOR=$(node -v | tr -d 'v' | cut -d. -f1)
[ "$NODE_MAJOR" -ge 18 ] || { echo "❌ Node 需 >=18（建议 20+），当前 $(node -v)"; exit 1; }
echo "   node $(node -v)"
command -v pod >/dev/null 2>&1 || echo "⚠️  未找到 CocoaPods（建议 brew install cocoapods）"
xcode-select -p >/dev/null 2>&1 || { echo "❌ 未装 Xcode 命令行工具：xcode-select --install"; exit 1; }
echo "   Xcode CLT: $(xcode-select -p)"
[ -f ios-native/AppDelegate.swift ] || { echo "❌ 缺 ios-native/AppDelegate.swift，请先跑 ./fetch_ios_native.sh"; exit 1; }
[ -f ios-native/Info.plist-additions.xml ] || { echo "❌ 缺 ios-native/Info.plist-additions.xml，请先跑 ./fetch_ios_native.sh"; exit 1; }

echo "== 1. 安装依赖 =="
[ -d node_modules ] || npm install

echo "== 2. 生成 iOS 工程 =="
# 注意：Capacitor 按 ./ios 目录存在与否判断平台是否已添加，而非 ios/App。
# 本工程 ios/ 里只有遗留的 exportOptions.plist（非原生工程），会误触发
# "ios platform already exists"。故：备份散落文件 → 清空 → add → 还原。
if [ -d ios/App ]; then
  echo "   ios/App 已存在，跳过 cap add ios"
else
  if [ -d ios ]; then
    echo "   发现 ios/ 但无 App 工程（仅含散落文件），备份后重建"
    rm -rf .ios-backup && mkdir -p .ios-backup
    cp -a ios/. .ios-backup/ 2>/dev/null || true
    rm -rf ios
  fi
  # 注意：cap add ios 内部的 pod install 有可能失败，而脚本开了 set -e，
  # 一旦失败会直接中断、导致备份文件无法还原（曾因此丢失 exportOptions.plist）。
  # 故临时关闭 errexit，先确保还原再判断是否退出。
  set +e
  npx cap add ios
  CAP_ADD_RC=$?
  set -e
  if [ -f .ios-backup/exportOptions.plist ]; then
    cp .ios-backup/exportOptions.plist ios/exportOptions.plist
    echo "   ✅ 已还原 exportOptions.plist（Archive 导出用）"
  fi
  if [ $CAP_ADD_RC -ne 0 ]; then
    echo "❌ cap add ios 失败（退出码 $CAP_ADD_RC）"
    exit 1
  fi
fi

echo "== 3. 覆盖 AppDelegate.swift（后台音频 AVAudioSession.playback） =="
cp ios-native/AppDelegate.swift ios/App/App/AppDelegate.swift
echo "   ✅ 已覆盖（含 URL scheme / Universal Links 转发）"

echo "== 3.5 覆盖 RadioPlayerBridge.swift（原生 AVPlayer 电台桥，息屏后台续播治本） =="
cp ios-native/RadioPlayerBridge.swift ios/App/app/RadioPlayerBridge.swift
# 幂等注入 pbxproj 条目（cap add / pod 重新生成工程时可能丢失）：
# FileReference + BuildFile + 文件组 children + Sources build phase，四处。
python3 - <<'PY'
import re, sys
pbj = 'ios/App/App.xcodeproj/project.pbxproj'
try:
    s = open(pbj, encoding='utf-8').read()
except Exception as e:
    print('⚠️ pbxproj 读取失败，跳过注入:', e); sys.exit(0)

FREF = 'F0A1B2C3D4E5F60718293A51'   # RadioPlayerBridge.swift 的 PBXFileReference
BFILE = 'F0A1B2C3D4E5F60718293A52'   # 对应的 PBXBuildFile
if BFILE in s:
    print('   ✅ RadioPlayerBridge.swift 已在 pbxproj，跳过')
    sys.exit(0)

anchor_fr = 'A1B2C3D4E5F6A7B8C9D0E1F2 /* NowPlayingManager.swift */'
anchor_bf = 'A1B2C3D4E5F6A7B8C9D0E1F3 /* NowPlayingManager.swift in Sources */'
# 1) PBXBuildFile 段
s = s.replace(anchor_bf + ' = {isa = PBXBuildFile',
              anchor_bf + ' = {isa = PBXBuildFile' + '\n\t\t' +
              f'{BFILE} /* RadioPlayerBridge.swift in Sources */ = {{isa = PBXBuildFile; fileRef = {FREF} /* RadioPlayerBridge.swift */; }};')
# 2) PBXFileReference 段
s = s.replace(anchor_fr + ' */ = {isa = PBXFileReference',
              anchor_fr + ' */ = {isa = PBXFileReference' + '\n\t\t' +
              f'{FREF} /* RadioPlayerBridge.swift */ = {{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = RadioPlayerBridge.swift; sourceTree = "<group>"; }};')
# 3) 文件组 children（NowPlayingManager.swift 那行 group 列表成员）
s = s.replace('\t\t\t\tA1B2C3D4E5F6A7B8C9D0E1F2 /* NowPlayingManager.swift */,',
              '\t\t\t\tA1B2C3D4E5F6A7B8C9D0E1F2 /* NowPlayingManager.swift */,\n\t\t\t\t' + FREF + ' /* RadioPlayerBridge.swift */,')
# 4) Sources build phase
s = s.replace('\t\t\t\tA1B2C3D4E5F6A7B8C9D0E1F3 /* NowPlayingManager.swift in Sources */,',
              '\t\t\t\tA1B2C3D4E5F6A7B8C9D0E1F3 /* NowPlayingManager.swift in Sources */,\n\t\t\t\t' + BFILE + ' /* RadioPlayerBridge.swift in Sources */,')

open(pbj, 'w', encoding='utf-8').write(s)
print('   ✅ 已注入 RadioPlayerBridge.swift 的 pbxproj 条目（FileRef/BuildFile/组/Sources）')
PY

echo "== 4. 合并 Info.plist-additions.xml 进 Info.plist =="
# 片段含 XML 注释且非完整 plist → 用 plistlib 解析后按 key 合并，不破坏 Capacitor 原有字段
python3 - <<'PY'
import plistlib, re, sys

frag_src = open('ios-native/Info.plist-additions.xml', encoding='utf-8').read()
body = re.sub(r'<!--.*?-->', '', frag_src, flags=re.S).strip()
wrapped = '<plist version="1.0"><dict>' + body + '</dict></plist>'
try:
    frag = plistlib.loads(wrapped.encode('utf-8'))
except Exception as e:
    print('❌ 片段解析失败:', e); sys.exit(1)

path = 'ios/App/App/Info.plist'
try:
    with open(path, 'rb') as f:
        plist = plistlib.load(f)
except Exception as e:
    print('❌ Info.plist 读取失败:', e); sys.exit(1)

for k, v in frag.items():
    plist[k] = v

# 强制启用 UIScene 生命周期（新 SDK 强制要求，否则启动失败黑屏）
plist.pop('UIMainStoryboardFile', None)
plist['UISceneManifest'] = {
    'UISceneConfigurations': {
        'UIWindowSceneSessionRoleApplication': [
            {
                'UISceneConfigurationName': 'Default Configuration',
                'UISceneDelegateClassName': 'AppDelegate',
                'UISceneStoryboardFile': 'Main',
            }
        ]
    }
}

with open(path, 'wb') as f:
    plistlib.dump(plist, f)

print('   ✅ 已合并 keys:', list(frag.keys()))
PY

# 校验（PlistBuddy 只读，不修改）
PB=/usr/libexec/PlistBuddy
echo "   —— 校验结果 ——"
$PB -c "Print :UIBackgroundModes" ios/App/App/Info.plist || { echo "❌ UIBackgroundModes 缺失"; exit 1; }
$PB -c "Print :NSAppTransportSecurity" ios/App/App/Info.plist || { echo "❌ NSAppTransportSecurity 缺失"; exit 1; }

echo "== 5. 同步前端资源（防打旧包 R7） =="
echo "   www/index.html 修改时间: $(stat -f '%Sm' www/index.html 2>/dev/null || echo '?')"
# 服务器上没有 sync-web.sh，直接用 cap copy 兜底
[ -f ios-native/sync-web.sh ] && bash ios-native/sync-web.sh || echo "   (无 sync-web.sh，用 cap copy 兜底)"
npx cap copy ios
npx cap sync ios

# 防 cap sync 重写 Info.plist 清空 UISceneManifest 导致场景无法激活 -> 黑屏
echo "== 4.5 重新注入 UISceneManifest（防 cap sync 清空）=="
python3 - <<'PY'
import plistlib
p='ios/App/App/Info.plist'
try:
    with open(p,'rb') as f: d=plistlib.load(f)
except Exception as e:
    print('  ⚠️ Info.plist 读取失败:', e); raise SystemExit(0)
d['UISceneManifest'] = {
    'UISceneConfigurations': {
        'UIWindowSceneSessionRoleApplication': [{
            'UISceneConfigurationName': 'Default Configuration',
            'UISceneDelegateClassName': 'AppDelegate',
            'UISceneStoryboardFile': 'Main',
        }]
    }
}
with open(p,'wb') as f: plistlib.dump(d, f)
print('   ✅ 已确保 UISceneManifest（Default Configuration -> AppDelegate / Main）')
PY

# 关键（必须在 cap copy/sync 之后执行）：工程在外置盘/网络盘时 macOS 会生成
# ._* (AppleDouble) 文件，其中 ._App.xcodeproj 会干扰 CocoaPods 的
# *.xcodeproj 自动探测，导致下次 pod install 报
# "Could not automatically select an Xcode project"。
# 放在末尾是因为 cap copy 每次都会重新生成这些文件。
find ios -name '._*' -delete 2>/dev/null || true
echo "   已清理 AppleDouble 文件（cap copy 会重新生成，故放在最后）"

echo "== 5.5 应用桌面名本地化（防 cap sync 覆盖 InfoPlist.strings 注册）=="
bash ios/patch_localization.sh

echo "== 6. 打开 Xcode =="
echo "   ⚠️  Xcode 内手动确认："
echo "      1) Signing & Capabilities → 选你的 Team"
echo "      2) Background Modes → 勾 Audio, AirPlay, and Picture in Picture"
echo "      3) （可选）Push Notifications 需另配证书"
npx cap open ios
