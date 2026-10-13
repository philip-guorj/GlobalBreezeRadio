#!/usr/bin/env python3
"""
查看 users 表结构并查询用户详情
"""
import sys
sys.stdout.reconfigure(encoding='utf-8')

import paramiko

SSH_HOST = '43.159.51.5'
SSH_PORT = 22
SSH_USER = 'ubuntu'
SSH_PASSWORD = 'gRj!0@0711'

def main():
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(SSH_HOST, SSH_PORT, SSH_USER, SSH_PASSWORD, timeout=10)
    
    # 查看 users 表字段
    cmd = "bash -c \"PGPASSWORD='Br@dio2026!' psql -h localhost -U br_admin -d radiobreeze -c \\\"SELECT column_name FROM information_schema.columns WHERE table_name = 'users' ORDER BY ordinal_position;\\\"\""
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=30)
    print('[INFO] users 表字段:')
    print(stdout.read().decode('utf-8'))
    
    # 查询用户详情（使用正确的字段）
    cmd = "bash -c \"PGPASSWORD='Br@dio2026!' psql -h localhost -U br_admin -d radiobreeze -c 'SELECT * FROM users WHERE id IN (3, 94);'\""
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=30)
    print('\n[INFO] 用户详情:')
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    print(output if output else f'[ERROR] {error}')
    
    ssh.close()

if __name__ == '__main__':
    main()
