#!/usr/bin/env python3
"""从 API 拉取的电台批次中，按 clickcount 排序取前 100，生成 stations_data.js"""

import json, glob, os

# 读取所有批次
all_stations = []
for f in sorted(glob.glob('D:/Working/Claw/radio-pwa/tmp/batch*.json')):
    with open(f, 'r', encoding='utf-8') as fp:
        d = json.load(fp)
        batch = d.get('data', [])
        all_stations.extend(batch)
    print(f'已读取 {f}: {len(batch)} 条')

print(f'合计: {len(all_stations)} 条')

# 按 clickcount 降序排序，取前 100
all_stations.sort(key=lambda x: x.get('clickcount', 0), reverse=True)
top100 = all_stations[:100]

print(f'Top 100 点击量范围: {top100[0].get("clickcount")} ~ {top100[-1].get("clickcount")}')

# 生成 stations_data.js
# 字段映射：API 字段名 → JS 对象字段名（保持一致）
def station_to_js(s):
    fields = {
        'name': s.get('name', ''),
        'url': s.get('url', ''),
        'url_resolved': s.get('url_resolved', ''),
        'homepage': s.get('homepage', ''),
        'favicon': s.get('favicon', ''),
        'country': s.get('country', ''),
        'countrycode': s.get('countrycode', ''),
        'state': s.get('state', ''),
        'language': s.get('language', ''),
        'languagecodes': s.get('languagecodes', ''),
        'tags': s.get('tags', ''),
        'codec': s.get('codec', ''),
        'bitrate': s.get('bitrate', 0),
        'hls': s.get('hls', 0),
        'votes': s.get('votes', 0),
        'delay_ms': s.get('delay_ms', 0),
        'clickcount': s.get('clickcount', 0),
        'stream_type': s.get('stream_type', 'generic'),
        'lastcheckok': s.get('lastcheckok', False),
        'station_uuid': s.get('station_uuid', ''),
    }
    # 过滤空值
    parts = []
    for k, v in fields.items():
        if v is None or v == '':
            continue
        if isinstance(v, str):
            parts.append(f'        {k}: {json.dumps(v, ensure_ascii=False)},')
        elif isinstance(v, bool):
            parts.append(f'        {k}: {str(v).lower()},')
        else:
            parts.append(f'        {k}: {v},')
    return '{\n' + '\n'.join(parts) + '\n    }'

lines = ['/**', ' * stations_data.js - 内置备用电台（服务器数据库点击率前100）', ' * 由 scripts/fetch-top100.py 自动生成，请勿手动编辑', ' */', '', 'const BUILTIN_STATIONS = [']

for s in top100:
    lines.append(station_to_js(s) + ',')

lines.append('];')
lines.append('')

out = '\n'.join(lines)
out_path = 'D:/Working/Claw/radio-pwa/www/stations_data.js'
with open(out_path, 'w', encoding='utf-8') as fp:
    fp.write(out)

print(f'已写入 {out_path}，共 {len(top100)} 个电台')
