#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断三个有问题的电台流"""
import requests
import sys
import io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

PROXY = "https://breezeradio.com.cn/proxy/audio?url="

STREAMS = {
    "FOX News Radio": "https://live.amperwave.net/direct/foxnewsradio-foxnewsradioaac-imc?source=fnr.web",
    "BBC Radio 4 (128k)": "http://as-hls-ww-live.akamaized.net/pool_55057080/live/ww/bbc_radio_fourfm/bbc_radio_fourfm.isml/bbc_radio_fourfm-audio%3d128000.norewind.m3u8",
    "Phoenix Info": "http://playtv-live.ifeng.com/live/06OLEEWQKN4_audio.m3u8",
}

def test_stream(name, url, use_proxy=False):
    test_url = (PROXY + requests.utils.quote(url, safe='')) if use_proxy else url
    mode = "proxy" if use_proxy else "direct"
    
    print(f"\n{'='*60}")
    print(f"TEST: {name} ({mode})")
    print(f"URL: {test_url[:120]}...")
    
    try:
        resp = requests.get(test_url, timeout=20, stream=True)
        print(f"  Status: {resp.status_code}")
        print(f"  Content-Type: {resp.headers.get('content-type', 'N/A')}")
        print(f"  Content-Length: {resp.headers.get('content-length', 'N/A')}")
        
        data = b""
        for chunk in resp.iter_content(chunk_size=4096):
            data += chunk
            if len(data) >= 4096:
                break
        resp.close()
        
        print(f"  Read: {len(data)} bytes")
        text = data.decode('utf-8', errors='ignore')
        print(f"  Preview: {text[:300]}")
        
        if '#EXTM3U' in text or '#EXTINF' in text:
            lines = text.strip().split('\n')
            segs = [l.strip() for l in lines if l.strip() and not l.strip().startswith('#')]
            print(f"  M3U8: {len(lines)} lines, {len(segs)} segments")
            if '#EXT-X-ENDLIST' in text:
                print("  TYPE: VOD (has ENDLIST)")
            else:
                print("  TYPE: LIVE (no ENDLIST)")
            # 试下载第一个ts
            if segs:
                ts_url = segs[0]
                if not ts_url.startswith('http'):
                    from urllib.parse import urljoin
                    ts_url = urljoin(url, ts_url)
                print(f"\n  First segment: {ts_url[:120]}")
                ts_test = (PROXY + requests.utils.quote(ts_url, safe='')) if use_proxy else ts_url
                try:
                    ts_resp = requests.get(ts_test, timeout=15)
                    print(f"  Segment status: {ts_resp.status_code}, size: {len(ts_resp.content)} bytes")
                    if len(ts_resp.content) > 0:
                        # Check for AAC sync word or MPEG sync word
                        hdr = ts_resp.content[:4]
                        print(f"  Segment header hex: {hdr.hex()}")
                except Exception as e2:
                    print(f"  Segment download failed: {e2}")
        
        print(f"\n  [OK] {name} ({mode}) accessible")
        return True
    except Exception as e:
        print(f"\n  [FAIL] {name} ({mode}): {e}")
        return False

def main():
    for name, url in STREAMS.items():
        test_stream(name, url, use_proxy=False)
        test_stream(name, url, use_proxy=True)

if __name__ == "__main__":
    main()