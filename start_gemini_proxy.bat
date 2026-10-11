@echo off
chcp 65001 >nul
title Gemini Proxy 启动器
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_gemini_proxy.ps1"
