#!/usr/bin/env python3
"""上传并运行 sim_frontend_describe.py"""
import os
import sys

PROJECT_ROOT = r"d:\Working\Claw\radio-pwa"
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client, run_print  # noqa: E402
from dotenv import load_dotenv  # noqa: E402

load_dotenv()
client = get_ssh_client()

local = os.path.join(PROJECT_ROOT, "tmp", "sim_frontend_describe.py")
remote = "/home/ubuntu/sim_frontend_describe.py"

sftp = client.open_sftp()
sftp.put(local, remote)
sftp.close()

stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 sim_frontend_describe.py", timeout=300
)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print("--- 模拟前端逻辑 ---")
print(out)
if err:
    print("[E]", err)

client.close()
