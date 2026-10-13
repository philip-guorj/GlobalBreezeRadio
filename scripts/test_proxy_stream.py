# -*- coding: utf-8 -*-
"""
测试通过代理访问 Sex Sound Radio 流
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
echo "=== Test proxy with CORS headers ==="
curl -sv "https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     -H "Origin: https://breezeradio.com.cn" \
     -H "Referer: https://breezeradio.com.cn/" \
     --connect-timeout 10 \
     2>&1 | grep -iE "access-control|content-type|server:|HTTP/" | head -30

echo ""
echo "=== Test proxy direct (localhost) ==="
curl -sv "http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     -H "Origin: https://breezeradio.com.cn" \
     --connect-timeout 10 \
     2>&1 | grep -iE "access-control|content-type|server:|HTTP/" | head -30

echo ""
echo "=== Check proxy service logs ==="
sudo journalctl -u br-proxy --since "5 min ago" --no-pager -n 20 2>/dev/null || \
echo "No journalctl access"
"""
    
    stdout, stderr = run(client, cmd, timeout=60)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
