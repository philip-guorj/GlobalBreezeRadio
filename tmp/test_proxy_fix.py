import subprocess, urllib.parse

def ssh(cmd, timeout=60):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
proxy_url = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(url, safe='')

# Test: proxy stream for 15 seconds
print("=" * 70)
print("Proxy stream test - 15 seconds (was 32KB in 20s before fix)")
print("=" * 70)
r = ssh("curl -s --max-time 15 '" + proxy_url + "' -o /tmp/bloom_fixed.bin -w 'Size: %{size_download} bytes' 2>&1", 20)
print(r[:500])
r = ssh("ls -la /tmp/bloom_fixed.bin 2>&1", 5)
print(r[:500])

# Also test via nginx
print("\n" + "=" * 70)
print("Proxy via nginx - 15 seconds")
print("=" * 70)
r = ssh("curl -s --max-time 15 'https://breezeradio.com.cn/proxy/audio?url=" + urllib.parse.quote(url, safe='') + "' -o /tmp/bloom_nginx.bin -w 'Size: %{size_download} bytes' 2>&1", 20)
print(r[:500])
r = ssh("ls -la /tmp/bloom_nginx.bin 2>&1", 5)
print(r[:500])
