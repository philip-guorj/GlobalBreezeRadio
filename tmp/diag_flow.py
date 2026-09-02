#!/usr/bin/env python3
"""诊断数据流向问题"""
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

print("=== 检查 nginx 配置（域名路由）===")
out, _ = run("grep -E 'server_name|globalbreezeradio|breezeradio' /etc/nginx/sites-enabled/* 2>/dev/null | head -20")
print(out)

print("\n=== 检查主站 index.html 是否引用 user-behavior.js ===")
out, _ = run("grep -n 'user-behavior' /var/www/breezeradio/index.html 2>&1")
print(out)

print("\n=== 测试主站 API 是否可写入 ===")
out, _ = run("""curl -s -X POST https://globalbreezeradio.com/api/v2/usage/page-view \
  -H "Content-Type: application/json" \
  -d '{"page_url":"/stations","duration_seconds":30}' \
  -k 2>&1""")
print(f"主站 API 测试结果: {out}")

print("\n=== 检查数据库中是否有数据 ===")
out, _ = run("""sudo -u postgres psql -d radiobreeze -c "
SELECT COUNT(*) as total FROM user_page_views;
SELECT MAX(created_at) as latest FROM user_page_views;
" 2>&1""")
print(out)

print("\n=== 检查 api_server 是否运行 ===")
out, _ = run("systemctl is-active br-api && curl -s http://localhost:8100/api/v2/usage/page-view 2>&1")
print(out)

print("\n=== 查看最近的 nginx 访问日志 ===")
out, _ = run("tail -30 /var/log/nginx/access.log 2>&1 | grep -E 'usage|api'")
print(out)

client.close()
