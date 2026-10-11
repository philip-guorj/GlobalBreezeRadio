# -*- coding: utf-8 -*-
"""
测试 sexsoundradio.com 的 CORS 头
"""
import sys
import os
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)
from ssh_client import get_ssh_client, run

def main():
    client = get_ssh_client()
    
    cmd = r"""
echo "=== Quick CORS check ==="
curl -sI --connect-timeout 5 "https://sexsoundradio.com:8000/radio.mp3" 2>&1 | head -15

echo ""
echo "=== Proxy check ==="
curl -sI --connect-timeout 5 "https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" 2>&1 | head -15
"""
    
    stdout, stderr = run(client, cmd, timeout=30)
    print(stdout)
    client.close()

if __name__ == '__main__':
    main()
