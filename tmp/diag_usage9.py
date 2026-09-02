#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断9：确认 br-api 实际运行文件 + /home/ubuntu 版 api_server.py 是否有 usage 端点"""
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

print("=== 1. br-api 服务定义 ===")
print(run("systemctl cat br-api 2>/dev/null | sed -n '1,30p'"))

print("\n=== 2. 运行的 uvicorn 进程 ===")
print(run("ps aux | grep -E 'uvicorn (api_server|server)' | grep -v grep"))

print("\n=== 3. /home/ubuntu/api_server.py 与 /var/www/breezeradio/server/api_server.py ===")
print(run("ls -la /home/ubuntu/api_server.py /var/www/breezeradio/server/api_server.py 2>&1"))
print("--- /home/ubuntu 版 usage 端点 ---")
print(run("grep -c 'usage/page-view' /home/ubuntu/api_server.py 2>/dev/null || echo NOT FOUND"))
print("--- /home/ubuntu 版 user_id 模型 ---")
print(run("grep -n 'user_id: str' /home/ubuntu/api_server.py 2>/dev/null | head -5"))
print("--- /var/www 版 user_id 模型 ---")
print(run("grep -n 'user_id: str' /var/www/breezeradio/server/api_server.py 2>/dev/null | head -5"))

print("\n=== 4. 两文件 diff ===")
print(run("diff -q /home/ubuntu/api_server.py /var/www/breezeradio/server/api_server.py 2>&1; md5sum /home/ubuntu/api_server.py /var/www/breezeradio/server/api_server.py 2>/dev/null"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote9.py"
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
