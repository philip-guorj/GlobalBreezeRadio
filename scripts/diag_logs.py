#!/usr/bin/env python3
"""Check recent IPs and ?s= requests in server logs"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

client = get_ssh_client()

print("="*60)
print("1. Recent unique IPs in nginx access log (last 500)")
print("="*60)
run_print(client, r"tail -2000 /var/log/nginx/breezeradio.access.log 2>/dev/null | awk '{print $1}' | sort -u | tail -40", "")

print("\n" + "="*60)
print("2. Check for ?s= requests ")
print("="*60)
run_print(client, r"cat /var/log/nginx/breezeradio.access.log 2>/dev/null | grep -c '?s='; echo '---'; tail -100 /var/log/nginx/breezeradio.access.log 2>/dev/null | grep '?s='", "")

print("\n" + "="*60)
print("3. Check ALL requests in last 100 lines (no filter)")
print("="*60)
run_print(client, r"tail -100 /var/log/nginx/breezeradio.access.log 2>/dev/null", "")

client.close()
