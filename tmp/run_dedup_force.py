# -*- coding: utf-8 -*-
"""执行 dedup_stations.py --force 正式清理，输出完整结果"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)).replace("tmp", ""))
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()
cmd = "cd /home/ubuntu/radio/backend && python3 dedup_stations.py --force 2>&1 | tail -40"
print("▶ 执行:", cmd)
stdin, stdout, stderr = client.exec_command(cmd, timeout=300)
out = (stdout.read() + stderr.read()).decode("utf-8", "replace")
print(out[:5000])
client.close()
