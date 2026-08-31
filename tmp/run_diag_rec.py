#!/usr/bin/env python3
"""上传诊断脚本到服务器并执行"""
import sys
sys.path.insert(0, r"d:\Working\Claw\radio-pwa\scripts")
from ssh_client import get_ssh_client
import paramiko

client = get_ssh_client()
sftp = client.open_sftp()
local = r"d:\Working\Claw\radio-pwa\tmp\diag_rec_recommend.py"
remote = "/home/ubuntu/diag_rec_recommend.py"
sftp.put(local, remote)
sftp.close()

stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 diag_rec_recommend.py", timeout=120)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("[STDERR]", err[-3000:])
client.exec_command("rm -f /home/ubuntu/diag_rec_recommend.py")
client.close()
