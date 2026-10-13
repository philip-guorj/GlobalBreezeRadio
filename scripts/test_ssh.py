# -*- coding: utf-8 -*-
import paramiko
import time

SERVER = '43.159.51.5'
USER = 'ubuntu'
KEY_PATH = r'C:\Users\phili\.ssh\tencent-vpn'

try:
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print("连接中...")
    ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY_PATH), timeout=10)
    print("连接成功")
    
    # 测试简单命令
    stdin, stdout, stderr = ssh.exec_command('echo test')
    print(stdout.read().decode().strip())
    
    ssh.close()
except Exception as e:
    print(f"错误: {e}")
