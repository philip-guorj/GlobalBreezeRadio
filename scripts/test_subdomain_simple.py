#!/usr/bin/env python3
"""Simple test for subdomain short link"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

client = get_ssh_client()

# Test 1: Create short URL via API
print("=== Create short URL ===")
run_print(client, "curl -s -X POST 'https://breezeradio.com.cn/api/shorten' -H 'Content-Type: application/json' -d '{\"url\":\"https://breezeradio.com.cn/live/test\"}'", "", max_lines=5)

# Test 2: Access subdomain
print("\n=== Access subdomain ===")
run_print(client, "curl -s -o /dev/null -w 'HTTP %{http_code}, Size: %{size_download}\\n' 'https://s.breezeradio.com.cn/dgQRWc'", "", max_lines=2)

# Test 3: HTTP to HTTPS redirect
print("\n=== HTTP redirect test ===")
run_print(client, "curl -s -o /dev/null -w 'HTTP %{http_code}, Location: %{redirect_url}\\n' 'http://s.breezeradio.com.cn/dgQRWc'", "", max_lines=2)

# Test 4: Check og:url in response
print("\n=== OG url check ===")
run_print(client, "curl -s 'https://s.breezeradio.com.cn/dgQRWc' | grep -o 'og:url[^>]*>' | head -3", "", max_lines=3)

client.close()
