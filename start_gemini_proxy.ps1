<#
.SYNOPSIS
    Gemini Proxy 一键启动脚本
.DESCRIPTION
    检测 Gemini Proxy 是否运行，如果未运行则后台静默启动。
    支持开机自启（通过 install_gemini_proxy.bat 安装）。
#>

$PROXY_PORT = 8081
$PROXY_SCRIPT = Join-Path $PSScriptRoot "gemini_proxy.py"
$LOG_FILE = Join-Path $PSScriptRoot "gemini_proxy.log"

# 检测代理是否已在运行
$existing = Get-NetTCPConnection -LocalPort $PROXY_PORT -ErrorAction SilentlyContinue |
    Where-Object { $_.State -eq "Listen" -and $_.OwningProcess -ne 0 }

if ($existing) {
    Write-Host "[OK] Gemini Proxy 已在运行 (PID: $($existing.OwningProcess -join ', '))" -ForegroundColor Green
    Write-Host "     地址: http://localhost:$PROXY_PORT" -ForegroundColor Cyan
    Write-Host "     在 CodeBuddy 中选择 gemini-3.5-flash 模型即可使用" -ForegroundColor Yellow
    pause
    exit 0
}

# 检查代理脚本是否存在
if (-not (Test-Path $PROXY_SCRIPT)) {
    Write-Host "[错误] 找不到代理脚本: $PROXY_SCRIPT" -ForegroundColor Red
    pause
    exit 1
}

# 后台启动代理（隐藏窗口）
Write-Host "[启动] 正在启动 Gemini Proxy..." -ForegroundColor Yellow
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = "python"
$startInfo.Arguments = "`"$PROXY_SCRIPT`""
$startInfo.WorkingDirectory = $PSScriptRoot
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardOutput = $true
$startInfo.RedirectStandardError = $true
$startInfo.CreateNoWindow = $true

$process = New-Object System.Diagnostics.Process
$process.StartInfo = $startInfo
$process.Start() | Out-Null

# 等待端口就绪（最多等 10 秒）
$timeout = 10
$ready = $false
for ($i = 1; $i -le $timeout; $i++) {
    Start-Sleep -Seconds 1
    $check = Get-NetTCPConnection -LocalPort $PROXY_PORT -ErrorAction SilentlyContinue |
        Where-Object { $_.State -eq "Listen" }
    if ($check) {
        $ready = $true
        break
    }
}

if ($ready) {
    Write-Host "[OK] Gemini Proxy 启动成功！" -ForegroundColor Green
    Write-Host "     地址: http://localhost:$PROXY_PORT" -ForegroundColor Cyan
    Write-Host "     在 CodeBuddy 中选择 gemini-3.5-flash 模型即可使用" -ForegroundColor Yellow
} else {
    Write-Host "[错误] 代理启动超时，请检查日志: $LOG_FILE" -ForegroundColor Red
}

pause
