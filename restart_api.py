#!/usr/bin/env python3
"""手动重启 br-api 服务"""
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from scripts.ssh_client import get_ssh_client, run_print

print("🔌 连接服务器...")
client = get_ssh_client()
print("✅ SSH 连接成功")

print("\n" + "="*60)
print("♻️  重启 br-api 服务")
print("="*60)
run_print(client, "sudo systemctl restart br-api 2>&1", "重启 br-api")

print("\n" + "="*60)
print("✓ 服务已重启")
print("="*60)

client.close()