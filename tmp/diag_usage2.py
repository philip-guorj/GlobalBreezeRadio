#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断2：线上 www 是否含埋点 + user_page_views 两条记录内容"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import sys, subprocess
sys.path.insert(0, "/var/www/breezeradio/server")
from db_config import get_conn

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=30)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

print("=== A. user_page_views 全部记录内容 ===")
conn = get_conn()
cur = conn.cursor()
try:
    cur.execute("""
        SELECT id, COALESCE(user_id,'-') uid, COALESCE(device_id,'-') dev, ip_address,
               page_url, page_title, duration_seconds, browser, created_at
        FROM user_page_views ORDER BY created_at DESC LIMIT 20
    """)
    for r in cur.fetchall():
        print(r)
except Exception as e:
    print("ERR", e)
print("\n=== B. user_feature_events 全部记录 ===")
try:
    cur.execute("SELECT * FROM user_feature_events LIMIT 10")
    print(cur.fetchall())
except Exception as e:
    print("ERR", e)
conn.close()

print("\n=== C. 线上 www 目录结构 ===")
print(run("ls /var/www/breezeradio/ 2>/dev/null"))
print(run("ls /var/www/breezeradio/www/ 2>/dev/null | head -30"))

print("\n=== D. 线上 index.html 是否引用 user-behavior.js ===")
print(run("grep -n 'user-behavior' /var/www/breezeradio/www/index.html 2>/dev/null || echo 'NOT FOUND in index.html'"))
print(run("ls -la /var/www/breezeradio/www/js/user-behavior.js 2>/dev/null || echo 'js/user-behavior.js NOT FOUND'"))
print(run("grep -c 'trackBehavior' /var/www/breezeradio/www/*.js /var/www/breezeradio/www/js/*.js 2>/dev/null | head -10"))

print("\n=== E. nginx 站点 root 指向 ===")
print(run("grep -rn 'root ' /etc/nginx/sites-enabled/ 2>/dev/null | head -10"))
print(run("grep -rn 'globalbreezeradio' /etc/nginx/sites-enabled/ 2>/dev/null | head -5"))

print("\n=== F. 线上版本号 ===")
print(run("cat /var/www/breezeradio/www/app-version.json 2>/dev/null"))
print(run("cat /var/www/breezeradio/www/index.html 2>/dev/null | grep -o 'version[^,]*' | head -3"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote2.py"
with sftp.open(remote_path, "w") as f:
    f.write(REMOTE_SCRIPT)
sftp.close()

stdin, stdout, stderr = ssh.exec_command("python3 " + remote_path, timeout=90)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("[STDERR]", err[:2000])
ssh.close()
