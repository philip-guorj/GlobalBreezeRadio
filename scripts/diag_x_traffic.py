#!/usr/bin/env python3
"""Check what X actually requests - access log analysis"""
import os, sys
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(PROJECT_ROOT) == 'scripts':
    PROJECT_ROOT = os.path.dirname(PROJECT_ROOT)
sys.path.insert(0, PROJECT_ROOT)
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

# Check recent access log for any /s/ or /live/ requests
print("=== Recent access log entries (last 300 lines) ===")
stdin, stdout, stderr = client.exec_command("tail -300 /var/log/nginx/access.log | grep -E '/s/|/live/' | tail -20")
print(stdout.read().decode('utf-8', errors='replace'))

# Check if there are X-specific requests recently
print("\n=== All recent requests (last 100 lines) ===")
stdin, stdout, stderr = client.exec_command("tail -100 /var/log/nginx/access.log | tail -20")
print(stdout.read().decode('utf-8', errors='replace'))

# Test the /s/ endpoint from outside (using the public URL)
print("\n=== Test /s/ with common X user agents ===")
stdin, stdout, stderr = client.exec_command("""
curl -s -o /dev/null -w 'HTTP:%{http_code} SIZE:%{size_download}' \
  -H 'User-Agent: Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.6422.165 Mobile Safari/537.36' \
  'https://breezeradio.com.cn/s/dgQRWc'
""")
print(f"Mobile Chrome: {stdout.read().decode('utf-8')}")

stdin, stdout, stderr = client.exec_command("""
curl -s -o /dev/null -w 'HTTP:%{http_code} SIZE:%{size_download}' \
  -H 'User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' \
  'https://breezeradio.com.cn/s/dgQRWc'
""")
print(f"Mobile Safari: {stdout.read().decode('utf-8')}")

stdin, stdout, stderr = client.exec_command("""
curl -s -o /dev/null -w 'HTTP:%{http_code} SIZE:%{size_download}' \
  -H 'User-Agent: Twitter for Android' \
  'https://breezeradio.com.cn/s/dgQRWc'
""")
print(f"Twitter Android: {stdout.read().decode('utf-8')}")

# Also test /live/ endpoint with X-like user agents
print("\n=== Test /live/ with X-like user agents ===")
stdin, stdout, stderr = client.exec_command("""
curl -s -o /dev/null -w 'HTTP:%{http_code} SIZE:%{size_download}' \
  'https://breezeradio.com.cn/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4?uuid=81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4&url=https%3A%2F%2Fsexsoundradio.com%3A8000%2Fradio.mp3&name=Sex+Sound+Radio&favicon=https%3A%2F%2Fsexsoundradio.com%2Ffavicon.ico&lang=zh'
""")
print(f"Default: {stdout.read().decode('utf-8')}")

# Test if there's a Service Worker issue - test with direct file access
print("\n=== Test direct file access ===")
stdin, stdout, stderr = client.exec_command("""
curl -s -o /dev/null -w 'HTTP:%{http_code} SIZE:%{size_download}' \
  'https://breezeradio.com.cn/index.html' | head -3
""")
print(f"index.html: {stdout.read().decode('utf-8')}")

# Check the actual content of the /s/ page - first 20 lines
print("\n=== First 20 lines of /s/dgQRWc via Nginx ===")
stdin, stdout, stderr = client.exec_command("curl -s 'https://breezeradio.com.cn/s/dgQRWc' 2>&1 | head -20")
print(stdout.read().decode('utf-8', errors='replace'))

client.close()
