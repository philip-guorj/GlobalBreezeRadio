import paramiko
import os

# 配置
hostname = '43.159.51.5' # 假设这是服务器IP，实际应从.env或配置读取
username = 'ubuntu'
key_path = '/home/ubuntu/.ssh/id_rsa' # 示例路径

def run_remote_cmd(ssh, cmd):
    stdin, stdout, stderr = ssh.exec_command(cmd)
    return stdout.read().decode('utf-8'), stderr.read().decode('utf-8')

try:
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    # 这里需要实际的连接逻辑，假设已经有连接方式
    # ssh.connect(hostname, username=username, key_filename=key_path)
    
    # 1. 查找所有包含 breezeradio 的 nginx 配置文件
    print("--- Searching for nginx configs ---")
    out, err = run_remote_cmd(ssh, "ls -R /etc/nginx/sites-enabled/ | grep breezeradio")
    print(out)

    # 2. 检查是否有 .bak 或 .save 文件在 sites-enabled 中
    print("\n--- Checking for backup files in sites-enabled ---")
    out, err = run_remote_cmd(ssh, "ls /etc/nginx/sites-enabled/*.bak /etc/nginx/sites-enabled/*.save 2>/dev/null")
    print(out)

    # 3. 检查 nginx 配置文件中的 server_name 冲突
    print("\n--- Checking for server_name conflicts ---")
    out, err = run_remote_cmd(ssh, "grep -r 'server_name' /etc/nginx/sites-enabled/ | grep 'breezeradio'")
    print(out)

except Exception as e:
    print(f"Error: {e}")
