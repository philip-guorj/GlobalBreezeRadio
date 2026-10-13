# -*- coding: utf-8 -*-
"""
测试到 sexsoundradio.com 的网络连通性
"""
import sys
import os
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)
from ssh_client import get_ssh_client, run

def main():
    client = get_ssh_client()
    
    cmd = r"""
echo "=== 1. Ping test ==="
ping -c 3 -W 2 sexsoundradio.com 2>&1

echo ""
echo "=== 2. Telnet port 8000 ==="
timeout 5 bash -c "echo | telnet sexsoundradio.com 8000" 2>&1 | head -20

echo ""
echo "=== 3. Curl with verbose ==="
timeout 10 curl -sv "https://sexsoundradio.com:8000/radio.mp3" 2>&1 | grep -E "< |> |HTTP|error|connected|SSL" | head -30
"""
    
    stdout, stderr = run(client, cmd, timeout=30)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
