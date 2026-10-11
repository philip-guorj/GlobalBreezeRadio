#!/usr/bin/env python3
"""
服务器端脚本：从 API 拉取 top100 数据，生成 stations_data.js，部署到 www 目录
用于 cron job 定期执行

用法:
    python3 update_builtin_stations.py          # 定期更新
    python3 update_builtin_stations.py --deploy  # 更新 + 部署到 /var/www/breezeradio/www/
"""
import json
import os
import sys
import subprocess
from datetime import datetime

# 配置
API_URL = "http://127.0.0.1:8100/api/v1/stations/top100"
WWW_DIR = "/var/www/breezeradio/www"
OUTPUT = os.path.join(WWW_DIR, "stations_data.js")

# 字段映射
FIELD_MAP = {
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
}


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


def generate_stations_js():
    """从 API 拉取数据并生成 stations_data.js"""
    print(f"从 API 拉取: {API_URL}")
    import urllib.request
    resp = urllib.request.urlopen(API_URL, timeout=15)
    data = json.loads(resp.read())

    top100 = data.get("data", [])
    delay_stats = data.get("delay_stats", {})

    print(f"获取到 {len(top100)} 个电台")
    print(f"Delay 统计: {delay_stats}")

    # 生成 JS 文件
    output = []
    output.append('/**')
    output.append(' * stations_data.js - 内置备用电台（服务器数据库点击率前100）')
    output.append(' * 由 cron job 自动生成，请勿手动编辑')
    output.append(f' * 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    output.append(' * 字段已压缩：n=name, u=url, r=url_resolved, h=homepage, f=favicon,')
    output.append(' * c=country, cc=countrycode, s=state, l=language, lc=languagecodes,')
    output.append(' * t=tags, co=codec, b=bitrate, hl=hls, v=votes, d=delay_ms,')
    output.append(' * cl=clickcount, st=stream_type, lo=lastcheckok, uid=station_uuid, lt=lastchecktime')
    output.append(' */')
    output.append('')
    output.append('const BUILTIN_STATIONS = [')

    for station in top100:
        output.append('    ' + station_to_js(station) + ',')

    output.append('];')
    output.append('')

    # 运行时展开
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
    output.append('    if (_s.lo != null) _s.lastcheckok = _s.lo; if (_s.uid) _s.station_uuid = _s.uid;')
    output.append('    if (_s.lt) _s.lastchecktime = _s.lt;')
    output.append('}')
    output.append('')
    output.append(f'console.log("[stations_data.js] 已加载 {len(top100)} 个备用电台（压缩格式）");')

    content = '\n'.join(output)

    # 写入文件
    os.makedirs(WWW_DIR, exist_ok=True)
    with open(OUTPUT, 'w', encoding='utf-8') as fp:
        fp.write(content)

    size = os.path.getsize(OUTPUT)
    print(f"已生成 {OUTPUT}")
    print(f"文件大小: {size} bytes ({size/1024:.1f} KB)")

    return True


def deploy_to_nginx():
    """部署到 nginx 目录并重启"""
    print("\n部署到 nginx...")
    subprocess.run(["sudo", "systemctl", "restart", "nginx"], check=False)
    print("Nginx 已重启")


def main():
    deploy = "--deploy" in sys.argv

    print("=" * 60)
    print("更新内置电台列表 stations_data.js")
    print("=" * 60)

    try:
        generate_stations_js()
        print("\n✅ 生成成功")

        if deploy:
            deploy_to_nginx()
            print("✅ 部署完成")
        else:
            print("ℹ️  未部署（使用 --deploy 参数部署）")

    except Exception as e:
        print(f"\n❌ 失败: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
