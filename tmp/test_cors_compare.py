# -*- coding: utf-8 -*-
"""对比多个接口的 CORS 响应头，确认是 similar 接口独有还是所有接口都缺"""
import urllib.request, json

urls = [
    'https://breezeradio.com.cn/api/v1/stations/similar?station_uuid=test&limit=3',
    'https://breezeradio.com.cn/api/v1/stations/builtin?limit=3',
    'https://breezeradio.com.cn/api/v2/ranking?limit=3',
    'https://breezeradio.com.cn/api/v1/search?q=test&limit=3',
]

for url in urls:
    req = urllib.request.Request(url, headers={'Origin': 'https://localhost'})
    try:
        resp = urllib.request.urlopen(req, timeout=15)
        print('URL:', url)
        print('  status:', resp.status)
        print('  ACAO:', resp.headers.get('Access-Control-Allow-Origin'))
        print('  ACAM:', resp.headers.get('Access-Control-Allow-Methods'))
    except Exception as e:
        print('URL:', url, 'ERROR:', e)
    print()
