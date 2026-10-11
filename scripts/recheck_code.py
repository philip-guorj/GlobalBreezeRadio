#!/usr/bin/env python3
"""Re-check server code"""
import sys
import os

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(PROJECT_ROOT) == 'scripts':
    PROJECT_ROOT = os.path.dirname(PROJECT_ROOT)
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

# Check for _lastSrcChange
stdin, stdout, stderr = client.exec_command('grep "_lastSrcChange" /home/ubuntu/api_server.py')
result = stdout.read().decode('utf-8').strip()
print("=== _lastSrcChange occurrences ===")
if result:
    for line in result.split('\n'):
        print(line)
else:
    print("NOT FOUND")

client.close()
