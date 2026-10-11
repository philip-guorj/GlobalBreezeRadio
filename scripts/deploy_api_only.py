#!/usr/bin/env python3
"""Quick deploy api_server.py only"""
import sys
import os

# Add project root to path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client, run_print
from dotenv import load_dotenv

def deploy():
    load_dotenv()
    password = os.getenv("BR_SSH_PASSWORD", "")
    
    client = get_ssh_client()
    
    # Upload ai_service.py to /home/ubuntu/
    print("\n📤 上传 ai_service.py 到 /home/ubuntu/")
    sftp = client.open_sftp()
    sftp.put('./server/ai_service.py', '/home/ubuntu/ai_service.py')
    sftp.close()
    print("  ✅ 已上传 /home/ubuntu/ai_service.py")
    
    # Upload api_server.py to /home/ubuntu/
    print("\n📤 上传 api_server.py 到 /home/ubuntu/")
    sftp = client.open_sftp()
    sftp.put('./server/api_server.py', '/home/ubuntu/api_server.py')
    sftp.close()
    print("  ✅ 已上传 /home/ubuntu/api_server.py")
    
    # Restart br-api service with sudo
    print("\n♻️  重启 br-api 服务")
    stdin, stdout, stderr = client.exec_command('sudo -S systemctl restart br-api')
    stdin.write(password + '\n')
    stdin.flush()
    exit_status = stdout.channel.recv_exit_status()
    if exit_status == 0:
        print("✅ 服务重启成功")
    else:
        print(f"⚠️  重启返回码: {exit_status}")
    run_print(client, 'systemctl status br-api --no-pager -l', '服务状态')
    
    client.close()
    print("\n✅ 部署完成！")

if __name__ == '__main__':
    deploy()
