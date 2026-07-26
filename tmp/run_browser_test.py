import subprocess

def ssh(cmd, timeout=60):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Test 1: Direct fetch, 500KB limit (should stream fine)
print("=" * 60)
print("TEST 1: Direct fetch, 500KB limit (simulates browser fetch)")
print("=" * 60)
url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
r = ssh("node /tmp/test_browser_fetch.js '" + url + "' 500000 2>&1", 60)
print(r[:2000])

# Test 2: Fetch through proxy (compare)
print("\n" + "=" * 60)
print("TEST 2: Through proxy")
print("=" * 60)
import urllib.parse
proxy_url = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(url, safe='')
r = ssh("node /tmp/test_browser_fetch.js '" + proxy_url + "' 500000 2>&1", 60)
print(r[:2000])
