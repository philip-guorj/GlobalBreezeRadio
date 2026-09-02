# -*- coding: utf-8 -*-
"""上传并执行清理脚本"""
import os, paramiko

SERVER, USER, KEY = "43.159.51.5", "ubuntu", os.path.expanduser("~/.ssh/tencent-vpn")
LOCAL = r"d:\Working\Claw\radio-pwa\tmp\cleanup_test_usage.py"
REMOTE = "/tmp/cleanup_test_usage.py"

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)
sftp = ssh.open_sftp()
sftp.put(LOCAL, REMOTE)
sftp.close()
_, out, err = ssh.exec_command("cd /tmp && timeout 90 python3 cleanup_test_usage.py", timeout=120)
print(out.read().decode("utf-8", errors="replace"))
print("STDERR:", err.read().decode("utf-8", errors="replace")[:2000])
ssh.close()
