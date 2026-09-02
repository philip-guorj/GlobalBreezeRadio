#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断4：追查 www 域名 301 去向 + nginx server 配置"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import subprocess

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=40)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

print("=== 1. www.globalbreezeradio.com 301 跳转追踪 ===")
print(run("curl -skIL https://www.globalbreezeradio.com/ 2>&1 | grep -iE 'HTTP/|location:|server:' | head -12"))

print("\n=== 2. 不带头 Host, 直接 https://127.0.0.1 ===")
print(run("curl -skIL https://127.0.0.1/ -H 'Host: www.globalbreezeradio.com' 2>&1 | grep -iE 'HTTP/|location:' | head -8"))

print("\n=== 3. globalbreezeradio.com (无www) ===")
print(run("curl -skIL https://globalbreezeradio.com/ 2>&1 | grep -iE 'HTTP/|location:|server:' | head -8"))

print("\n=== 4. nginx 配置 server_name 与 location 结构 ===")
print(run("grep -n 'server_name\\|return 301\\|root \\|location /' /etc/nginx/sites-enabled/breezeradio | head -60"))

print("\n=== 5. 该配置 1-75 行 ===")
print(run("sed -n '1,75p' /etc/nginx/sites-enabled/breezeradio"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote4.py"
with sftp.open(remote_path, "w") as f:
    f.write(REMOTE_SCRIPT)
sftp.close()

stdin, stdout, stderr = ssh.exec_command("python3 " + remote_path, timeout=120)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("[STDERR]", err[:2000])
ssh.close()
