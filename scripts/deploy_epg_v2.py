#!/usr/bin/env python3
"""上传所有 EPG 文件 + 运行更新 + 验证端点"""
import sys, os, json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client

FILES = [
    ("server/api_server.py", "/home/ubuntu/api_server.py"),
    ("server/epg_fetcher.py", "/home/ubuntu/epg_fetcher.py"),
    ("server/epg_update.py", "/home/ubuntu/epg_update.py"),
    ("scripts/epg_endpoint_test.py", "/home/ubuntu/verify_epg.py"),
]

client = get_ssh_client()
sftp = client.open_sftp()

print("=" * 60)
print("  部署 EPG 文件")
print("=" * 60)
for local_rel, remote_abs in FILES:
    local = os.path.join(ROOT, local_rel)
    sftp.put(local, remote_abs)
    print(f"  [OK] {os.path.basename(local):35s} → {remote_abs}")

# 重启 br-api
password = os.environ.get("BR_SSH_PASSWORD", "")
print("\n  [重启 br-api]")
stdin, stdout, stderr = client.exec_command("sudo -S systemctl restart br-api")
stdin.write(password + "\n"); stdin.flush()
stdout.channel.recv_exit_status()
import time; time.sleep(3)

# 运行 EPG 更新（AzuraCast）
print("\n" + "=" * 60)
print("  运行 AzuraCast EPG 更新")
print("=" * 60)
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 epg_update.py --type azuracast 2>&1",
    timeout=600
)
exit_status = stdout.channel.recv_exit_status()
out = stdout.read().decode("utf-8", errors="replace")
print(out)
print(f"  exit: {exit_status}")

# 运行验证
print("\n" + "=" * 60)
print("  运行 EPG 端点验证")
print("=" * 60)
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 verify_epg.py 2>&1",
    timeout=30
)
out2 = stdout.read().decode("utf-8", errors="replace")
err2 = stderr.read().decode("utf-8", errors="replace")
print(out2)
if err2.strip(): print(f"[STDERR]: {err2}")

sftp.close()
client.close()
print("\n[OK] EPG 部署 & 验证完成")
