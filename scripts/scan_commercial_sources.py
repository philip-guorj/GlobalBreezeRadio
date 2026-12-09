#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""扫描全库主源仍在商业平台（蜻蜓 / 喜马拉雅 / 荔枝）的电台，并寻找官方替代源。

输出四份 TSV（不给库写任何东西）：
  commercial_swap.tsv   同名官方源已在库 → 可直接换主源
  commercial_fuzzy.tsv  名字近似（包含关系/相似度≧0.88）→ 需人工确认
  commercial_pool.tsv   候选池里有官方同名源 → 可从池子换
  commercial_no_alt.tsv 找不到官方替代 → 维持现状

用法：python3 scripts/scan_commercial_sources.py [--out DIR]
"""
import argparse
import difflib
import os
import re
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, '.env'))
import paramiko  # noqa: E402

COMMERCIAL = ('qtfm.cn', 'qingting.fm', 'ximalaya', 'xmcdn', 'lizhi', 'kuaishou', 'douyin')
# 官方 / 非商业源域名特征（用于给替代源打标签，不参与判定）
OFFICIAL_HINT = ('cnr.cn', 'cri.cn', 'vojs.cn', 'hrbtv.net', 'cztv.com', 'hndt.com',
                 'hebtv.com', 'iqilu.com', 'zohi.tv', 'jlntv.cn', 'ynradio.cn',
                 'ginnet.cloud', 'hnradio.com', 'goldfm.cn', 'gov.cn')


def norm_name(s):
    return re.sub(r'[\s\(\)（）·・\-_/、,，.。]', '', (s or '')).lower()


def host_of(url):
    return (url or '').split('://')[-1].split('/')[0].lower()


def is_commercial(url):
    h = host_of(url)
    return any(c in h for c in COMMERCIAL)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='/Users/apple/.hermes/cache/scratch')
    args = ap.parse_args()

    host = os.getenv('BR_SSH_SERVER') or sys.exit('.env 缺少 BR_SSH_SERVER')
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(host, username=os.getenv('BR_SSH_USER'),
                key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=25,
                allow_agent=False, look_for_keys=False)

    def psql(sql, t=600):
        cmd = ("PGPASSWORD='%s' psql -h %s -p %s -U %s -d %s -At -f -" %
               (os.getenv('BR_DB_PASSWORD'), os.getenv('BR_DB_HOST'),
                os.getenv('BR_DB_PORT'), os.getenv('BR_DB_USER'), os.getenv('BR_DB_NAME')))
        i, o, e = ssh.exec_command(cmd, timeout=t)
        i.write(sql)
        i.channel.shutdown_write()
        out, err = o.read().decode(errors='replace'), e.read().decode(errors='replace')
        if 'ERROR' in err:
            raise RuntimeError(err.strip()[:600])
        return out.strip()

    print('[1/4] 拉取全库活跃台 …')
    raw = psql("""SELECT station_uuid||chr(9)||replace(name,chr(9),' ')||chr(9)||coalesce(url_resolved,'')
                       ||chr(9)||coalesce(delay_ms,0)||chr(9)||coalesce(lastcheckok,false)
                       ||chr(9)||coalesce(countrycode,'')
                  FROM stations WHERE is_active;""")
    all_rows = [l.split('\t') for l in raw.splitlines() if l.count('\t') >= 5]
    print('    活跃台', len(all_rows))

    commercial = [r for r in all_rows if is_commercial(r[2])]
    officials = [r for r in all_rows if not is_commercial(r[2])]
    print('    商业源', len(commercial), '/ 官方或其它源', len(officials))

    # 官方源按归一化名字建索引
    idx = {}
    for r in officials:
        k = norm_name(r[1])
        if k:
            idx.setdefault(k, []).append(r)

    # 候选池里的官方源
    pool_raw = psql("""SELECT replace(name,chr(9),' ')||chr(9)||url||chr(9)||src||chr(9)||coalesce(tier,'')
                         FROM station_candidates WHERE promote_uuid IS NULL AND alive;""")
    pool = []
    for l in pool_raw.splitlines():
        p = l.split('\t')
        if len(p) >= 4 and not is_commercial(p[1]):
            pool.append(p)
    pool_idx = {}
    for p in pool:
        pool_idx.setdefault(norm_name(p[0]), []).append(p)
    print('    候选池官方源', len(pool))

    swap, fuzzy, from_pool, no_alt = [], [], [], []
    for uuid_, name, url, delay, ok, cc in commercial:
        k = norm_name(name)
        hit = idx.get(k)
        if hit:
            best = sorted(hit, key=lambda x: (x[4] != 't', int(x[3] or 0)))[0]
            swap.append((uuid_, name, url, host_of(url), best[2], host_of(best[2]),
                         best[3], cc, int(delay or 0), ok))
            continue
        phit = pool_idx.get(k)
        if phit:
            best = phit[0]
            from_pool.append((uuid_, name, url, host_of(url), best[1], best[2], best[3], cc))
            continue
        # 近似匹配：包含关系（长度差 ≤4）或相似度 ≥0.88
        cand = None
        if len(k) >= 4:
            for ok_, lst in idx.items():
                if len(ok_) >= 4 and (k in ok_ or ok_ in k) and abs(len(ok_) - len(k)) <= 4:
                    cand = (ok_, lst)
                    break
        if not cand:
            close = difflib.get_close_matches(k, list(idx), n=1, cutoff=0.88)
            if close:
                cand = (close[0], idx[close[0]])
        if cand:
            best = sorted(cand[1], key=lambda x: (x[4] != 't', int(x[3] or 0)))[0]
            fuzzy.append((uuid_, name, url, cand[0], best[2], host_of(best[2]),
                          best[3], cc))
            continue
        no_alt.append((uuid_, name, url, host_of(url), cc, int(delay or 0), ok))

    out = args.out
    os.makedirs(out, exist_ok=True)

    def dump(fn, header, rows):
        p = os.path.join(out, fn)
        with open(p, 'w', encoding='utf-8') as f:
            f.write('\t'.join(header) + '\n')
            for r in rows:
                f.write('\t'.join(str(x) for x in r) + '\n')
        print(f'    {fn}: {len(rows)} 行 → {p}')
        return p

    print('[2/4] 写清单 …')
    dump('commercial_swap.tsv',
         ['station_uuid', 'name', 'cur_url', 'cur_host', 'official_url', 'official_host',
          'official_delay_ms', 'countrycode', 'cur_delay_ms', 'cur_ok'], swap)
    dump('commercial_pool.tsv',
         ['station_uuid', 'name', 'cur_url', 'cur_host', 'pool_url', 'pool_src', 'pool_tier', 'cc'],
         from_pool)
    dump('commercial_fuzzy.tsv',
         ['station_uuid', 'name', 'cur_url', 'matched_name', 'official_url', 'official_host',
          'official_delay_ms', 'cc'], fuzzy)
    dump('commercial_no_alt.tsv',
         ['station_uuid', 'name', 'url', 'host', 'cc', 'delay_ms', 'ok'], no_alt)

    print('[3/4] 汇总')
    print(f'    商业源合计      {len(commercial)}')
    print(f'    可直接换（库内） {len(swap)}')
    print(f'    可从池子换      {len(from_pool)}')
    print(f'    近似待确认      {len(fuzzy)}')
    print(f'    无官方替代      {len(no_alt)}')

    print('[4/4] 明细')
    print('\n  按当前域名：')
    for h, n in Counter(host_of(r[2]) for r in commercial).most_common(10):
        print(f'    {h:34s} {n}')
    print('\n  可直接换的样例（当前源 → 官方源）：')
    for r in swap[:8]:
        print(f'    {r[1][:22]:22s} {r[3][:26]:26s} → {r[5][:26]:26s} {r[6]:>5}ms')
    print('\n  无替代的样例：')
    for r in no_alt[:8]:
        print(f'    {r[1][:22]:22s} {r[3][:26]:26s} ok={r[6][0]} {r[5]}ms')


if __name__ == '__main__':
    main()
