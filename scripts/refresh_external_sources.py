#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
外部清单「定期查新」：拉取 deroverda / mikepierce / junguler 的 m3u 清单，
与库内已有电台做 diff，只把真正新的入库，并把「同名不同源」记成备用源（station_alt_urls）。

跑在服务器上（需要能直连 GitHub + 本地 PG）。

为什么要 alt_urls
  这三个清单最大的价值不是新增，而是给已有台提供备用 URL（死链修复）。
  同一个台在站外换 CDN/端口很常见，记下来以后播放失败可以换源，而不是重新找台。

用法
  python3 refresh_external_sources.py --source deroverda            # 每周
  python3 refresh_external_sources.py --source mikepierce           # 每季度
  python3 refresh_external_sources.py --source junguler             # 每月
  python3 refresh_external_sources.py --source deroverda --dry-run
"""
import argparse
import concurrent.futures
import datetime
import io
import json
import re
import ssl
import sys
import tarfile
import urllib.parse
import urllib.request
import uuid

sys.path.insert(0, '/home/ubuntu/radio/backend')
import verify_audio as va  # noqa: E402

NS = uuid.UUID('6f9c1a52-3d0e-4b7a-9c1e-5a7d2f0b8c31')
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = {'User-Agent': 'Mozilla/5.0 (compatible; br-refresh/1.0)'}

DDL = """
CREATE TABLE IF NOT EXISTS station_alt_urls (
    id           serial PRIMARY KEY,
    station_uuid uuid NOT NULL,
    url          text NOT NULL,
    source       text,
    genre        text,
    added_at     timestamptz DEFAULT now(),
    last_ok_at   timestamptz,
    fail_count   int DEFAULT 0,
    UNIQUE (station_uuid, url)
);
CREATE INDEX IF NOT EXISTS idx_sau_uuid ON station_alt_urls (station_uuid);
"""

GENRE_CC = {'deutsch': 'DE', 'france': 'FR', 'usa': 'US', 'polish': 'PL', 'italian': 'IT',
            'portugal': 'PT', 'romanian': 'RO', 'russian': 'RU', 'spain': 'ES', 'turk': 'TR',
            'india': 'IN', 'greek': 'GR', 'jpop': 'JP', 'schlager': 'DE', 'discofox': 'DE'}
HOST_CC = [('laut.fm', 'DE'), ('streamabc', 'DE'), ('radiohost.de', 'DE'),
           ('securenetsystems', 'US'), ('streamtheworld', 'US'), ('live365', 'US'),
           ('revma', 'US'), ('ihrhls', 'US'), ('streamon.fm', 'US'), ('openstream', 'US'),
           ('radioking', 'FR'), ('ice.infomaniak.ch', 'CH')]
TLD_CC = {'de': 'DE', 'fr': 'FR', 'pl': 'PL', 'br': 'BR', 'ru': 'RU', 'it': 'IT', 'es': 'ES',
          'nl': 'NL', 'ch': 'CH', 'at': 'AT', 'se': 'SE', 'no': 'NO', 'fi': 'FI', 'dk': 'DK',
          'cz': 'CZ', 'gr': 'GR', 'tr': 'TR', 'in': 'IN', 'jp': 'JP', 'us': 'US', 'ca': 'CA',
          'au': 'AU', 'mx': 'MX', 'ar': 'AR', 'cl': 'CL', 'za': 'ZA', 'ie': 'IE', 'pt': 'PT',
          'ro': 'RO', 'hu': 'HU', 'bg': 'BG', 'hr': 'HR', 'rs': 'RS', 'si': 'SI', 'sk': 'SK',
          'ua': 'UA', 'lt': 'LT', 'lv': 'LV', 'ee': 'EE', 'be': 'BE', 'nz': 'NZ'}
CC_NAME = {'DE': 'Germany', 'FR': 'France', 'US': 'The United States Of America', 'PL': 'Poland',
           'IT': 'Italy', 'PT': 'Portugal', 'RO': 'Romania', 'RU': 'Russia', 'ES': 'Spain',
           'TR': 'Turkey', 'IN': 'India', 'GR': 'Greece', 'JP': 'Japan', 'BR': 'Brazil',
           'NL': 'Netherlands', 'CH': 'Switzerland', 'AT': 'Austria', 'SE': 'Sweden',
           'NO': 'Norway', 'FI': 'Finland', 'DK': 'Denmark', 'CZ': 'Czechia', 'CA': 'Canada',
           'AU': 'Australia'}

JUNGULER_FILES = ['60s', '70s', '80s', '90s', 'acid_jazz', 'african', 'alternative', 'ambient',
                  'americana', 'anime', 'arabic', 'asian', 'big_band', 'bluegrass', 'blues',
                  'breakbeat', 'chillout', 'christian', 'classical', 'club', 'college', 'comedy',
                  'country', 'dance', 'deutsch', 'disco', 'discofox', 'downtempo', 'drum_and_bass',
                  'easy_listening', 'ebm', 'electronic', 'eurodance', 'film', 'folk', 'france',
                  'funk', 'goa', 'gospel', 'gothic', 'greek', 'hardcore', 'hardrock', 'hip_hop',
                  'house', 'india', 'indie', 'industrial', 'instrumental', 'italian', 'jazz',
                  'jpop', 'jungle', 'latin', 'lounge', 'metal', 'mixed', 'musical', 'oldies',
                  'opera', 'polish', 'polka', 'pop', 'portugal', 'progressive', 'punk', 'quran',
                  'rap', 'reggae', 'retro', 'rnb', 'rock', 'romanian', 'russian', 'salsa',
                  'schlager', 'ska', 'smooth_jazz', 'soul', 'soundtrack', 'spain', 'spiritual',
                  'sport', 'swing', 'symphonic', 'talk', 'techno', 'top_40', 'trance', 'turk',
                  'urban', 'usa', 'various', 'wave', 'world']


def norm_url(u):
    u = (u or '').strip().lower()
    u = re.sub(r'^https?://', '', u)
    u = re.sub(r'^www\.', '', u)
    return u.rstrip('/')


def norm_name(n):
    n = (n or '').lower()
    n = re.sub(r'[\u3000\s]+', '', n)
    return re.sub(r'[\(\)\[\]\-–—_:：|,\./·]', '', n)


def guess_cc(url, genre):
    g = (genre or '').lower()
    if g in GENRE_CC:
        return GENRE_CC[g]
    host = (urllib.parse.urlsplit(url).hostname or '').lower()
    for key, cc in HOST_CC:
        if key in host:
            return cc
    if host.endswith('.co.uk'):
        return 'GB'
    return TLD_CC.get(host.rsplit('.', 1)[-1] if '.' in host else '', '')


def parse_m3u(text, genre):
    rows, name = [], None
    for line in text.splitlines():
        s = line.strip().lstrip('\ufeff')
        if not s:
            continue
        if s.startswith('#EXTINF'):
            m = re.search(r',\s*(.+)$', s)
            name = m.group(1).strip() if m else ''
        elif s.startswith('#'):
            continue
        else:
            u = s.rstrip(';,')  # 清单里少数条目带尾随 , 或 ;（如 "http://host:8835/,"）
            if u.startswith('http'):
                rows.append({'name': name or '', 'url': u, 'genre': genre})
            name = None
    return rows


def fetch(url, timeout=120):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        return r.read()


def fetch_tarball(repo):
    data = fetch('https://codeload.github.com/%s/tar.gz/refs/heads/main' % repo, 180)
    tf = tarfile.open(fileobj=io.BytesIO(data), mode='r:gz')
    return tf


def load_deroverda():
    tf = fetch_tarball('deroverda/recommended-radio-streams')
    rows = []
    for m in tf.getmembers():
        if '/playlists/' in m.name and m.name.endswith('.m3u'):
            genre = m.name.rsplit('/', 1)[-1][:-4]
            rows += parse_m3u(tf.extractfile(m).read().decode('utf-8', 'replace'), genre)
    return rows


def load_mikepierce():
    tf = fetch_tarball('mikepierce/internet-radio-streams')
    rows = []
    for m in tf.getmembers():
        if m.isfile() and m.name.endswith('.m3u') and '/DEMOTED/' not in m.name:
            stem = m.name.rsplit('/', 1)[-1][:-4]
            for r in parse_m3u(tf.extractfile(m).read().decode('utf-8', 'replace'), ''):
                if r['name'] and r['name'].replace(' ', '').lower() != stem.replace(' ', '').lower():
                    rows.append(r)
    return rows


def load_junguler(max_files=None):
    base = 'https://raw.githubusercontent.com/junguler/m3u-radio-music-playlists/main/'
    files = JUNGULER_FILES[:max_files] if max_files else JUNGULER_FILES

    def one(fn):
        try:
            return parse_m3u(fetch(base + urllib.parse.quote(fn + '.m3u'), 90).decode('utf-8', 'replace'), fn)
        except Exception as e:
            print('  [warn] %s 拉取失败: %s' % (fn, e), flush=True)
            return []

    rows = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for part in ex.map(one, files):
            rows += part
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--source', required=True, choices=['deroverda', 'mikepierce', 'junguler'])
    ap.add_argument('--batch', default='')
    ap.add_argument('--max-new', type=int, default=3000, help='单轮新增上限，保护 2 核机')
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--duration', type=int, default=2)
    ap.add_argument('--max-files', type=int, default=0, help='junguler 只拉前 N 个流派（调试用）')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    today = datetime.date.today()
    batch = args.batch or ('%s-%s' % (args.source, today.strftime('%Y%m%d') if args.source != 'junguler' else today.strftime('%Y%m')))

    print('[refresh] source=%s batch=%s' % (args.source, batch), flush=True)
    rows = {'deroverda': load_deroverda, 'mikepierce': load_mikepierce,
            'junguler': lambda: load_junguler(args.max_files or None)}[args.source]()
    print('[fetch] %d 条原始条目' % len(rows), flush=True)

    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            for stmt in [s.strip() for s in DDL.split(';') if s.strip()]:
                cur.execute(stmt)
            conn.commit()
    finally:
        conn.close()

    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            # 不筛 is_active：被下架的台（is_active=false）URL 也要进 URL 集，
            # 否则每轮都会把「已下架的死台」当成新增重新插入一遍。
            cur.execute("SELECT station_uuid, coalesce(url,''), coalesce(url_resolved,''), name "
                        "FROM stations")
            url_map, name_map = {}, {}
            for suid, u1, u2, nm in cur.fetchall():
                for u in (u1, u2):
                    if u:
                        url_map[norm_url(u)] = suid
                if nm:
                    name_map.setdefault(norm_name(nm), suid)
            cur.execute("SELECT station_uuid, url FROM station_alt_urls")
            for suid, u in cur.fetchall():
                url_map.setdefault(norm_url(u), suid)
    finally:
        conn.close()
    print('[db] 已有 URL %d / 台名 %d' % (len(url_map), len(name_map)), flush=True)

    new_rows, alt_rows, seen, seen_new_names = [], [], set(), set()
    for r in rows:
        k = norm_url(r['url'])
        if not k or k in seen:
            continue
        seen.add(k)
        if k in url_map:
            continue
        nm = norm_name(r['name'])
        if nm and (nm in name_map or nm in seen_new_names):
            # 同名不同源 → 只给库里已有的台记备用源；本轮刚新增的台不记（它本身就是源）
            if nm in name_map:
                alt_rows.append({'station_uuid': name_map[nm], 'url': r['url'],
                                 'genre': r.get('genre', ''), 'name': r['name']})
            continue
        if len(new_rows) >= args.max_new:
            continue
        new_rows.append(r)
        if nm:
            seen_new_names.add(nm)  # 同轮内去重，不污染 name_map（它只存真实 station_uuid）

    print('[diff] 新增 %d 条 / 备用源 %d 条（上限 %d）' % (len(new_rows), len(alt_rows), args.max_new), flush=True)
    if args.dry_run:
        for r in new_rows[:8]:
            print('   + %s | %s | %s' % (guess_cc(r['url'], r.get('genre')), r['name'][:28], r['url'][:60]))
        for r in alt_rows[:5]:
            print('   ~ alt %s → %s' % (r['name'][:24], r['url'][:60]))
        return

    inserted = 0
    conn = va.get_conn()
    try:
        with conn.cursor() as cur:
            for r in new_rows:
                sid = str(uuid.uuid5(NS, norm_url(r['url'])))
                cc = guess_cc(r['url'], r.get('genre'))
                genre = (r.get('genre') or '').strip().lower()
                hls = 1 if r['url'].lower().split('?')[0].endswith('.m3u8') else 0
                cur.execute(
                    "INSERT INTO stations (station_uuid, name, url, url_resolved, homepage, favicon, "
                    "country, countrycode, state, language, languagecodes, tags, codec, bitrate, hls, "
                    "votes, clickcount, clicktrend, lastcheckok, lastchecktime, lastlocalchecktime, "
                    "is_active, created_at, updated_at) VALUES "
                    "(%s,%s,%s,%s,'','',%s,%s,'','','',%s,%s,0,%s,0,0,0,false,NULL,NULL,true,now(),now()) "
                    "ON CONFLICT (station_uuid) DO NOTHING",
                    (sid, r['name'], r['url'], r['url'], CC_NAME.get(cc, ''), cc, genre,
                     'AAC' if hls else '', hls))
                if cur.rowcount:
                    inserted += 1
                    cur.execute("INSERT INTO station_import_log (station_uuid, batch, source, name, url, genre) "
                                "VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT (batch, station_uuid) DO NOTHING",
                                (sid, batch, args.source, r['name'], r['url'], genre))
            for r in alt_rows:
                cur.execute("INSERT INTO station_alt_urls (station_uuid, url, source, genre) "
                            "VALUES (%s,%s,%s,%s) ON CONFLICT (station_uuid, url) DO NOTHING",
                            (r['station_uuid'], r['url'], args.source, r['genre']))
            conn.commit()
    finally:
        conn.close()
    print('[insert] stations +%d，alt_urls +%d' % (inserted, len(alt_rows)), flush=True)

    if inserted:
        import subprocess
        print('[verify] 出声验证批次 %s …' % batch, flush=True)
        subprocess.run([sys.executable, '/home/ubuntu/batch_verify_import.py', '--batch', batch,
                        '--workers', str(args.workers), '--duration', str(args.duration),
                        '--rollback-failed'], check=False)
    print('[refresh] done', flush=True)


if __name__ == '__main__':
    main()
