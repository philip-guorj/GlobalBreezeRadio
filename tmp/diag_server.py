#!/usr/bin/env python3
"""诊断：检查服务器上的 api_server.py 是否包含 usage 相关代码"""
import paramiko
import os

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

print("=== 检查服务器 api_server.py 是否包含 usage 路由 ===")
out, _ = run("grep -n '/api/v2/usage\\|user_page_views\\|migrate_user_usage' /var/www/breezeradio/server/api_server.py 2>&1")
print(out if out.strip() else "未找到相关代码！")

print("\n=== 检查服务器 admin_server.py 是否包含 usage 页面 ===")
out, _ = run("grep -n '/admin/usage\\|usage_page\\|get_usage_stats' /var/www/breezeradio/server/admin_server.py 2>&1")
print(out if out.strip() else "未找到相关代码！")

print("\n=== 检查服务器上 index.html 是否引入 user-behavior.js ===")
out, _ = run("grep -n 'user-behavior' /var/www/breezeradio/index.html 2>&1")
print(out if out.strip() else "未找到引入！")

print("\n=== 检查 api_server 启动日志（完整）===")
out, _ = run("journalctl -u br-api --no-pager -n 30 2>&1")
print(out[:1500])

print("\n=== 查看本地 git log 确认提交历史 ===")
import subprocess
r = subprocess.run(['git', 'log', '--oneline', '-5'], capture_output=True, text=True, cwd=r'd:\Working\Claw\radio-pwa')
print(r.stdout)

client.close()
