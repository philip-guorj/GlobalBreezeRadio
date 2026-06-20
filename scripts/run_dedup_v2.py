#!/usr/bin/env python3
"""上传最新去重脚本并执行"""
import sys, os, getpass, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

script_dir = os.path.dirname(os.path.abspath(__file__))
client = get_ssh_client()

# 1. 上传最新脚本
print("上传最新脚本...")
sftp = client.open_sftp()
local_dedup = os.path.join(script_dir, "dedup_stations.py")
remote_dedup = "/home/ubuntu/radio/backend/dedup_stations.py"
sftp.put(local_dedup, remote_dedup)
sftp.close()
print(f"  ✓ 已上传 ({os.path.getsize(local_dedup)/1024:.1f} KB)")

# 验证上传
out0, _ = run(client, "md5sum /home/ubuntu/radio/backend/dedup_stations.py")
local_md5 = hashlib.md5(open(local_dedup, 'rb').read()).hexdigest()
print(f"  本地 MD5: {local_md5}")
print(f"  远程 MD5: {out0.split()[0] if out0 else '?'}")

# 2. 执行去重
print("\n开始执行全库去重...")
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu/radio/backend && python3 -u dedup_stations.py --force",
    timeout=600
)

for line in stdout:
    decoded = line.decode('utf-8', errors='replace').strip()
    if decoded:
        print(f"  {decoded}")

err_text = stderr.read().decode('utf-8', errors='replace')

# 3. 验证结果
print("\n验证去重结果...")
out1, _ = run(client, """sudo -u postgres psql -d radiobreeze -tA -c "SELECT count(*) FROM stations;" """)
out2, _ = run(client, """sudo -u postgres psql -d radiobreeze -tA -c "SELECT count(*) FROM (SELECT name FROM stations GROUP BY name HAVING count(*) > 1) t;" """)
out3, _ = run(client, """sudo -u postgres psql -d radiobreeze -tA -c "SELECT count(*) - count(DISTINCT name) FROM stations;" """)
out4, _ = run(client, """sudo -u postgres psql -d radiobreeze -c "SELECT id, name, country, language, homepage FROM stations WHERE name ILIKE '%Breez%' ORDER BY id;" """)

print(f"\n电台总数: {out1.strip()}")
print(f"剩余同名重复组数: {out2.strip()}")
print(f"总重复记录数: {out3.strip()}")
print(f"\nThe Breez 修复结果:\n{out4}")

client.close()
print("\n全部完成！")
