#!/usr/bin/env python3
"""
deploy.py - 通过 SSH 密码认证部署 www/ 到服务器
用法: python deploy.py

环境变量 (可配 .env):
  BR_SSH_SERVER     默认 43.156.131.60
  BR_SSH_USER       默认 ubuntu
  BR_SSH_PASSWORD   必须设置
  BR_SSH_REMOTE_DIR 默认 /var/www/breezeradio
"""
import paramiko
import os
import sys
from stat import S_ISDIR, S_ISREG

# Fix GBK console encoding issue on Windows
if sys.stdout.encoding and sys.stdout.encoding.upper() in ('GBK', 'GB2312', 'CP936'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

# 加载 .env 文件（本地开发用）
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

SERVER = os.getenv("BR_SSH_SERVER", "43.156.131.60")
USER = os.getenv("BR_SSH_USER", "ubuntu")
PASSWORD = os.getenv("BR_SSH_PASSWORD", "")
REMOTE_DIR = os.getenv("BR_SSH_REMOTE_DIR", "/var/www/breezeradio")
LOCAL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "www")

def connect():
    if not PASSWORD:
        print("❌ 错误: 未设置 BR_SSH_PASSWORD 环境变量。请配置 .env 文件。")
        sys.exit(1)
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print(f"🔌 连接 {USER}@{SERVER} ...")
    client.connect(SERVER, username=USER, password=PASSWORD, timeout=15, allow_agent=False, look_for_keys=False)
    print("✅ SSH 连接成功")
    return client

def sftp_upload(sftp, local_path, remote_path):
    """递归上传目录"""
    for item in os.listdir(local_path):
        local_item = os.path.join(local_path, item)
        remote_item = remote_path + "/" + item
        if os.path.isdir(local_item):
            try:
                sftp.mkdir(remote_item)
            except Exception:
                pass
            sftp_upload(sftp, local_item, remote_item)
        else:
            print(f"  ↳ {item}")
            sftp.put(local_item, remote_item)

def main():
    client = connect()
    sftp = client.open_sftp()
    
    # 先确保远程目录存在
    try:
        sftp.chdir(REMOTE_DIR)
    except Exception:
        print(f"⚠️  远程目录 {REMOTE_DIR} 不存在，尝试创建...")
        sftp.mkdir(REMOTE_DIR)
        sftp.chdir(REMOTE_DIR)
    
    print(f"📤 上传 {LOCAL_DIR} → {REMOTE_DIR} ...")
    count = 0
    for item in os.listdir(LOCAL_DIR):
        local_item = os.path.join(LOCAL_DIR, item)
        remote_item = REMOTE_DIR + "/" + item
        if os.path.isdir(local_item):
            try:
                sftp.mkdir(remote_item)
            except Exception:
                pass
            sftp_upload(sftp, local_item, remote_item)
            count += 1
        else:
            print(f"  ↑ {item}")
            sftp.put(local_item, remote_item)
            count += 1
    
    print(f"✅ 部署完成！共上传 {count} 项")
    print(f"   访问: https://breezeradio.com.cn")
    
    sftp.close()
    client.close()

if __name__ == "__main__":
    main()
