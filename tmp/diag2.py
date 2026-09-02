#!/usr/bin/env python3
"""诊断：检查服务状态和迁移情况"""
import paramiko
import os
import time

SERVER = '43.159.51.5'
USER = 'ubuntu'
PASSWORD = 'gRj!0@0711'

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(SERVER, username=USER, password=PASSWORD, timeout=15)

def run(cmd):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=15)
    return stdout.read().decode('utf-8', errors='replace'), \
           stderr.read().decode('utf-8', errors='replace')

print("=== 各服务状态 ===")
for svc in ['br-api', 'br-admin', 'br-auth']:
    out, _ = run(f"systemctl is-active {svc}")
    print(f"{svc}: {out.strip()}")

print("\n=== 最近50行 api 日志（含错误）===")
out, _ = run("journalctl -u br-api --no-pager -n 50 2>&1")
# 只显示包含 error/warn/usage/migrate 的行
for line in out.split('\n'):
    if any(k in line.lower() for k in ['error', 'warn', 'usage', 'migrate', 'table', 'page_view', 'started', 'running']):
        print(line)

print("\n=== 重启 br-api 并等待 ===")
out, err = run("systemctl restart br-api && sleep 3 && systemctl is-active br-api")
print(f"重启后状态: {out.strip()}")
if err.strip():
    print(f"stderr: {err[:500]}")

time.sleep(2)

print("\n=== 再次检查数据库表 ===")
out, _ = run("sudo -u postgres psql -d radiobreeze -c \"\\dt user_*\" 2>&1")
print(out)

print("\n=== 测试 API 端点 ===")
out, _ = run("curl -s -o /dev/null -w '%{http_code}' -X POST http://localhost:8000/api/v2/usage/page-view -H 'Content-Type: application/json' -d '{\"page_url\":\"/test\",\"duration_seconds\":1}' 2>&1")
print(f"page-view 状态码: {out}")

out, _ = run("curl -s -X POST http://localhost:8000/api/v2/usage/page-view -H 'Content-Type: application/json' -d '{\"page_url\":\"/test\",\"duration_seconds\":1}' 2>&1")
print(f"page-view 响应: {out}")

print("\n=== 检查数据库中是否有数据 ===")
out, _ = run("sudo -u postgres psql -d radiobreeze -c \"SELECT COUNT(*) as cnt FROM user_page_views;\" 2>&1")
print(out)

client.close()
