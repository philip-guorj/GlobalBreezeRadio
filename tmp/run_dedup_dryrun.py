# -*- coding: utf-8 -*-
"""服务器执行 dedup_stations.py --dry-run，获取最新重复数据统计"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)).replace("tmp", ""))
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()
cmd = "cd /home/ubuntu/radio/backend && python3 dedup_stations.py --dry-run 2>&1 | tail -60"
print("▶ 执行:", cmd)
stdin, stdout, stderr = client.exec_command(cmd, timeout=120)
out = (stdout.read() + stderr.read()).decode("utf-8", "replace")
print(out[:6000])
client.close()
