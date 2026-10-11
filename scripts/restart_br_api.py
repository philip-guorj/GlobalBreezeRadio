#!/usr/bin/env python3
"""Restart br-api service with sudo"""
import sys
import os

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(PROJECT_ROOT) == 'scripts':
    PROJECT_ROOT = os.path.dirname(PROJECT_ROOT)
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client
from dotenv import load_dotenv

def restart():
    load_dotenv()
    password = os.getenv("BR_SSH_PASSWORD", "")
    
    client = get_ssh_client()
    
    print("\n🔄 使用 sudo 重启 br-api")
    stdin, stdout, stderr = client.exec_command('sudo -S systemctl restart br-api')
    stdin.write(password + '\n')
    stdin.flush()
    exit_status = stdout.channel.recv_exit_status()
    
    if exit_status == 0:
        print("✅ 服务重启成功")
    else:
        print(f"❌ 重启失败: {exit_status}")
    
    print("\n📊 检查服务状态")
    stdin, stdout, stderr = client.exec_command('sudo systemctl status br-api --no-pager -l')
    print(stdout.read().decode('utf-8'))
    
    client.close()

if __name__ == '__main__':
    restart()
