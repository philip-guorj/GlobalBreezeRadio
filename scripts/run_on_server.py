#!/usr/bin/env python3
"""上传脚本到服务器执行并返回输出"""
import sys, os, json, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client
from dotenv import load_dotenv
load_dotenv()

LOCAL_SCRIPT = sys.argv[1] if len(sys.argv) > 1 else None
if not LOCAL_SCRIPT:
    print("用法: python run_on_server.py <script_path>")
    sys.exit(1)

local_path = os.path.join(ROOT, LOCAL_SCRIPT)
if not os.path.exists(local_path):
    print(f"文件不存在: {local_path}")
    sys.exit(1)

remote_name = os.path.basename(local_path)
client = get_ssh_client()
sftp = client.open_sftp()

sftp.put(local_path, f"/home/ubuntu/{remote_name}")
ls = os.path.getsize(local_path)
rs = sftp.stat(f"/home/ubuntu/{remote_name}").st_size
if ls != rs:
    print(f"大小不匹配: {ls} vs {rs}")
    sys.exit(1)
print(f"[OK] 已上传 {remote_name} ({ls}b)")

print("\n" + "=" * 60)
print(f"  执行 {remote_name}...")
print("=" * 60)

stdin, stdout, stderr = client.exec_command(
    f"cd /home/ubuntu && python3 {remote_name} 2>&1",
    timeout=300
)
exit_status = stdout.channel.recv_exit_status()
output = stdout.read().decode("utf-8", errors="replace")
print(output)
print(f"[OK] exit: {exit_status}")

sftp.remove(f"/home/ubuntu/{remote_name}")
sftp.close()
client.close()
