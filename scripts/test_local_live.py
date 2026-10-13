#!/usr/bin/env python3
"""Test live player page via SSH"""
import sys
import os

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(PROJECT_ROOT) == 'scripts':
    PROJECT_ROOT = os.path.dirname(PROJECT_ROOT)
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

print("Testing live player page on server:")
cmd = '''curl -s -w "\\nHTTP_CODE:%{http_code}\\nSIZE:%{size_download}" "http://127.0.0.1:8100/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4?uuid=test&url=http://example.com/stream&name=Test&lang=zh"'''

stdin, stdout, stderr = client.exec_command(cmd)
output = stdout.read().decode('utf-8', errors='replace')
print(output[:1000])

client.close()
