#!/usr/bin/env python3
import paramiko
import json

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect('43.159.51.5', username='ubuntu', key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=None)

results = {}

# 读取最近的健康检查日志
for log_path in ['/home/ubuntu/logs/hourly_health.log', '/var/log/syslog', '/var/log/nginx/access.log']:
    try:
        stdin, stdout, stderr = ssh.exec_command(f'head -20 {log_path} 2>/dev/null || echo "File not found"', timeout=10)
        results[log_path] = stdout.read().decode().strip()
    except Exception as e:
        results[log_path] = f"Error: {str(e)}"

# 检查进程
for proc in ['br-api', 'br-auth', 'nginx']:
    try:
        stdin, stdout, stderr = ssh.exec_command(f'pgrep -x {proc} 2>/dev/null | wc -l', timeout=10)
        count = int(stdout.read().decode().strip())
        results[f'proc_{proc}'] = {'running': count > 0, 'count': count}
    except:
        results[f'proc_{proc}'] = {'running': False, 'count': 0}

ssh.close()

with open(r'd:\Working\Claw\radio-pwa\scripts\server_check_result.json', 'w', encoding='utf-8') as f:
    json.dump(results, f, indent=2, ensure_ascii=False)

print("Check completed")