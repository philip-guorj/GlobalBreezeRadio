import subprocess, sys

code = r"""
import requests, sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8')

PROXY = "https://breezeradio.com.cn/proxy/audio?url="

print("=== FOX News Radio ===")
url = "https://live.amperwave.net/direct/foxnewsradio-foxnewsradioaac-imc?source=fnr.web"
try:
    r = requests.get(url, timeout=8, stream=True)
    print("Direct: %d, CT=%s" % (r.status_code, r.headers.get('content-type','?')))
    d = b""
    for c in r.iter_content(4096):
        d += c
        if len(d) > 2048: break
    r.close()
    print("  %d bytes, hex=%s" % (len(d), d[:4].hex()))
except Exception as e:
    print("Direct FAIL: %s" % e)

try:
    purl = PROXY + requests.utils.quote(url, safe='')
    r2 = requests.get(purl, timeout=8, stream=True)
    print("Proxy: %d, CT=%s" % (r2.status_code, r2.headers.get('content-type','?')))
    d2 = b""
    for c in r2.iter_content(4096):
        d2 += c
        if len(d2) > 2048: break
    r2.close()
    print("  %d bytes, hex=%s" % (len(d2), d2[:4].hex()))
except Exception as e:
    print("Proxy FAIL: %s" % e)

print("")
print("=== BBC Radio 4 ===")
url2 = "http://as-hls-ww-live.akamaized.net/pool_55057080/live/ww/bbc_radio_fourfm/bbc_radio_fourfm.isml/bbc_radio_fourfm-audio=128000.norewind.m3u8"
try:
    purl2 = PROXY + requests.utils.quote(url2, safe='')
    r3 = requests.get(purl2, timeout=10)
    print("Proxy: %d, CT=%s, len=%d" % (r3.status_code, r3.headers.get('content-type','?'), len(r3.content)))
    print("Content: %s" % r3.text[:400])
except Exception as e:
    print("Proxy FAIL: %s" % e)

print("")
print("=== Phoenix Info ===")
url3 = "http://playtv-live.ifeng.com/live/06OLEEWQKN4_audio.m3u8"
try:
    purl3 = PROXY + requests.utils.quote(url3, safe='')
    r4 = requests.get(purl3, timeout=10)
    print("Proxy: %d, CT=%s, len=%d" % (r4.status_code, r4.headers.get('content-type','?'), len(r4.content)))
    print("Content: %s" % r4.text[:400])
except Exception as e:
    print("Proxy FAIL: %s" % e)
"""

result = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True, timeout=90, encoding='utf-8')
print(result.stdout)
if result.stderr:
    print("STDERR:", result.stderr[:500])
