# -*- coding: utf-8 -*-
"""
深度测试代理问题
"""
import sys
import os
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)
from ssh_client import get_ssh_client, run

def main():
    client = get_ssh_client()
    
    cmd = r"""
echo "=== 1. Test proxy with curl - save to file ==="
timeout 15 curl -v "https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     -o /tmp/test_audio.mp3 2>&1 | grep -E "< |> |HTTP|content-type|access-control|Server:" | head -30

echo ""
echo "=== 2. Check if file was saved ==="
ls -lh /tmp/test_audio.mp3 2>/dev/null || echo "File not created"

echo ""
echo "=== 3. Check proxy logs ==="
sudo journalctl -u br-proxy --since "2 min ago" --no-pager -n 20

echo ""
echo "=== 4. Test without HTTPS (direct localhost) ==="
timeout 10 curl -sv "http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     2>&1 | grep -E "< |> |HTTP|content-type|abort" | head -20
"""
    
    stdout, stderr = run(client, cmd, timeout=45)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
