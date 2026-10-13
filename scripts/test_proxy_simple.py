# -*- coding: utf-8 -*-
"""
测试代理是否能访问 Sex Sound Radio
"""
import sys
import os
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)
from ssh_client import get_ssh_client, run

def main():
    client = get_ssh_client()
    
    cmd = r"""
echo "=== Test proxy CORS ==="
curl -sI "https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     -H "Origin: https://breezeradio.com.cn" \
     --connect-timeout 10 2>&1 | head -20

echo ""
echo "=== Test localhost proxy ==="
curl -sI "http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     --connect-timeout 10 2>&1 | head -20
"""
    
    stdout, stderr = run(client, cmd, timeout=30)
    print(stdout)
    client.close()

if __name__ == '__main__':
    main()
