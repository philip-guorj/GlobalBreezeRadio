#!/usr/bin/env python3
"""诊断：检查 api_server 路由和启动情况"""
import paramiko
import time

SERVER = '43.159.51.5'
USER = 'ubuntu'
PASSWORD = 'gRj!0@0711'

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(SERVER, username=USER, password=PASSWORD, timeout=15)

def run(cmd):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=20)
    return stdout.read().decode('utf-8', errors='replace'), \
           stderr.read().decode('utf-8', errors='replace')

print("=== 当前 api_server 监听端口 ===")
out, _ = run("ss -tlnp | grep python3 2>&1")
print(out)

print("\n=== 查看 api_server.py 第 1055-1120 行（usage 路由）===")
out, _ = run("sed -n '1055,1120p' /var/www/breezeradio/server/api_server.py 2>&1")
print(out)

print("\n=== 查看启动时的迁移代码（第 130-155 行）===")
out, _ = run("sed -n '130,155p' /var/www/breezeradio/server/api_server.py 2>&1")
print(out)

print("\n=== 检查日志文件 ===")
out, _ = run("tail -50 /var/log/br-api.log 2>&1")
print(out[-1500:] if out else "无日志")

print("\n=== 测试 API 路由是否真的存在 ===")
# 列出所有路由
out, _ = run("curl -s http://localhost:8000/openapi.json 2>/dev/null | python3 -c \"import sys,json; d=json.load(sys.stdin); [print(m+' '+p) for p,v in d.get('paths',{}).items() for m in v]\" 2>&1 | grep usage")
print(out if out.strip() else "未找到 usage 路由")

print("\n=== 直接测试 page-view API ===")
out, err = run("curl -sv -X POST http://localhost:8000/api/v2/usage/page-view -H 'Content-Type: application/json' -d '{\"page_url\":\"/test\",\"duration_seconds\":1}' 2>&1")
print(out)

client.close()
