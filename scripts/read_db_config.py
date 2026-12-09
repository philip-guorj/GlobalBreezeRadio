#!/usr/bin/env python3
"""
读取数据库配置并查询 WNYC-FM 收听记录
"""
import sys
sys.stdout.reconfigure(encoding='utf-8')

import paramiko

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
        print('[OK] 连接成功\n')
    except Exception as e:
        print(f'[FAIL] 连接失败: {e}')
        return
    
    # 1. 读取 db_config.py
    print('[INFO] 读取数据库配置...')
    cmd = "cat /home/ubuntu/db_config.py"
    stdin, stdout, stderr = ssh.exec_command(cmd)
    config_content = stdout.read().decode('utf-8').strip()
    print(config_content)
    
    # 关闭连接
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
