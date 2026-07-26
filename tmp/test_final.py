import subprocess, urllib.parse

def ssh(cmd, timeout=30):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"

# Test 1: Proxy via localhost:8100 - 15 seconds
print("=" * 70)
print("TEST 1: Proxy via localhost:8100 (15s)")
print("=" * 70)
proxy_url = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(url, safe='')
r = ssh("curl -s --max-time 15 -D - '" + proxy_url + "' -o /tmp/final_test.bin 2>&1 | head -20", 20)
print(r[:1500])
r = ssh("ls -la /tmp/final_test.bin 2>&1; xxd /tmp/final_test.bin 2>/dev/null | head -3", 5)
print(r[:500])

# Test 2: Proxy via nginx - 15 seconds  
print("\n" + "=" * 70)
print("TEST 2: Proxy via nginx (15s)")
print("=" * 70)
r = ssh("curl -s --max-time 15 -D - 'https://breezeradio.com.cn/proxy/audio?url=" + urllib.parse.quote(url, safe='') + "' -o /tmp/final_nginx.bin 2>&1 | head -20", 20)
print(r[:1500])
r = ssh("ls -la /tmp/final_nginx.bin 2>&1", 5)
print(r[:500])

# Test 3: Fox News via new proxy too (should still work)
print("\n" + "=" * 70)
print("TEST 3: Fox News via proxy (verify regression)")
print("=" * 70)
fox_url = "https://live.amperwave.net/direct/foxnewsradio-foxnewsradioaac-imc?source=fnr.web"
r = ssh("curl -s --max-time 10 -D - 'http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(fox_url, safe='') + "' -o /tmp/fox_final.bin 2>&1 | head -15", 15)
print(r[:1000])
r = ssh("ls -la /tmp/fox_final.bin 2>&1", 5)
print(r[:200])
