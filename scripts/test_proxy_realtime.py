# -*- coding: utf-8 -*-
"""
测试代理实际播放情况
"""
import sys
import os
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)
from ssh_client import get_ssh_client, run

def main():
    client = get_ssh_client()
    
    cmd = r"""
echo "=== Monitor proxy requests in real-time ==="
echo "Starting monitor... (will run for 15 seconds)"
timeout 15 tail -f /var/log/syslog 2>/dev/null | grep -E "Proxy|sexsound" &
TAIL_PID=$!

sleep 2
# Simulate a proxy request
curl -s -o /dev/null "https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3" \
     -H "Origin: https://breezeradio.com.cn" \
     --connect-timeout 10 \
     --max-time 15 &
CURL_PID=$!

wait $CURL_PID 2>/dev/null
sleep 3
kill $TAIL_PID 2>/dev/null

echo ""
echo "=== Check proxy logs now ==="
sudo journalctl -u br-proxy --since "2 min ago" --no-pager -n 20 2>/dev/null || \
grep -E "Proxy.*sexsound" /var/log/syslog 2>/dev/null | tail -10 || \
echo "No logs found"
"""
    
    stdout, stderr = run(client, cmd, timeout=40)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
