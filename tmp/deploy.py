import paramiko
import os
import sys

# 加载 .env
try:
    from dotenv import load_dotenv
    load_dotenv(r"D:\Working\Claw\radio-pwa\.env")
except ImportError:
    pass

# 服务器配置
host = "43.156.131.60"
port = 22
username = "ubuntu"
password = os.getenv("BR_SSH_PASSWORD", "")

# 本地文件
local_files = {
    "index.html": r"D:\Working\Claw\radio-pwa\www\index.html",
    "station-manager.js": r"D:\Working\Claw\radio-pwa\www\station-manager.js",
    "app-version.json": r"D:\Working\Claw\radio-pwa\www\app-version.json",
    "breezeradio.apk": r"D:\Working\Claw\radio-pwa\releases\寰宇听风-5.24.3.apk",
}

# 远程目录
remote_dir = "/var/www/breezeradio"

def deploy():
    if not password:
        print("Error: BR_SSH_PASSWORD not set")
        return False
    
    try:
        # 创建SSH客户端
        ssh = paramiko.SSHClient()
        ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        
        # 连接服务器
        print(f"Connecting to {host}...")
        ssh.connect(host, port, username, password=password, timeout=30)
        print("Connected!")
        
        # 创建SFTP客户端
        sftp = ssh.open_sftp()
        
        # 上传文件
        for remote_name, local_path in local_files.items():
            remote_path = f"{remote_dir}/{remote_name}"
            print(f"\nUploading {remote_name}...")
            
            # 获取本地文件大小
            local_size = os.path.getsize(local_path)
            print(f"  Local size: {local_size} bytes")
            
            # 上传文件
            sftp.put(local_path, remote_path)
            
            # 验证远程文件大小
            remote_size = sftp.stat(remote_path).st_size
            print(f"  Remote size: {remote_size} bytes")
            
            if local_size != remote_size:
                print(f"  ERROR: Size mismatch!")
                return False
            else:
                print(f"  OK")
        
        # 关闭连接
        sftp.close()
        ssh.close()
        
        print("\n=== Deployment complete ===")
        return True
        
    except Exception as e:
        print(f"Deployment failed: {e}")
        return False

if __name__ == "__main__":
    deploy()
