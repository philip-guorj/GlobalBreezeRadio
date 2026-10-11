@echo off
chcp 65001 >nul
title 安装 Gemini Proxy 开机自启

setlocal enabledelayedexpansion

echo ============================================
echo   Gemini Proxy - 安装开机自启
echo ============================================
echo.
echo 将创建 Windows 计划任务，每次开机自动启动
echo Gemini Proxy（后台运行，无窗口）
echo.
echo 当前目录: %~dp0
echo.

:: 检查是否以管理员权限运行
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] 请以管理员身份运行此脚本！
    echo 右键点击 install_gemini_proxy.bat → 以管理员身份运行
    pause
    exit /b 1
)

:: 检查代理脚本是否存在
if not exist "%~dp0gemini_proxy.py" (
    echo [错误] 找不到 %~dp0gemini_proxy.py
    pause
    exit /b 1
)

:: 检查 Python 是否可用
python --version >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] Python 未安装或不在 PATH 中
    pause
    exit /b 1
)

:: 删除旧任务（如果存在）
schtasks /delete /tn "GeminiProxy" /f >nul 2>&1

:: 创建计划任务
schtasks /create /tn "GeminiProxy" /sc onlogon /delay 0000:30 ^
  /tr "python %~dp0gemini_proxy.py" ^
  /ru "%USERNAME%" ^
  /rl limited /f >nul 2>&1

if %errorlevel% neq 0 (
    echo [错误] 创建计划任务失败
    pause
    exit /b 1
)

echo [OK] 开机自启已安装！
echo.
echo 计划任务名称: GeminiProxy
echo 触发条件:     用户登录后 30 秒
echo 运行脚本:     %~dp0gemini_proxy.py
echo.
echo 下次重启电脑后，Gemini Proxy 将自动在后台启动。
echo 手动启动请双击: start_gemini_proxy.ps1
echo.
echo 如需卸载，以管理员身份运行:
echo   schtasks /delete /tn "GeminiProxy" /f
echo.
pause
