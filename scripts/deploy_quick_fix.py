#!/usr/bin/env python3
"""Quick deploy for api_server.py fixes"""
import subprocess
import sys

def run(cmd, check=True):
    print(f"\n>>> {cmd}")
    result = subprocess.run(cmd, shell=True, check=check, capture_output=True, text=True)
    if result.stdout:
        print(result.stdout)
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    return result

try:
    # Upload api_server.py (from current workspace)
    run("scp -o StrictHostKeyChecking=no -i ~/.ssh/id_ed25519 ./server/api_server.py ubuntu@47.117.130.234:/home/ubuntu/api_server.py")
    
    # Restart service
    run("ssh -o StrictHostKeyChecking=no -i ~/.ssh/id_ed25519 ubuntu@47.117.130.234 'systemctl restart br-api'")
    
    # Check status
    run("ssh -o StrictHostKeyChecking=no -i ~/.ssh/id_ed25519 ubuntu@47.117.130.234 'systemctl status br-api --no-pager -l'")
    
    print("\n✅ Deployment completed!")
except Exception as e:
    print(f"❌ Error: {e}", file=sys.stderr)
    sys.exit(1)
