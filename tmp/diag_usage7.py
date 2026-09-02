#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断7：br-api 日志中的 usage 上报历史 + 服务器文件版本时间线"""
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

print("=== 1. br-api 日志中 usage 上报请求历史 ===")
print(run("grep -iE 'usage/page-view|usage/event|usage' /var/log/br-api.log 2>/dev/null | tail -25 || echo 'no br-api.log or no match'"))

print("\n=== 2. br-api 日志大小与最近内容片段 ===")
print(run("ls -la /var/log/br-api.log 2>/dev/null; tail -5 /var/log/br-api.log 2>/dev/null"))

print("\n=== 3. 服务器文件时间线 ===")
print(run("stat -c '%y %n' /var/www/breezeradio/index.html /var/www/breezeradio/js/user-behavior.js /var/www/breezeradio/server/api_server.py /var/www/breezeradio/server/admin_server.py 2>/dev/null"))

print("\n=== 4. api_server.py 中 usage 端点存在性 ===")
print(run("grep -c 'usage/page-view' /var/www/breezeradio/server/api_server.py"))

print("\n=== 5. 今天各小时访问首页的次数(看流量规律) ===")
print(run("grep -h 'GET / HTTP' /var/log/nginx/access.log 2>/dev/null | awk '{print substr($4,14,2)}' | sort | uniq -c"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote7.py"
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
