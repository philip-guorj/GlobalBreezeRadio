#!/usr/bin/env python3
"""诊断：深入检查 api_server 和数据库"""
import paramiko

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

print("=== br-api.service 配置 ===")
out, _ = run("cat /etc/systemd/system/br-api.service 2>&1")
print(out)

print("\n=== 查看完整的 api_server 启动日志 ===")
out, _ = run("journalctl -u br-api --no-pager -n 100 2>&1")
print(out[-2000:])

print("\n=== 检查 api_server.py 是否包含路由定义 ===")
out, _ = run("grep -n 'app.post\\|app.get' /var/www/breezeradio/server/api_server.py | grep usage")
print(out)

print("\n=== 手动测试数据库连接 ===")
out, err = run("""sudo -u postgres psql -d radiobreeze -c "SELECT 1;" 2>&1""")
print(f"DB test: {out}")

print("\n=== 检查数据库用户权限 ===")
out, _ = run("sudo -u postgres psql -d radiobreeze -c \"\\du br_admin\" 2>&1")
print(out)

print("\n=== 尝试手动执行迁移 ===")
out, err = run("""sudo -u postgres psql -d radiobreeze -f /var/www/breezeradio/server/migrate_user_usage.sql 2>&1""")
print(f"Migration out: {out}")
print(f"Migration err: {err}")

print("\n=== 验证表是否创建成功 ===")
out, _ = run("sudo -u postgres psql -d radiobreeze -c \"\\dt user_*\" 2>&1")
print(out)

client.close()
