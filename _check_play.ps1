Write-Host "=== 检查环境变量 ==="
$env:SSH = "ssh -i C:\Users\phili\.ssh\tencent-vpn -o StrictHostKeyChecking=no ubuntu@43.159.51.51"

$result = Invoke-Expression "$env:SSH 'echo \"BR_DB_NAME: \$(printenv BR_DB_NAME)\"'"
Write-Host $result

Write-Host "`n=== 检查 user_history 表 ==="
$result = Invoke-Expression "$env:SSH 'psql -h localhost -U br_admin -d radiobreeze -c `"SELECT COUNT(*), MIN(played_at), MAX(played_at) FROM user_history;`""'
Write-Host $result

Write-Host "`n=== 检查表结构 ==="
$result = Invoke-Expression "$env:SSH 'psql -h localhost -U br_admin -d radiobreeze -c `"SELECT column_name, data_type FROM information_schema.columns WHERE table_name=''user_history'' AND column_name=''played_at'';`""'
Write-Host $result

Write-Host "`n=== 检查最近记录 ==="
$result = Invoke-Expression "$env:SSH 'psql -h localhost -U br_admin -d radiobreeze -c `"SELECT * FROM user_history ORDER BY played_at DESC LIMIT 3;`""'
Write-Host $result

Write-Host "`n=== 测试当前小时查询 ==="
$result = Invoke-Expression "$env:SSH 'psql -h localhost -U br_admin -d radiobreeze -c `"SELECT COALESCE(SUM(duration), 0) FROM user_history WHERE played_at >= NOW() - INTERVAL ''1 hour'';`""'
Write-Host $result
