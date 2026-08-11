#!/usr/bin/env python3
"""拉取今日(0811)服务器报告到本地并显示摘要"""
import sys, os
sys.path.insert(0, r"d:/Working/Claw/radio-pwa")
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

# 1. 下载 8-11 报告
remote = "/home/ubuntu/reports/visit_report_2026-08-11.txt"
local = r"d:/Working/Claw/radio-pwa/reports/visit_report_2026-08-11.txt"
sftp = client.open_sftp()
sftp.get(remote, local)
size = os.path.getsize(local)
print(f"📥 已下载 visit_report_2026-08-11.txt ({size} bytes)")

# 2. 显示报告内容
with open(local, "r", encoding="utf-8") as f:
    content = f.read()
print("=" * 70)
print(content)
print("=" * 70)

client.close()
