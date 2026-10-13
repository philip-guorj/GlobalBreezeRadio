# -*- coding: utf-8 -*-
"""公网接口诊断：短链接生成与解析"""
import json
import urllib.request
import urllib.error

def req(method, url, body=None, timeout=20):
    try:
        data = json.dumps(body).encode() if body else None
        r = urllib.request.Request(url, data=data, method=method)
        if body:
            r.add_header('Content-Type', 'application/json')
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, resp.read().decode('utf-8', errors='replace')[:500]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', errors='replace')[:500]
    except Exception as e:
        return None, f"异常: {e}"

print("=== 1. POST https://breezeradio.com.cn/api/shorten ===")
code, body = req('POST', 'https://breezeradio.com.cn/api/shorten',
                 {'url': 'https://breezeradio.com.cn/live/test-uuid-12345'})
print(f"HTTP {code}")
print(f"Body: {body}")

print("\n=== 2. GET https://s.breezeradio.com.cn/dR ===")
code, body = req('GET', 'https://s.breezeradio.com.cn/dR')
print(f"HTTP {code}")
print(f"Body: {body}")

print("\n=== 3. GET https://s.breezeradio.com.cn/api/（探测子域名转发目标）===")
code, body = req('GET', 'https://s.breezeradio.com.cn/api/')
print(f"HTTP {code}")
print(f"Body: {body}")

print("\n=== 4. GET https://breezeradio.com.cn/api/（主域 API 探测）===")
code, body = req('GET', 'https://breezeradio.com.cn/api/')
print(f"HTTP {code}")
print(f"Body: {body}")
