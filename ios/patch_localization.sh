#!/usr/bin/env bash
# ============================================================
# 幂等补丁：把桌面显示名本地化（InfoPlist.strings en / zh-Hans）固化进 Xcode 工程
# - 确保 ios/App/App/app/{en,zh-Hans}.lproj/InfoPlist.strings 存在且内容正确
# - 在 App.xcodeproj/project.pbxproj 中登记本地化（6 处），已存在则跳过
# 设计目标：可在 cap sync 后反复运行；每次都让工程回到「已本地化」状态，
#          不会因重复插入导致 pbxproj 损坏。
# 用法：bash ios/patch_localization.sh
# ============================================================
set -e
cd "$(dirname "$0")"          # -> ios/
APP=App/app                     # 原生源码目录（小写 app）
PBX="App/App.xcodeproj/project.pbxproj"

[ -f "$PBX" ] || { echo "❌ 找不到 $PBX，请先执行 ./setup_ios.sh 生成 iOS 工程"; exit 1; }

echo "== 应用 InfoPlist.strings 本地化 (en / zh-Hans) =="

# 1) 物理 .lproj 文件（无条件覆盖以确保内容正确）
mkdir -p "$APP/en.lproj" "$APP/zh-Hans.lproj"
cat > "$APP/en.lproj/InfoPlist.strings" <<'EOF'
"CFBundleDisplayName" = "GlobalBreezeRadio";
EOF
cat > "$APP/zh-Hans.lproj/InfoPlist.strings" <<'EOF'
"CFBundleDisplayName" = "寰宇听风";
EOF
echo "   ✅ .lproj 文件已确保 (en=GlobalBreezeRadio / zh-Hans=寰宇听风)"

# 2) pbxproj 锚点插入（幂等）
python3 - <<'PY'
import sys
path = 'App/App.xcodeproj/project.pbxproj'
with open(path, 'r', encoding='utf-8') as f:
    s = f.read()

def ensure(anchor, insertion, guard):
    """在 anchor 之后插入 insertion；若 guard 已存在则跳过（幂等）。
    anchor 不存在视为异常（工程结构被改），报错退出。"""
    global s
    if guard in s:
        print('   • 已存在，跳过:', guard[:46])
        return
    if anchor not in s:
        print('   ❌ 找不到锚点，无法应用（工程结构可能已变）:', anchor[:60])
        sys.exit(1)
    s = s.replace(anchor, anchor + '\n' + insertion, 1)
    print('   ✅ 已插入:', guard[:46])

# A) PBXBuildFile: public in Resources 之后
ensure(
    '50B271D11FEDC1A000F3C39B /* public in Resources */ = {isa = PBXBuildFile; fileRef = 50B271D01FEDC1A000F3C39B /* public */; };',
    '\t\tE4F5A6B7C8D9E0F1A2B3C4D5 /* InfoPlist.strings in Resources */ = {isa = PBXBuildFile; fileRef = D3E4F5A6B7C8D9E0F1A2B3C4 /* InfoPlist.strings */; };',
    'E4F5A6B7C8D9E0F1A2B3C4D5 /* InfoPlist.strings in Resources */'
)

# B) PBXFileReference: Info.plist 之后
ensure(
    '504EC3131FED79650016851F /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };',
    '\t\t2A3B4C5D6E7F8091A2B3C4D5 /* en */ = {isa = PBXFileReference; lastKnownFileType = text.plist.strings; name = en; path = en.lproj/InfoPlist.strings; sourceTree = "<group>"; };\n'
    '\t\tC2D3E4F5A6B7C8D9E0F1A2B3C4 /* zh-Hans */ = {isa = PBXFileReference; lastKnownFileType = text.plist.strings; name = "zh-Hans"; path = "zh-Hans.lproj/InfoPlist.strings"; sourceTree = "<group>"; };',
    '2A3B4C5D6E7F8091A2B3C4D5 /* en */'
)

# C) PBXVariantGroup: LaunchScreen.storyboard 变体组之后
launch_block = (
    '\t\t504EC3101FED79650016851F /* LaunchScreen.storyboard */ = {\n'
    '\t\t\tisa = PBXVariantGroup;\n'
    '\t\t\tchildren = (\n'
    '\t\t\t\t504EC3111FED79650016851F /* Base */,\n'
    '\t\t\t);\n'
    '\t\t\tname = LaunchScreen.storyboard;\n'
    '\t\t\tsourceTree = "<group>";\n'
    '\t\t};'
)
variant_block = (
    '\t\tD3E4F5A6B7C8D9E0F1A2B3C4 /* InfoPlist.strings */ = {\n'
    '\t\t\tisa = PBXVariantGroup;\n'
    '\t\t\tchildren = (\n'
    '\t\t\t\t2A3B4C5D6E7F8091A2B3C4D5 /* en */,\n'
    '\t\t\t\tC2D3E4F5A6B7C8D9E0F1A2B3C4 /* zh-Hans */,\n'
    '\t\t\t);\n'
    '\t\t\tname = InfoPlist.strings;\n'
    '\t\t\tsourceTree = "<group>";\n'
    '\t\t};'
)
ensure(launch_block, variant_block, 'D3E4F5A6B7C8D9E0F1A2B3C4 /* InfoPlist.strings */ = {')

# D) app 组 children: Info.plist 行之后（带逗号）
ensure(
    '\t\t\t\t504EC3131FED79650016851F /* Info.plist */,',
    '\t\t\t\tD3E4F5A6B7C8D9E0F1A2B3C4 /* InfoPlist.strings */,',
    'D3E4F5A6B7C8D9E0F1A2B3C4 /* InfoPlist.strings */,'
)

# E) PBXResourcesBuildPhase: config.xml in Resources 之后（带逗号）
ensure(
    '\t\t\t\t2FAD9763203C412B000D30F8 /* config.xml in Resources */,',
    '\t\t\t\tE4F5A6B7C8D9E0F1A2B3C4D5 /* InfoPlist.strings in Resources */,',
    'E4F5A6B7C8D9E0F1A2B3C4D5 /* InfoPlist.strings in Resources */,'
)

# F) knownRegions: Base 之后
ensure(
    '\t\t\t\ten,\n\t\t\t\tBase,',
    '\t\t\t\t"zh-Hans",',
    '"zh-Hans",'
)

with open(path, 'w', encoding='utf-8') as f:
    f.write(s)
print('   ✅ project.pbxproj 已处理')
PY

# 3) 校验解析
if command -v plutil >/dev/null 2>&1; then
  plutil -lint "$PBX" | sed 's/^/   /'
fi
echo "== 本地化补丁完成 =="
