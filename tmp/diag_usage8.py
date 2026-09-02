#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断8：验证 422 根因 = user_id/device_id 为 null"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import subprocess, json

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=40)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

cases = {
    "A. user_id=null (未登录时的真实情况)": {"user_id": None, "device_id": "dev-1", "page_url": "/t-null", "duration_seconds": 5, "browser": "Chrome"},
    "B. 完全不带 user_id": {"device_id": "dev-2", "page_url": "/t-nokey", "duration_seconds": 5, "browser": "Chrome"},
    "C. device_id=null": {"user_id": "", "device_id": None, "page_url": "/t-nulldev", "duration_seconds": 5, "browser": "Chrome"},
    "D. 完整正常(和服务器curl一样)": {"user_id": "", "device_id": "dev-4", "page_url": "/t-ok", "duration_seconds": 5, "browser": "Chrome"},
}
for name, payload in cases.items():
    with open("/tmp/t.json", "w") as f:
        f.write(json.dumps(payload))
    code = run("curl -sk -o /tmp/resp.txt -X POST https://breezeradio.com.cn/api/v2/usage/page-view -H 'Content-Type: application/json' --data-binary @/tmp/t.json; cat /tmp/resp.txt")
    print(name)
    print("  ->", code[:300])
    print()
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote8.py"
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
