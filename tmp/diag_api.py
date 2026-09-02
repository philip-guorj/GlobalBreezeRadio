#!/usr/bin/env python3
"""诊断 API 路由问题"""
import paramiko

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

print("=== 检查 breezeradio.com.cn 的 nginx 配置 ===")
out, _ = run("cat /etc/nginx/sites-enabled/breezeradio 2>&1 | head -60")
print(out)

print("\n=== 检查 api_server 是否监听 8100 ===")
out, _ = run("ss -tlnp | grep 8100")
print(out)

print("\n=== 直接测试 api_server ===")
out, _ = run("""curl -s -X POST http://127.0.0.1:8100/api/v2/usage/page-view \
  -H "Content-Type: application/json" \
  -d '{"page_url":"/test-direct"}' 2>&1""")
print(f"直接测试: {out}")

print("\n=== 通过 nginx 测试（HTTP）===")
out, _ = run("""curl -s -X POST http://breezeradio.com.cn/api/v2/usage/page-view \
  -H "Content-Type: application/json" \
  -d '{"page_url":"/test-nginx"}' 2>&1""")
print(f"Nginx 测试: {out}")

print("\n=== 检查当前生效的配置 ===")
out, _ = run("nginx -t 2>&1 && systemctl status nginx --no-pager | head -5")
print(out)

client.close()
