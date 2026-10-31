#!/usr/bin/env bash
# ============================================================
# 本地一键打包 Android Release APK
#
# 用法：
#   ./scripts/build_android.sh                # 需要已设置 BR_STORE_PASSWORD / BR_KEY_PASSWORD
#   ./scripts/build_android.sh --sync-only     # 只同步 www → android assets，不打包
#
# 前置（脚本会自动检测并给安装指引）：
#   1. JDK 17（brew install openjdk@17 或 /usr/libexec/java_home 能定位到）
#   2. Android SDK + 命令行 tools（brew install --cask android-commandlinetools
#      或 装 Android Studio 并打开一次以接受 license）
#
# 产出：
#   android/app/build/outputs/apk/release/寰宇听风-<versionName>.apk
#   releases/寰宇听风-<versionName>.apk        （gradle 构建完自动拷贝）
# ============================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# ---------- 0. 参数 ----------
SYNC_ONLY=0
[[ "${1:-}" == "--sync-only" ]] && SYNC_ONLY=1

# ---------- 1. 同步 www 资源到 android assets ----------
# build.gradle 里 copyAssets 任务已存在的话由 gradle 处理；
# 这里用 cap copy 保证与 ios 一致（capacitor 会把 www/ 拷进 android/app/src/main/assets/public/）
echo "==> cap copy android（同步 www 资源）"
if [[ -x ./node_modules/.bin/cap ]]; then
    ./node_modules/.bin/cap copy android
else
    npx cap copy android
fi
# cap copy 之后确认 cordova 插件资产未被清掉
for f in android/app/src/main/assets/public/cordova.js \
         android/app/src/main/assets/public/cordova_plugins.js; do
    if [[ -f "$f" ]]; then
        echo "    [OK] $f"
    else
        echo "    [ERR] 缺少 $f（cordova 插件资产丢失，包内 InAppBrowser 等将不可用）"
        exit 1
    fi
done

[[ $SYNC_ONLY -eq 1 ]] && { echo "==> --sync-only：已同步，跳过的打包"; exit 0; }

# ---------- 2. 前置环境检测 ----------
# 2a. JDK
JAVA_BIN=""
if command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1; then
    JAVA_BIN="$(command -v java)"   # 绝对路径（裸 "java" 会让 readlink/dirname 算出 "."）
    JAVA_VER="$(java -version 2>&1 | head -1)"
elif [[ -d /Library/Java/JavaVirtualMachines ]] && \
     /usr/libexec/java_home -v 17 >/dev/null 2>&1; then
    JAVA_BIN="$(/usr/libexec/java_home -v 17)/bin/java"
    JAVA_VER="$($JAVA_BIN -version 2>&1 | head -1)"
fi

if [[ -z "$JAVA_BIN" ]]; then
    echo "❌ 未找到 Java。安装 JDK 17 后重试："
    echo "   brew install openjdk@17 && ln -sfn \$(brew --prefix openjdk@17) /Library/Java/JavaVirtualMachines/openjdk-17.jdk 2>/dev/null || true"
    echo "   （或安装 Android Studio，其自带 JBR）"
    exit 2
fi
echo "==> JDK: $JAVA_VER"
# 解析 JAVA_HOME：macOS 优先 java_home；否则用 python realpath（BSD readlink 无 -f）
if command -v /usr/libexec/java_home >/dev/null 2>&1 && /usr/libexec/java_home -v 17 >/dev/null 2>&1; then
    export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
else
    _JAVA_REAL="$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$JAVA_BIN" 2>/dev/null)"
    export JAVA_HOME="$(dirname "$(dirname "${_JAVA_REAL:-$JAVA_BIN}")")"
fi
echo "==> JAVA_HOME: $JAVA_HOME"
export PATH="$JAVA_HOME/bin:$PATH"

# 2b. Android SDK
ANDROID_HOME_DIR="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
if [[ ! -d "$ANDROID_HOME_DIR" ]] && [[ ! -d "$HOME/Android/Sdk" ]]; then
    echo "❌ 未找到 Android SDK（AND_HOME=$ANDROID_HOME_DIR）。安装方式："
    echo "   brew install --cask android-commandlinetools"
    echo "   然后：yes | sdkmanager --install 'platforms;android-34' 'build-tools;34.0.0' 'platform-tools'"
    echo "   并 export ANDROID_HOME=\$(brew --prefix android-commandlinetools)/libexec 或指向实际目录"
    exit 2
fi
[[ -d "$HOME/Android/Sdk" ]] && ANDROID_HOME_DIR="$HOME/Android/Sdk"
export ANDROID_HOME="$ANDROID_HOME_DIR"
export ANDROID_SDK_ROOT="$ANDROID_HOME_DIR"
echo "==> ANDROID_HOME: $ANDROID_HOME_DIR"

# ---------- 3. 签名凭据 ----------
if [[ -z "${BR_STORE_PASSWORD:-}" || -z "${BR_KEY_PASSWORD:-}" ]]; then
    echo "❌ 未设置 BR_STORE_PASSWORD / BR_KEY_PASSWORD（android/app/build.gradle 签名必需）。"
    echo "   临时 export： BR_STORE_PASSWORD=... BR_KEY_PASSWORD=... $(basename "$0")"
    echo "   或写入 ~/.gradle/gradle.properties（git 已忽略）："
    echo "     BR_STORE_PASSWORD=..."
    echo "     BR_KEY_PASSWORD=..."
    exit 3
fi
if [[ ! -f android/globalbreeze-radio-key.keystore ]]; then
    echo "❌ 找不到 android/globalbreeze-radio-key.keystore（build.gradle 指向 ../ 即仓库根 android/）"
    exit 3
fi

# ---------- 4. Gradle ----------
GRADLE_CMD=""
if [[ -x ./android/gradlew ]]; then
    GRADLE_CMD="./android/gradlew"
elif command -v gradle >/dev/null 2>&1; then
    GRADLE_CMD="gradle"
else
    echo "❌ 既没有 ./android/gradlew 也没有 gradle。"
    echo "   安装 Android Studio 后首次 sync 会生成 gradlew；或：brew install gradle"
    exit 4
fi

echo "==> 开始打包（$GRADLE_CMD assembleRelease）…"
# 版本来自 android/version.properties（versionCode=962, versionName=6.2.0）
# 构建产物自动复制到 releases/（见 android/app/build.gradle:copyApkToReleases）
# 注：GRADLE_CMD 是仓库根相对路径（./android/gradlew），从仓库根直接调它；
#     工程根在 android/，用 -p android 指明（避免旧的 `cd android && ./android/gradlew`
#     把路径解析成 android/android/gradlew 报 exit 127，或直接去掉 cd 又找不到工程）。
$GRADLE_CMD -p android assembleRelease --no-daemon

# ---------- 5. 产物 ----------
APK_DIR="android/app/build/outputs/apk/release"
echo "==> 产出文件："
ls -lh "$APK_DIR"/*.apk releases/*.apk 2>/dev/null | grep -v "\.aab" | head -10 || true

if ls "$APK_DIR"/*.apk >/dev/null 2>&1; then
    echo "✅ 完成。"
    echo "   安装到设备： adb install -r \"$APK_DIR/\"*.apk"
    echo "   或用 adb 直连： USB 连接 + 开发者模式，然后 adb install 自动签名包"
else
    echo "⚠️  未在 $APK_DIR 找到 APK，请检查上方 Gradle 输出"
    exit 1
fi
