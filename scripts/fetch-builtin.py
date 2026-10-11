#!/usr/bin/env python3
"""从生产服务器 API 拉取备用电台（240个），生成 stations_data.js"""
import json, os, sys
from datetime import datetime

import urllib.request
import ssl

# 从生产服务器拉取备用电台（已在服务器端按语种分类生成，英语40+热门语种各20）
# 主域名已切到 breezeradio.com.cn，旧域名 globalbreezeradio.com 会 301 且易超时，故按序尝试
API_URLS = [
    "https://breezeradio.com.cn/api/v1/stations/builtin",
    "https://globalbreezeradio.com/api/v1/stations/builtin",
    # 本地开发环境
    "http://127.0.0.1:8100/api/v1/stations/builtin",
]
OUTPUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "www", "stations_data.js")

# SSL 上下文（跳过证书验证，兼容 Windows 环境）
_ssl_ctx = ssl.create_default_context()
_ssl_ctx.check_hostname = False
_ssl_ctx.verify_mode = ssl.CERT_NONE

# 请求头（模拟浏览器，避免 CDN/WAF 拦截）
_headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': 'application/json',
}

print(f"从 API 拉取备用电台，候选数据源 {len(API_URLS)} 个")
data = None
for _url in API_URLS:
    for _attempt in (1, 2):
        try:
            req = urllib.request.Request(_url, headers=_headers)
            resp = urllib.request.urlopen(req, context=_ssl_ctx, timeout=30)
            data = json.loads(resp.read())
            print(f"[OK] 拉取成功: {_url}")
            break
        except Exception as e:
            print(f"[FAIL] 第{_attempt}次 拉取失败 {_url}: {type(e).__name__} {e}")
    if data is not None:
        break
if data is None:
    # 兜底：使用仓库内的 builtin_stations.json 镜像（由服务器生成后同步而来）
    _mirror = os.path.join(os.path.dirname(OUTPUT), "builtin_stations.json")
    if os.path.exists(_mirror):
        with open(_mirror, encoding="utf-8") as fp:
            data = json.load(fp)
        print(f"[OK] 数据源均为 URL 失败，改用本地镜像: {_mirror}")
if data is None:
    print("全部数据源均失败，无法生成备用电台文件")
    sys.exit(1)

stations = data.get("data", data) if isinstance(data, dict) else data
# 如果返回的是 dict 格式 {count, data} 提取 data 字段
if isinstance(data, dict) and "data" in data:
    stations = data["data"]

print(f"获取到 {len(stations)} 个备用电台")

# 字段映射：API 字段名 → 压缩字段名
FIELD_MAP = {
    'id': 'di',
    'name': 'n',
    'url': 'u',
    'url_resolved': 'r',
    'homepage': 'h',
    'favicon': 'f',
    'country': 'c',
    'countrycode': 'cc',
    'state': 's',
    'language': 'l',
    'languagecodes': 'lc',
    'tags': 't',
    'codec': 'co',
    'bitrate': 'b',
    'hls': 'hl',
    'votes': 'v',
    'delay_ms': 'd',
    'clickcount': 'cl',
    'stream_type': 'st',
    'lastcheckok': 'lo',
    'station_uuid': 'uid',
    'lastchecktime': 'lt',
    'audio_type': 'at',
    'audio_speech_rate': 'sr',
}

REVERSE_MAP = {v: k for k, v in FIELD_MAP.items()}

def station_to_js(s):
    """生成压缩格式的电台对象"""
    parts = []
    for api_key, short_key in FIELD_MAP.items():
        val = s.get(api_key)
        if val is None or val == '' or val == 0 or val is False:
            continue
        if isinstance(val, str):
            val = val.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('\r', '\\r').replace('\t', '\\t')
            parts.append(f'"{short_key}":"{val}"')
        elif isinstance(val, bool):
            parts.append(f'"{short_key}":{str(val).lower()}')
        elif isinstance(val, (int, float)):
            parts.append(f'"{short_key}":{val}')
    return '{' + ','.join(parts) + '}'

# 生成 JS 文件
output = []
output.append('/**')
output.append(' * stations_data.js - 内置备用电台（按语种分类，英语前40+热门语种各前20）')
output.append(' * 由 scripts/fetch-builtin.py 自动生成，请勿手动编辑')
output.append(f' * 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
output.append(' * 字段已压缩：di=id, n=name, u=url, r=url_resolved, h=homepage, f=favicon,')
output.append(' * c=country, cc=countrycode, s=state, l=language, lc=languagecodes,')
output.append(' * t=tags, co=codec, b=bitrate, hl=hls, v=votes, d=delay_ms,')
output.append(' * cl=clickcount, st=stream_type, lo=lastcheckok, uid=station_uuid, lt=lastchecktime,')
output.append(' * at=audio_type, sr=audio_speech_rate')
output.append(' */')
output.append('')
output.append('const BUILTIN_STATIONS = [')

for station in stations:
    output.append('    ' + station_to_js(station) + ',')

output.append('];')
output.append('')

# 添加展开映射函数
output.append('// 运行时展开：将压缩字段名映射为标准字段名（原地修改 BUILTIN_STATIONS）')
output.append('for (var _i = 0; _i < BUILTIN_STATIONS.length; _i++) {')
output.append('    var _s = BUILTIN_STATIONS[_i];')
output.append('    if (_s.n) _s.name = _s.n; if (_s.u) _s.url = _s.u;')
output.append('    if (_s.r) _s.url_resolved = _s.r; if (_s.h) _s.homepage = _s.h;')
output.append('    if (_s.f) _s.favicon = _s.f; if (_s.c) _s.country = _s.c;')
output.append('    if (_s.cc) _s.countrycode = _s.cc; if (_s.s) _s.state = _s.s;')
output.append('    if (_s.l) _s.language = _s.l; if (_s.lc) _s.languagecodes = _s.lc;')
output.append('    if (_s.t) _s.tags = _s.t; if (_s.co) _s.codec = _s.co;')
output.append('    if (_s.b != null) _s.bitrate = _s.b; if (_s.hl != null) _s.hls = _s.hl;')
output.append('    if (_s.v != null) _s.votes = _s.v; if (_s.d != null) _s.delay_ms = _s.d;')
output.append('    if (_s.cl != null) _s.clickcount = _s.cl; if (_s.st) _s.stream_type = _s.st;')
output.append('    if (_s.di != null) _s.id = _s.di; if (_s.lo != null) _s.lastcheckok = _s.lo; if (_s.uid) _s.station_uuid = _s.uid;')
output.append('    if (_s.lt) _s.lastchecktime = _s.lt;')
output.append('    if (_s.at) _s.audio_type = _s.at; if (_s.sr != null) _s.audio_speech_rate = _s.sr;')
output.append('}')
output.append('')
output.append('console.log("[stations_data.js] 已加载 ' + str(len(stations)) + ' 个备用电台（压缩格式）");')

with open(OUTPUT, 'w', encoding='utf-8') as fp:
    fp.write('\n'.join(output))

size = os.path.getsize(OUTPUT)
count = len(stations)
print(f'已生成 {OUTPUT}')
print(f'电台数量: {count}')
print(f'文件大小: {size} bytes ({size/1024:.1f} KB)')
