# -*- coding: utf-8 -*-
"""实测 similar 接口的 CORS 响应头 + 首页 ranking 接口 CORS"""
import urllib.request, json

def check(url, origin='https://localhost'):
    req = urllib.request.Request(url, headers={'Origin': origin})
    try:
        resp = urllib.request.urlopen(req, timeout=15)
        headers = dict(resp.headers)
        print('URL:', url)
        print('  status:', resp.status)
        print('  Access-Control-Allow-Origin:', headers.get('Access-Control-Allow-Origin'))
        print('  Access-Control-Allow-Headers:', headers.get('Access-Control-Allow-Headers'))
        print('  Access-Control-Allow-Methods:', headers.get('Access-Control-Allow-Methods'))
        body = resp.read()[:200].decode('utf-8', errors='ignore')
        print('  body head:', body[:150])
    except Exception as e:
        print('URL:', url)
        print('  ERROR:', e)

# 需要一个土耳其台 uuid 做测试
check('https://breezeradio.com.cn/api/v1/stations/similar?station_uuid=test-uuid&limit=5')
check('https://breezeradio.com.cn/api/v2/ranking?limit=5')
# 也测下 OPTIONS 预检
print('\n--- OPTIONS 预检 ---')
try:
    req = urllib.request.Request(
        'https://breezeradio.com.cn/api/v1/stations/similar?station_uuid=x&limit=3',
        method='OPTIONS',
        headers={
            'Origin': 'https://localhost',
            'Access-Control-Request-Method': 'GET',
        })
    resp = urllib.request.urlopen(req, timeout=15)
    print('OPTIONS status:', resp.status)
    print('  Allow-Origin:', resp.headers.get('Access-Control-Allow-Origin'))
except Exception as e:
    print('OPTIONS ERROR:', e)
