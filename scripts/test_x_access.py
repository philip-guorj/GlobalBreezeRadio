#!/usr/bin/env python3
"""Test how X sees our links"""
import sys
import os

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(PROJECT_ROOT) == 'scripts':
    PROJECT_ROOT = os.path.dirname(PROJECT_ROOT)
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

print("🔍 测试短链接重定向:")
stdin, stdout, stderr = client.exec_command(
    'curl -I -L "https://breezeradio.com.cn/s/dgQRWc" 2>&1 | grep -E "HTTP|Location|<"'
)
print(stdout.read().decode('utf-8'))

print("\n🔍 测试 Live 页面直接访问:")
stdin, stdout, stderr = client.exec_command(
    'curl -I "https://breezeradio.com.cn/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4?uuid=81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4&url=https%3A%2F%2Fsexsoundradio.com%3A8000%2Fradio.mp3&name=Sex+Sound+Radio&lang=zh" 2>&1 | head -20'
)
print(stdout.read().decode('utf-8'))

print("\n🔍 检查 X 爬虫的 User Agent:")
stdin, stdout, stderr = client.exec_command(
    'grep -i "twitterbot\\|xbot\\|twitter" /var/log/nginx/access.log 2>/dev/null | tail -5 || echo "No X requests found"'
)
print(stdout.read().decode('utf-8'))

client.close()
