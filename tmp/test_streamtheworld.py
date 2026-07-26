import subprocess

def ssh(cmd, timeout=20):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Bloomberg Radio Boston
url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"

# 1. Test direct connection from server
print("=" * 70)
print("1. Direct head request")
print("=" * 70)
r = ssh(f"curl -s -m 10 -I '{url}' 2>&1 | head -30", 15)
print(r[:2000])

# 2. Test with redirect following and 3-second stream
print("\n" + "=" * 70)
print("2. Stream test - 3 seconds, redirect followed")
print("=" * 70)
r = ssh(f"curl -s -m 10 -L '{url}' -o /tmp/bloom_test.bin -w '%{{http_code}}:%{{size_download}}:%{{content_type}}' 2>&1", 15)
print(r[:2000])

# 3. Check the stream content
print("\n" + "=" * 70)
print("3. Headers from direct stream")
print("=" * 70)
r = ssh(f"curl -s -m 10 -L -D - '{url}' -o /dev/null 2>&1 | head -30", 15)
print(r[:2000])

# 4. Test through proxy (localhost:8100)
print("\n" + "=" * 70)
print("4. Through API proxy")
print("=" * 70)
encoded_url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
import urllib.parse
proxy_url = f"http://localhost:8100/proxy/audio?url={urllib.parse.quote(encoded_url, safe='')}"
r = ssh(f"curl -s -m 10 -D - '{proxy_url}' -o /tmp/bloom_proxy.bin 2>&1 | head -30", 15)
print(r[:2000])

# 5. Check proxy response content
print("\n" + "=" * 70)
print("5. Proxy content type and size")  
print("=" * 70)
r = ssh("ls -la /tmp/bloom_proxy.bin /tmp/bloom_test.bin 2>&1; xxd /tmp/bloom_proxy.bin 2>/dev/null | head -10 || od -A x -t x1z -v /tmp/bloom_proxy.bin | head -10", 10)
print(r[:1500])

# 6. Stream through proxy for 5 seconds
print("\n" + "=" * 70)
print("6. Proxy streaming test (5 seconds)")
print("=" * 70)
r = ssh(f"curl -s -m 7 '{proxy_url}' | wc -c", 12)
print(f"Proxy bytes in ~7 seconds: {r.strip()}")
