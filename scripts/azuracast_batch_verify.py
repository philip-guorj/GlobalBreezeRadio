#!/usr/bin/env python3
"""
批量验证疑似 AzuraCast 电台 - 使用 asyncio + curl 并行
"""
import sys, os, json, time, re, asyncio
from urllib.parse import urlparse
try:
    import psutil
except ImportError:
    psutil = None

sys.path.insert(0, '/home/ubuntu')
from db_config import get_db_config
import psycopg2, psycopg2.extras


# ====================== 阶段 1：提取数据 ======================

def get_potential_stations():
    cfg = get_db_config()
    conn = psycopg2.connect(**cfg)
    cur = conn.cursor(cursor_factory=psycopg2.extras.DictCursor)

    # grp_a: URL/标签含 azuracast 关键字
    cur.execute("""
        SELECT station_uuid, name, url, url_resolved, tags
        FROM stations WHERE lastcheckok=true
          AND (url_resolved ILIKE '%azuracast%' OR tags ILIKE '%azuracast%')
    """)
    grp_a = [dict(r) for r in cur.fetchall()]

    # grp_b: 80xx 流端口（AzuraCast 默认 Icecast 端口段）
    cur.execute("""
        SELECT station_uuid, name, url, url_resolved, tags
        FROM stations WHERE lastcheckok=true
          AND url_resolved ~ ':(80[0-9][0-9])/'
    """)
    grp_b = [dict(r) for r in cur.fetchall()]

    # grp_c: 路径指纹（AzuraCast 默认 mount /radio.mp3、HLS /hls/、
    #         新版 public listen 路径 /listen/、/stream 等）
    # 仅作候选，后续 status-json.xsl 的 location==AzuraCast 才确认，
    # 误报无害；按点击量排序 + LIMIT 控制扫描量。
    cur.execute("""
        SELECT station_uuid, name, url, url_resolved, tags
        FROM stations WHERE lastcheckok=true
          AND (url_resolved ~ '/radio\.mp3(/|\?|$)'
               OR url_resolved ~ '/listen/'
               OR url_resolved ~ '/hls/'
               OR url_resolved ~ '/(live|stream|radiostream)\.(mp3|aac|m4a|ogg|opus)(/|\?|$)'
               OR url_resolved ILIKE '%/stream%')
        ORDER BY clickcount DESC NULLS LAST
        LIMIT 5000
    """)
    grp_c = [dict(r) for r in cur.fetchall()]

    cur.close(); conn.close()
    seen = set(r['station_uuid'] for r in grp_a)
    result = list(grp_a)
    for r in grp_b + grp_c:
        if r['station_uuid'] not in seen:
            result.append(r)
            seen.add(r['station_uuid'])
    return result


def extract_hosts(stations):
    hosts = {}
    for s in stations:
        for f in ['url_resolved', 'url']:
            url = (s.get(f) or '').split(';')[0].strip()
            if url.startswith('http'):
                try:
                    p = urlparse(url)
                    hp = f"{p.hostname}:{p.port or (443 if p.scheme=='https' else 80)}"
                    if hp not in hosts:
                        hosts[hp] = {'host': p.hostname, 'port': p.port or 80, 'count': 0, 'stations': []}
                    hosts[hp]['count'] += 1
                    hosts[hp]['stations'].append({'uuid': s['station_uuid'], 'name': s['name'], 'url': url})
                    break
                except: continue
    return hosts


# ====================== 阶段 2：并发 curl 测试 ======================

async def curl_json(url, timeout=6):
    """异步 curl 获取 JSON"""
    proc = await asyncio.create_subprocess_exec(
        "curl", "-s", "--max-time", str(timeout), url, "-k",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout + 2)
        if proc.returncode == 0 and stdout:
            return json.loads(stdout.decode())
    except: pass
    return None


async def test_one_host(host_port, info, sem):
    """测试单个 host 是否为 AzuraCast"""
    async with sem:
        t0 = time.time()

        for scheme in ['https', 'http']:
            url = f"{scheme}://{host_port}/status-json.xsl"
            data = await curl_json(url, 6)
            if data and data.get('icestats', {}).get('location') == 'AzuraCast':
                ice_host = data['icestats'].get('host', '')
                admin = data['icestats'].get('admin', '')
                if ice_host:
                    # AzuraCast 的 API 在 Web 端口 (443/80) 上，不是 Icecast 流端口
                    web_url = f"{scheme}://{ice_host}"
                else:
                    web_url = f"{scheme}://{host_port}"
                info['is_azuracast'] = True
                info['web_url'] = web_url
                info['admin'] = admin
                info['test_time'] = time.time() - t0

                # 验证 nowplaying
                for api_url in [f"{web_url}/api/nowplaying", f"{web_url}/api/live/nowplaying"]:
                    np_data = await curl_json(api_url, 6)
                    if np_data:
                        slist = np_data if isinstance(np_data, list) else [np_data]
                        info['np_stations'] = []
                        for np in slist:
                            s = np.get('station', {})
                            song = np.get('now_playing', {}).get('song', {})
                            ttl = song.get('title', '') or ''
                            art = song.get('artist', '') or ''
                            info['np_stations'].append({
                                'name': s.get('name', ''),
                                'song': f"{ttl} - {art}".strip(' -'),
                                'listen_url': s.get('mounts', [{}])[0].get('url', '') if s.get('mounts') else ''
                            })
                        info['np_count'] = len(slist)
                        info['nowplaying_ok'] = True
                        break
                return

        info['is_azuracast'] = False
        info['test_time'] = time.time() - t0


async def batch_test(hosts_dict, concurrency=10):
    """并行测试所有 host"""
    sem = asyncio.Semaphore(concurrency)
    hosts_list = sorted(hosts_dict.items(), key=lambda x: -x[1]['count'])
    total = len(hosts_list)

    print(f"\n  共 {total} 个 host，并发 {concurrency}")
    print(f"  开始时间: {time.strftime('%H:%M:%S')}\n")

    t_start = time.time()
    ac_count = [0]  # mutable counter

    async def wrapped(hp, info):
        await test_one_host(hp, info, sem)
        if info.get('is_azuracast'):
            ac_count[0] += 1
            elapsed = time.time() - t_start
            print(f"  [OK] {hp:30s} | {info.get('web_url',''):40s} | +{info.get('np_count',0):2d} stations | {elapsed:.0f}s")

    tasks = [wrapped(hp, info) for hp, info in hosts_list]
    # 分批 + CPU 限流
    done = 0
    cpu_wait = 0.0
    for i in range(0, len(tasks), concurrency):
        batch = tasks[i:i+concurrency]
        await asyncio.gather(*batch)
        done += len(batch)

        # CPU 监控：超过 40% 则主动等待，降低负载
        if psutil and done % (concurrency * 2) == 0:
            cpu_pct = psutil.cpu_percent(interval=0.3)
            if cpu_pct > 40:
                wait = min((cpu_pct - 40) / 20.0, 3.0)
                cpu_wait += wait
                print(f"  [CPU] {cpu_pct:.0f}% > 40% → 等待 {wait:.1f}s")
                await asyncio.sleep(wait)

        if done % 200 == 0 or done == len(tasks):
            elapsed = time.time() - t_start
            speed = done / elapsed if elapsed > 0 else 0
            eta = (total - done) / speed if speed > 0 else 0
            print(f"  ... 进度: {done}/{total} | 发现 {ac_count[0]} AC | 耗时 {elapsed:.0f}s | 预计剩余 {eta:.0f}s | CPU等待 {cpu_wait:.0f}s")

    return ac_count[0]


# ====================== 主流程 ======================

def main():
    print("=" * 70)
    print("  AzuraCast 批量验证 (asyncio + curl)")
    print("=" * 70)

    # 阶段 1
    print(f"\n{'='*60}\n  阶段 1：提取数据\n{'='*60}")
    stations = get_potential_stations()
    hosts_dict = extract_hosts(stations)
    print(f"  提取到 {len(hosts_dict)} 个唯一 host:port")

    # 阶段 2
    print(f"\n{'='*60}\n  阶段 2：并行测试\n{'='*60}")
    t0 = time.time()
    ac_count = asyncio.run(batch_test(hosts_dict, concurrency=10))
    elapsed = time.time() - t0

    # 汇总
    total = len(hosts_dict)
    print(f"\n{'='*70}")
    print(f"  汇总")
    print(f"{'='*70}")
    print(f"  总 Host:              {total}")
    print(f"  确认 AzuraCast 实例:  {ac_count}")
    print(f"  总耗时:               {elapsed:.0f}s ({elapsed/60:.1f}min)")

    if ac_count > 0:
        print(f"\n  AzuraCast 实例清单:")
        print(f"  {'':4s} {'Host':30s} {'Web URL':40s} {'Stations':>8s} {'NowPlaying':>10s}")
        print(f"  {'':4s} {'-'*30} {'-'*40} {'-'*8} {'-'*10}")
        for i, hp in enumerate(sorted(hosts_dict.keys()), 1):
            info = hosts_dict[hp]
            if info.get('is_azuracast'):
                np_ok = "[OK]" if info.get('nowplaying_ok') else "[--]"
                print(f"  {i:3d}. {hp:30s} {info.get('web_url',''):40s} {info['count']:8d} {np_ok:>10s}")

        print(f"\n  各实例旗下电台:")
        for hp in sorted(hosts_dict.keys()):
            info = hosts_dict[hp]
            if info.get('is_azuracast'):
                print(f"\n  [{hp}] ({info.get('web_url','')}) - {info['count']} 个电台")
                for s in info['stations'][:5]:
                    print(f"    └ {s['name'][:45]:45s} | {s['url'][:50]}")
                if info['count'] > 5:
                    print(f"    ... 还有 {info['count']-5} 个")

    # 保存结果
    output = {
        "summary": {
            "total_hosts": total, "azuracast_confirmed": ac_count,
            "pct": round(ac_count/total*100, 1) if total else 0,
            "elapsed_s": round(elapsed, 1)
        },
        "instances": []
    }
    for hp, info in hosts_dict.items():
        if info.get('is_azuracast'):
            output["instances"].append({
                "host_port": hp, "web_url": info.get('web_url'),
                "station_count": info['count'], "nowplaying_ok": info.get('nowplaying_ok', False),
                "np_count": info.get('np_count', 0),
                "stations": info['stations'][:100],  # 最多100
                "np_stations": info.get('np_stations', [])
            })

    with open("/home/ubuntu/azuracast_batch_results.json", 'w') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    print(f"\n  结果: /home/ubuntu/azuracast_batch_results.json")

    # 缓存
    cache = {hp: {"web_url": info['web_url'], "nowplaying_ok": info.get('nowplaying_ok', False)}
             for hp, info in hosts_dict.items() if info.get('is_azuracast')}
    with open("/home/ubuntu/azuracast_hosts_cache.json", 'w') as f:
        json.dump(cache, f)
    print(f"  缓存: /home/ubuntu/azuracast_hosts_cache.json ({len(cache)} 条)")

    print(f"\n{'='*70}")
    print(f"  批量验证完成")
    print(f"{'='*70}")


if __name__ == "__main__":
    main()
