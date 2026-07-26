import requests, sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

PROXY = "https://breezeradio.com.cn/proxy/audio?url="

# Test 1: FOX News (direct AAC stream)
print("=== FOX News Radio ===")
url = "https://live.amperwave.net/direct/foxnewsradio-foxnewsradioaac-imc?source=fnr.web"
try:
    r = requests.get(url, timeout=10, stream=True)
    print(f"Direct: {r.status_code}, CT={r.headers.get('content-type','?')}")
    d = b""
    for c in r.iter_content(4096):
        d += c
        if len(d) > 4096: break
    r.close()
    print(f"  Read {len(d)} bytes, header={d[:8].hex()}")
except Exception as e:
    print(f"Direct FAIL: {e}")

try:
    purl = PROXY + requests.utils.quote(url, safe='')
    r2 = requests.get(purl, timeout=10, stream=True)
    print(f"Proxy: {r2.status_code}, CT={r2.headers.get('content-type','?')}")
    d2 = b""
    for c in r2.iter_content(4096):
        d2 += c
        if len(d2) > 4096: break
    r2.close()
    print(f"  Read {len(d2)} bytes, header={d2[:8].hex()}")
except Exception as e:
    print(f"Proxy FAIL: {e}")

# Test 2: BBC Radio 4
print("\n=== BBC Radio 4 ===")
url2 = "http://as-hls-ww-live.akamaized.net/pool_55057080/live/ww/bbc_radio_fourfm/bbc_radio_fourfm.isml/bbc_radio_fourfm-audio%3d128000.norewind.m3u8"
try:
    purl2 = PROXY + requests.utils.quote(url2, safe='')
    r3 = requests.get(purl2, timeout=10)
    print(f"Proxy: {r3.status_code}, CT={r3.headers.get('content-type','?')}, len={len(r3.content)}")
    txt = r3.text[:500]
    print(f"Content:\n{txt}")
except Exception as e:
    print(f"Proxy FAIL: {e}")

# Test 3: Phoenix Info
print("\n=== Phoenix Info ===")
url3 = "http://playtv-live.ifeng.com/live/06OLEEWQKN4_audio.m3u8"
try:
    purl3 = PROXY + requests.utils.quote(url3, safe='')
    r4 = requests.get(purl3, timeout=10)
    print(f"Proxy: {r4.status_code}, CT={r4.headers.get('content-type','?')}, len={len(r4.content)}")
    txt2 = r4.text[:500]
    print(f"Content:\n{txt2}")
except Exception as e:
    print(f"Proxy FAIL: {e}")
