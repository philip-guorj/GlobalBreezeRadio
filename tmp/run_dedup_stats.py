# -*- coding: utf-8 -*-
"""获取 dedup dry-run 的头部统计信息（总组数/可清理条数/TOP10）"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)).replace("tmp", ""))
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()
# 抓头部 30 行（统计 + TOP10），不执行完整 dry-run
cmd = "cd /home/ubuntu/radio/backend && python3 dedup_stations.py --dry-run 2>&1 | head -30"
print("▶ 执行:", cmd)
stdin, stdout, stderr = client.exec_command(cmd, timeout=120)
out = (stdout.read() + stderr.read()).decode("utf-8", "replace")
print(out[:4000])
client.close()
