import subprocess, urllib.parse

def ssh(cmd, timeout=25):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"

# 1. Follow the full redirect chain
print("=" * 70)
print("1. Redirect chain")
print("=" * 70)
r = ssh(f"curl -s -m 10 -L -D - '{url}' -o /dev/null 2>&1 | head -40", 15)
print(r[:2000])

# 2. Check headers from direct stream (not following redirects)
print("\n" + "=" * 70)
print("2. Initial redirect response headers")
print("=" * 70)
r = ssh(f"curl -s -m 10 -D - '{url}' -o /dev/null 2>&1 | head -30", 15)
print(r[:2000])

# 3. Check CORS headers on final URL - use the redirect target
print("\n" + "=" * 70)
print("3. Get redirect target and test its CORS")
print("=" * 70)
r = ssh(f"curl -s -m 10 -w '%{{redirect_url}}' -o /dev/null '{url}' 2>&1", 15)
redirect_url = r.strip()
print(f"Redirect target: {redirect_url}")

if redirect_url:
    # Check CORS on redirect target
    print("\n--- Redirect target headers ---")
    r = ssh(f"curl -s -m 10 -I '{redirect_url}' 2>&1 | head -20", 15)
    print(r[:1500])

# 4. Streamtheworld direct - 10 second stream
print("\n" + "=" * 70)
print("4. Direct stream 10 seconds (no redirect)")
print("=" * 70)
r = ssh(f"curl -s --max-time 10 -L '{url}' | wc -c", 15)
print(f"Direct bytes in 10s: {r.strip()}")

# 5. STREAMING TEST: proxy vs direct - same duration
print("\n" + "=" * 70)
print("5. Proxy stream 10 seconds")
print("=" * 70)
proxy_url = f"http://localhost:8100/proxy/audio?url={urllib.parse.quote(url, safe='')}"
r = ssh(f"curl -s --max-time 10 '{proxy_url}' | wc -c", 15)
print(f"Proxy bytes in 10s: {r.strip()}")
