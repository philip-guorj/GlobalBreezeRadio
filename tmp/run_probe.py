# -*- coding: utf-8 -*-
"""上传 probe_uuid.py 到服务器并执行"""
import os, paramiko

SERVER, USER, KEY = "43.159.51.5", "ubuntu", os.path.expanduser("~/.ssh/tencent-vpn")
LOCAL = r"d:\Working\Claw\radio-pwa\tmp\probe_uuid.py"
REMOTE = "/tmp/probe_uuid.py"

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)
sftp = ssh.open_sftp()
sftp.put(LOCAL, REMOTE)
sftp.close()
_, out, err = ssh.exec_command("cd /tmp && timeout 90 python3 probe_uuid.py", timeout=120)
print(out.read().decode("utf-8", errors="replace"))
print("STDERR:", err.read().decode("utf-8", errors="replace")[:3000])
ssh.close()
