import subprocess, urllib.parse

def ssh(cmd, timeout=25):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"

# 1. Download a good chunk of the stream (20s worth)
print("=" * 70)
print("1. Download 20 seconds of stream directly")
print("=" * 70)
r = ssh("curl -s --max-time 20 -L '" + url + "' -o /tmp/bloom_20s.bin -w 'Size: %{size_download} bytes, HTTP: %{http_code}' 2>&1", 25)
print(r[:500])

# 2. Check file size
print("\nFile size:")
r = ssh("ls -la /tmp/bloom_20s.bin 2>&1", 5)
print(r[:500])

# 3. Check first bytes
print("\nFirst bytes:")
r = ssh("xxd /tmp/bloom_20s.bin 2>/dev/null | head -5 || od -A x -t x1z -v /tmp/bloom_20s.bin | head -5", 10)
print(r[:500])

# 4. Check last bytes (middle and end)
print("\nMiddle bytes:")
r = ssh("xxd /tmp/bloom_20s.bin 2>/dev/null | head -120 | tail -5 || echo 'N/A'", 10)
print(r[:500])

# 5. ADTS frame count
print("\n" + "=" * 70)
print("2. ADTS frames in downloaded file")
print("=" * 70)
r = ssh("python3 << 'PYEOF'\nimport sys\ndata = open('/tmp/bloom_20s.bin', 'rb').read()\ncount = 0\nfor i in range(len(data)-1):\n    if data[i] == 0xFF and (data[i+1] & 0xF0) == 0xF0:\n        count += 1\nprint('Total bytes:', len(data))\nprint('ADTS frames:', count)\nprint('First 20 hex:', data[:20].hex())\nprint('Last 20 hex:', data[-20:].hex())\nPYEOF", 10)
print(r[:1000])

# 6. Test proxy stream
print("\n" + "=" * 70)
print("3. Proxy stream - 20 seconds")
print("=" * 70)
proxy_url = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(url, safe='')
r = ssh("curl -s --max-time 20 '" + proxy_url + "' -o /tmp/bloom_proxy20.bin -w 'Size: %{size_download} bytes' 2>&1", 25)
print(r[:500])
r = ssh("ls -la /tmp/bloom_proxy20.bin 2>&1", 5)
print(r[:500])
