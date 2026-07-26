import subprocess, urllib.parse

def ssh(cmd, timeout=20):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
proxy_url = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(url, safe='')

print("TEST 1: Proxy bloomberg 5s")
r = ssh("curl -s --max-time 5 '" + proxy_url + "' | wc -c", 12)
print(f"Bytes: {r.strip()}")

print("TEST 2: Direct bloomberg 5s")
r = ssh("curl -s --max-time 5 -L '" + url + "' -H 'User-Agent: Mozilla/5.0' | wc -c", 12)
print(f"Bytes: {r.strip()}")

fox_url = "https://live.amperwave.net/direct/foxnewsradio-foxnewsradioaac-imc?source=fnr.web"
proxy_fox = "http://localhost:8100/proxy/audio?url=" + urllib.parse.quote(fox_url, safe='')

print("TEST 3: Fox proxy 3s")
r = ssh("curl -s --max-time 3 '" + proxy_fox + "' | wc -c", 8)
print(f"Bytes: {r.strip()}")
