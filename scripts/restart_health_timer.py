#!/usr/bin/env python3
"""
重启 hourly_health.timer 并验证部署
"""
import sys
import os
sys.stdout.reconfigure(encoding='utf-8')

import paramiko
from getpass import getpass

# 服务器配置
SSH_HOST = '43.159.51.5'
SSH_PORT = 22
SSH_USER = 'ubuntu'
SSH_PASSWORD = None

def main():
    print('[INFO] 连接服务器...')
    
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    
    try:
        ssh.connect(
            hostname=SSH_HOST,
            port=SSH_PORT,
            username=SSH_USER,
            key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=SSH_PASSWORD,
            timeout=10
        )
        print('[OK] 连接成功')
    except Exception as e:
        print(f'[FAIL] 连接失败: {e}')
        return
    
    # 1. 验证文件已上传
    print('\n[INFO] 验证文件...')
    cmd = "ls -lh /home/ubuntu/hourly_health.py && wc -l /home/ubuntu/hourly_health.py"
    stdin, stdout, stderr = ssh.exec_command(cmd)
    output = stdout.read().decode('utf-8').strip()
    print(output)
    
    # 2. 检查 crontab 配置
    print('\n[INFO] 检查 crontab 任务...')
    cmd = "crontab -l | grep hourly_health"
    stdin, stdout, stderr = ssh.exec_command(cmd)
    output = stdout.read().decode('utf-8').strip()
    if output:
        print(f'[OK] Crontab: {output}')
    else:
        print('[WARN] 未找到 hourly_health crontab 任务')
    
    # 3. 检查 timer 状态
    print('\n[INFO] 检查 timer 状态...')
    cmd = "systemctl list-timers --all | grep hourly_health || echo 'Timer not found'"
    stdin, stdout, stderr = ssh.exec_command(cmd)
    output = stdout.read().decode('utf-8').strip()
    print(output)
    
    # 4. 尝试重启 timer（需要 sudo）
    print('\n[INFO] 尝试重启 timer...')
    cmd = f'echo "{SSH_PASSWORD}" | sudo -S systemctl restart hourly_health.timer'
    stdin, stdout, stderr = ssh.exec_command(cmd)
    exit_status = stdout.channel.recv_exit_status()
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    
    if exit_status == 0:
        print(f'[OK] Timer 重启成功')
    else:
        print(f'[WARN] Timer 重启失败 (退出码 {exit_status})')
        if error:
            print(f'错误: {error}')
    
    # 5. 手动触发一次健康检查
    print('\n[INFO] 手动触发健康检查...')
    cmd = 'python3 /home/ubuntu/hourly_health.py 2>&1 | head -100'
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=120)
    output = stdout.read().decode('utf-8', errors='replace').strip()
    
    if output:
        print('输出:')
        for line in output.split('\n')[:50]:
            print(f'  {line}')
        remaining = output.count('\n') - 50
        if remaining > 0:
            print(f'  ... (还有 {remaining} 行)')
    else:
        print('[WARN] 无输出')
    
    # 6. 关闭连接
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
