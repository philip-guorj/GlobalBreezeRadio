#!/usr/bin/env python3
"""上传并执行 httpx 诊断"""
import sys, os

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client
from dotenv import load_dotenv
load_dotenv()

client = get_ssh_client()
sftp = client.open_sftp()
sftp.put(
    os.path.join(PROJECT_ROOT, "scripts", "test_httpx_on_server.py"),
    "/home/ubuntu/test_httpx.py"
)
print("[OK] 已上传")

stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 test_httpx.py 2>&1",
    timeout=60
)
exit_status = stdout.channel.recv_exit_status()
print(stdout.read().decode("utf-8", errors="replace"))
err = stderr.read().decode("utf-8", errors="replace")
if err.strip(): print(f"[STDERR]: {err}")
print(f"exit: {exit_status}")

sftp.remove("/home/ubuntu/test_httpx.py")
sftp.close()
client.close()
