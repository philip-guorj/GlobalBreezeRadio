#!/usr/bin/env python3
"""诊断 API 504 问题"""
import sys
sys.path.insert(0, r'd:\Working\Claw\radio-pwa')
from scripts.ssh_client import get_ssh_client

ssh = get_ssh_client()

# 1. br-api 进程状态
print("=" * 50)
print("br-api 进程")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command(
    "ps aux | grep '[a]pi_server' | awk '{print \"PID:\"$2, \"MEM:\"$4\"%\", \"RSS:\"$6\"KB\", \"CPU:\"$3\"%\", \"TIME:\"$10}'"
)
print(stdout.read().decode())

# 2. br-api 日志（最近 50 行）
print("=" * 50)
print("br-api 最近日志")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command("journalctl -u br-api --no-pager -n 50 2>/dev/null")
print(stdout.read().decode())

# 3. 检查是否有大量子进程
print("=" * 50)
print("子进程数量")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command(
    "ps aux | grep -c '[a]pi_server' && "
    "ps aux | grep -c 'iou-sqp-'"
)
print(stdout.read().decode())

# 4. 检查端口监听
print("=" * 50)
print("端口监听")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command(
    "ss -tlnp | grep -E ':(8100|8200|8300)'"
)
print(stdout.read().decode())

# 5. 测试 API 响应时间
print("=" * 50)
print("API 响应时间测试")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command(
    "time curl -s -o /dev/null -w 'builtin: %{http_code} (%{time_total}s)\\n' https://breezeradio.com.cn/api/v1/stations/builtin && "
    "time curl -s -o /dev/null -w 'explore: %{http_code} (%{time_total}s)\\n' https://breezeradio.com.cn/api/v1/explore?limit=10"
)
print(stdout.read().decode())

# 6. 检查 PostgreSQL 连接
print("=" * 50)
print("PostgreSQL 连接")
print("=" * 50)
stdin, stdout, stderr = ssh.exec_command(
    "psql -U postgres -d breezeradio -c 'SELECT count(*) as total, count(CASE WHEN is_active=true THEN 1 END) as active FROM stations;' 2>&1"
)
print(stdout.read().decode())

ssh.close()