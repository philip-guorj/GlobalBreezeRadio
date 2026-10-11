# -*- coding: utf-8 -*-
"""
测试代理路由是否能正常获取电台流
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
echo "=== Test 1: Check proxy service ==="
sudo ss -tlnp | grep 3000
echo ""
ps aux | grep -E "node.*proxy|pm2.*proxy" | grep -v grep

echo ""
echo "=== Test 2: Check nginx proxy config ==="
grep -A10 "location /proxy/" /etc/nginx/sites-enabled/breezeradio 2>/dev/null || \
grep -A10 "location /proxy/" /etc/nginx/nginx.conf 2>/dev/null

echo ""
echo "=== Test 3: Find proxy service ==="
find /etc/systemd /lib/systemd /etc/init.d -name "*proxy*" -o -name "*audio*" 2>/dev/null | head -10
echo ""
sudo systemctl list-units --type=service | grep -i "proxy\|audio\|stream" 2>/dev/null
"""
    
    stdout, stderr = run(client, cmd, timeout=60)
    print(stdout)
    if stderr:
        print("STDERR:", stderr)
    
    client.close()

if __name__ == '__main__':
    main()
