#!/usr/bin/env python3
import paramiko
import sys

SERVER = "43.159.51.5"
USER = "ubuntu"
PASSWORD = None

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, username=USER, key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')))

print("=== 服务器全面自查 ===\n")

# 系统信息
print("[1] 系统信息")
stdin, stdout, stderr = ssh.exec_command("uname -a && hostname")
print(stdout.read().decode().strip())

# 内存
print("\n[2] 内存使用")
stdin, stdout, stderr = ssh.exec_command("free -h")
print(stdout.read().decode().strip())

# 磁盘
print("\n[3] 磁盘使用")
stdin, stdout, stderr = ssh.exec_command("df -h /")
print(stdout.read().decode().strip())

# 服务状态
services = ["br-api", "br-auth", "nginx", "postgresql"]
print("\n[4] 关键服务状态")
for svc in services:
    stdin, stdout, stderr = ssh.exec_command(f"systemctl is-active {svc} 2>/dev/null || echo 'inactive'")
    status = stdout.read().decode().strip()
    emoji = "🟢" if status == "active" else "🔴"
    print(f"  {emoji} {svc}: {status}")

# 端口检查
print("\n[5] 关键端口")
for port in ["80", "443", "8000", "8200", "5432"]:
    stdin, stdout, stderr = ssh.exec_command(f"ss -tlnp | grep :{port} 2>/dev/null || echo 'none'")
    result = stdout.read().decode().strip()
    emoji = "🟢" if result else "🔴"
    print(f"  {emoji} Port {port}: {result[:50] if result else '未监听'}")

# AI 配置
print("\n[6] AI 配置")
stdin, stdout, stderr = ssh.exec_command("cat /home/ubuntu/.env 2>/dev/null | grep -E '^BR_AI_'")
print(stdout.read().decode().strip() or "无 AI 配置")

# Crontab
print("\n[7] Crontab 任务")
stdin, stdout, stderr = ssh.exec_command("crontab -l 2>/dev/null || echo '无 crontab'")
print(stdout.read().decode().strip())

# SSL 证书
print("\n[8] SSL 证书")
stdin, stdout, stderr = ssh.exec_command("openssl s_client -connect breezeradio.com.cn:443 -servername breezeradio.com.cn 2>/dev/null | openssl x509 -noout -dates 2>/dev/null || echo 'SSL check failed'")
print(stdout.read().decode().strip())

# DB 连接
print("\n[9] 数据库连接")
stdin, stdout, stderr = ssh.exec_command("pg_isready -h localhost -U br_admin -d radiobreeze 2>&1")
print(stdout.read().decode().strip())

ssh.close()
print("\n=== 自查完成 ===")