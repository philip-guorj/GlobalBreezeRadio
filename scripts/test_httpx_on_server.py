#!/usr/bin/env python3
"""快速验证服务器上 Python httpx 能否正常访问外部"""
import sys
import httpx
import urllib3
urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

test_urls = [
    ("Orange Music status", "https://azuracast.vibesounds.in:8010/status-json.xsl"),
    ("Orange Music stream", "https://azuracast.vibesounds.in:8010/radio.mp3"),
    ("Google (connectivity)", "https://www.google.com"),
]

for name, url in test_urls:
    print(f"\n--- {name}: {url[:60]} ---")
    try:
        resp = httpx.get(url, timeout=10, verify=False, follow_redirects=True)
        print(f"  status={resp.status_code}, time={resp.elapsed.total_seconds():.2f}s")
        body = resp.text[:200]
        print(f"  body: {body}")
        if 'icestats' in body:
            import json
            data = json.loads(resp.text)
            loc = data.get('icestats', {}).get('location', 'N/A')
            print(f"  location={loc}")
    except Exception as e:
        print(f"  [ERR] {type(e).__name__}: {e}")

print("\n\n--- 用 curl 对比 ---")
import subprocess
result = subprocess.run(
    ["curl", "-s", "--max-time", "8", "https://azuracast.vibesounds.in:8010/status-json.xsl"],
    capture_output=True, text=True, timeout=15
)
print(f"  stdout: {result.stdout[:200]}")
print(f"  stderr: {result.stderr[:200]}")
