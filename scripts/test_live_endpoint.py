# -*- coding: utf-8 -*-
"""
测试 /live/ 端点和电台流地址
"""
import sys
import os

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)

from ssh_client import get_ssh_client, run

def main():
    print("Connecting to server...")
    client = get_ssh_client()
    
    cmd = r"""
echo "=== Testing /live/ endpoint via FastAPI ==="
curl -sv "http://127.0.0.1:8100/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4" 2>&1 | head -100

echo ""
echo "=== Testing stream URL accessibility ==="
curl -I --connect-timeout 10 "https://sexsoundradio.com:8000/radio.mp3" 2>&1 | head -20

echo ""
echo "=== Testing via nginx ==="
curl -sv "https://breezeradio.com.cn/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4" 2>&1 | head -50
"""
    
    stdout, stderr = run(client, cmd, timeout=30)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
