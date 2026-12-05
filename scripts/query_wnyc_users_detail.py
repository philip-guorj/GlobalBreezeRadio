#!/usr/bin/env python3
"""
查看 users 表结构并查询用户详情
"""
import os
import sys
sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_db_password, get_ssh_client

PW = get_db_password()



def main():
    ssh = get_ssh_client()
    
    # 查看 users 表字段
    cmd = rf"bash -c \"PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \\\"SELECT column_name FROM information_schema.columns WHERE table_name = 'users' ORDER BY ordinal_position;\\\"\""
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=30)
    print('[INFO] users 表字段:')
    print(stdout.read().decode('utf-8'))
    
    # 查询用户详情（使用正确的字段）
    cmd = rf"bash -c \"PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c 'SELECT * FROM users WHERE id IN (3, 94);'\""
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=30)
    print('\n[INFO] 用户详情:')
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    print(output if output else f'[ERROR] {error}')
    
    ssh.close()

if __name__ == '__main__':
    main()
