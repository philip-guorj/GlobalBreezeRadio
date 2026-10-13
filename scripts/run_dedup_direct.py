#!/usr/bin/env python3
"""重新执行去重，显示完整输出"""
import sys, os, getpass, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

# 先检查脚本是否存在
out0, _ = run(client, "ls -la /home/ubuntu/radio/backend/dedup_stations.py")
print(f"脚本检查: {out0}")

# 直接运行并捕获所有输出
print("\n开始执行去重...")
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu/radio/backend && python3 dedup_stations.py --force",
    timeout=600
)

# 逐行读取输出
import select
import time

out_lines = []
start = time.time()
while True:
    if stdout.channel.exit_status_ready():
        break
    if stdout.channel.recv_ready():
        data = stdout.channel.recv(4096).decode('utf-8', errors='replace')
        out_lines.append(data)
        print(data, end='', flush=True)
    if time.time() - start > 590:
        print("\n[TIMEOUT]")
        break
    time.sleep(0.1)

# 读取剩余
remaining = stdout.read().decode('utf-8', errors='replace')
if remaining:
    out_lines.append(remaining)
    print(remaining, end='', flush=True)

err_text = stderr.read().decode('utf-8', errors='replace')
if err_text.strip():
    print(f"\n--- STDERR ---\n{err_text[:2000]}")

full_output = ''.join(out_lines)

# 写结果到文件
with open('C:/Users/phili/AppData/Local/Temp/dedup_output.txt', 'w', encoding='utf-8') as f:
    f.write(full_output)
    if err_text.strip():
        f.write(f"\n--- STDERR ---\n{err_text}")

print(f"\n输出已写入 temp/dedup_output.txt ({len(full_output)} chars)")

client.close()
