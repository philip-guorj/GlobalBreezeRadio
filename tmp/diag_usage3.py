#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断3：确认线上站点根(nginx root=/var/www/breezeradio)的 index.html 是否加载埋点"""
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

print("=== 1. 站点根 index.html 与 js 目录 ===")
print(run("ls -la /var/www/breezeradio/index.html /var/www/breezeradio/js/ 2>&1 | head -40"))

print("\n=== 2. 站点根 index.html 是否引用 user-behavior.js ===")
print(run("grep -n 'user-behavior\\|trackBehavior' /var/www/breezeradio/index.html || echo 'NOT FOUND'"))

print("\n=== 3. 站点根 index.html 引用了哪些本地脚本(后20条) ===")
print(run("grep -o 'src=\"[^\"]*\"' /var/www/breezeradio/index.html | tail -25"))

print("\n=== 4. 版本 meta ===")
print(run("grep -o '<meta name=\"version\" content=\"[^\"]*\"\\|<meta name=\"version-code\" content=\"[^\"]*\"' /var/www/breezeradio/index.html"))

print("\n=== 5. 外网视角: curl 首页 ===")
print(run("curl -sk https://www.globalbreezeradio.com/ | grep -o 'user-behavior[^\\\"]*' | head -3 || echo 'homepage NO user-behavior'"))
print(run("curl -sk https://www.globalbreezeradio.com/ | grep -o '<meta name=\"version\" content=\"[^\"]*\"' | head -2"))
print("\n--- curl /js/user-behavior.js 状态码 ---")
print(run("curl -sk -o /dev/null -w 'HTTP %{http_code} size=%{size_download}\\n' https://www.globalbreezeradio.com/js/user-behavior.js"))
print(run("curl -sk -o /dev/null -w 'HTTP %{http_code}\\n' https://www.globalbreezeradio.com/js/user-behavior.js?v=5.24.3"))

print("\n=== 6. 站内其它页面(子页面/短链)首页加载情况 ===")
print(run("curl -sk https://www.globalbreezeradio.com/ | head -c 400"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote3.py"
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
