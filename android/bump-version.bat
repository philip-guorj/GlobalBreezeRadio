@echo off
REM 寰宇听风 APK 版本号递增脚本 (Windows)
REM 用法：bump-version.bat [major|minor|patch]

set BUMP_TYPE=%1
if "%BUMP_TYPE%"=="" set BUMP_TYPE=patch

echo 🔼 递增版本号 (类型: %BUMP_TYPE%)
node bump-version.js --%BUMP_TYPE%

echo.
echo ✅ 版本号已更新！
echo 💡 现在可以运行：npm run build:android
pause
