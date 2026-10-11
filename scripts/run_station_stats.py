# -*- coding: utf-8 -*-
"""上传并远程执行电台统计查询脚本"""
import paramiko
import sys
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SERVER = '43.159.51.5'
USER = 'ubuntu'
KEY_PATH = r'C:\Users\phili\.ssh\tencent-vpn'
LOCAL = r'd:\Working\Claw\radio-pwa\scripts\query_station_stats.py'
REMOTE = '/home/ubuntu/query_station_stats.py'

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY_PATH), timeout=15)

sftp = ssh.open_sftp()
sftp.put(LOCAL, REMOTE)
sftp.close()
print("上传完成")

stdin, stdout, stderr = ssh.exec_command(f'cd /home/ubuntu && python3 {REMOTE}', timeout=60)
out = stdout.read().decode('utf-8', errors='replace')
err = stderr.read().decode('utf-8', errors='replace')
print(out)
if err.strip():
    print("STDERR:", err[-2000:])

ssh.close()
