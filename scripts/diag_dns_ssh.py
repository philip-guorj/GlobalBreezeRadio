# -*- coding: utf-8 -*-
"""DNS 解析检查 + SSH 连通性"""
import socket

for host in ['s.breezeradio.com.cn', 'breezeradio.com.cn', 'www.breezeradio.com.cn']:
    try:
        ip = socket.gethostbyname(host)
        print(f"{host} -> {ip}")
    except Exception as e:
        print(f"{host} -> 解析失败: {e}")

# 再试一次 SSH 连通性（短超时）
import paramiko
try:
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect('43.159.51.5', port=22, username='ubuntu',
                pkey=paramiko.RSAKey.from_private_key_file(r'C:\Users\phili\.ssh\tencent-vpn'), timeout=8)
    print("SSH 连接成功")
    stdin, stdout, stderr = ssh.exec_command('echo ok', timeout=5)
    print("输出:", stdout.read().decode().strip())
    ssh.close()
except Exception as e:
    print(f"SSH 连接失败: {type(e).__name__}: {e}")
