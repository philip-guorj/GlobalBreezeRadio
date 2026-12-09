#!/usr/bin/env python3
import paramiko
import json
import os

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect('43.159.51.5', username='ubuntu', key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=None)

results = {}

# 检查服务
for svc in ['br-api', 'br-auth', 'nginx', 'postgresql']:
    stdin, stdout, stderr = ssh.exec_command(f'systemctl is-active {svc} 2>/dev/null || echo "inactive"')
    output = stdout.read().decode().strip()
    results[svc] = {'status': output, 'active': output.lower() == 'active'}

# 检查端口
for port in ['80', '443', '8000', '8200', '5432']:
    stdin, stdout, stderr = ssh.exec_command(f'ss -tlnp | grep :{port} 2>/dev/null || echo ""')
    output = stdout.read().decode().strip()
    results[f'port_{port}'] = {'listening': bool(output), 'details': output[:100]}

# AI 配置
stdin, stdout, stderr = ssh.exec_command("grep '^BR_AI_' /home/ubuntu/.env 2>/dev/null || echo 'none'")
results['ai_config'] = stdout.read().decode().strip()

# Crontab
stdin, stdout, stderr = ssh.exec_command('crontab -l 2>/dev/null || echo "none"')
results['cron'] = stdout.read().decode().strip()

ssh.close()

# 写入文件（二进制模式避免编码问题）
with open(r'd:\Working\Claw\radio-pwa\scripts\server_status.json', 'wb') as f:
    f.write(json.dumps(results, indent=2, ensure_ascii=False).encode('utf-8'))

print('Status saved to file')