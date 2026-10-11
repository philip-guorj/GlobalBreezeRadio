$sshKey = "C:\Users\phili\.ssh\tencent-vpn"
$server = "ubuntu@43.159.51.51"
$sshCmd = "ssh -i `"$sshKey`" -o StrictHostKeyChecking=no $server"

Write-Host "=== Test SSH connection ===" 
try {
    $result = & ssh -i $sshKey -o StrictHostKeyChecking=no -o ConnectTimeout=5 $server "echo SSH_OK" 2>&1
    Write-Host "SSH Result: $result"
} catch {
    Write-Host "SSH Failed: $_"
}

Write-Host "`n=== Check if key file is valid ==="
$keyContent = Get-Content $sshKey -Raw -ErrorAction SilentlyContinue
if ($keyContent) {
    Write-Host "Key file exists, length: $($keyContent.Length) chars"
    Write-Host "First 100 chars: $($keyContent.Substring(0, [Math]::Min(100, $keyContent.Length)))"
} else {
    Write-Host "Key file not readable"
}

Write-Host "`n=== Try with ssh.exe full path ==="
$sshExe = (Get-Command ssh -ErrorAction SilentlyContinue).Source
Write-Host "SSH exe: $sshExe"
if ($sshExe) {
    try {
        $proc = Start-Process -FilePath $sshExe -ArgumentList "-i", "`"$sshKey`"", "-o", "StrictHostKeyChecking=no", $server, "-o", "ConnectTimeout=5", "echo TEST", -NoNewWindow -Wait -PassThru -RedirectStandardOutput "$env:TEMP\ssh_out.txt" -RedirectStandardError "$env:TEMP\ssh_err.txt"
        $exitCode = $proc.ExitCode
        $out = Get-Content "$env:TEMP\ssh_out.txt" -Raw -ErrorAction SilentlyContinue
        $err = Get-Content "$env:TEMP\ssh_err.txt" -Raw -ErrorAction SilentlyContinue
        Write-Host "Exit code: $exitCode"
        Write-Host "STDOUT: $out"
        Write-Host "STDERR: $err"
    } catch {
        Write-Host "Failed: $_"
    }
}
