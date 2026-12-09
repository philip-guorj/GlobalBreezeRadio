#!/usr/bin/env python3
"""上传修复后的 api_server.py 并重启 br-api 服务"""

import paramiko
import os
import time

# 服务器配置
HOST = '43.159.51.5'
PORT = 22
USERNAME = 'ubuntu'
# 不再硬编码密码：None 时 paramiko 走 SSH 密钥/ssh-agent 认证
PASSWORD = None

# 本地文件路径
LOCAL_FILE = r'd:\Working\Claw\radio-pwa\server\api_server.py'
REMOTE_FILE = '/home/ubuntu/api_server.py'

def upload_and_restart():
    """上传文件并重启服务"""
    # 1. 建立 SSH 连接
    print(f"正在连接到服务器 {HOST}...")
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(HOST, port=PORT, username=USERNAME, key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')))
    sftp = ssh.open_sftp()

    # 2. 上传文件
    print(f"正在上传 {LOCAL_FILE} 到 {REMOTE_FILE}...")
    sftp.put(LOCAL_FILE, REMOTE_FILE)
    print("上传成功！")

    # 3. 重启 br-api 服务
    print("正在重启 br-api 服务...")
    stdin, stdout, stderr = ssh.exec_command('sudo systemctl restart br-api')
    exit_code = stdout.channel.recv_exit_status()
    time.sleep(2)  # 等待服务启动

    # 4. 检查服务状态
    print("\n检查服务状态...")
    stdin, stdout, stderr = ssh.exec_command('sudo systemctl status br-api --no-pager')
    status_output = stdout.read().decode('utf-8')
    print(status_output)

    # 5. 关闭连接
    sftp.close()
    ssh.close()

    print("\n操作完成！")

if __name__ == '__main__':
    upload_and_restart()
