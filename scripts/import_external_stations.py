#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把外部清单（mikepierce / deroverda / junguler 等）的电台导入 stations，并按批次记账。

与 docs/station-candidates.md 那套的区别
  * 候选池（station_candidates）= 需要人工/观察筛选的来源（喜马拉雅等有法务风险的）；
  * 本脚本 = 已经抽样验证过、直接进主库的来源，走「批次 + 体检 + 可回滚」流程。

记账表 station_import_log
  batch           批次名（step1 / junguler-1 …），回滚与通过率统计都按它
  verified_ok     体检结果由 verify_audio.py 回写（scripts/batch_verify.py）
  rollback_at     下架时间（回滚是 is_active=false，不是删除，收藏/历史不会断）

导入口径
  * station_uuid = uuid5(NS, 规范化 URL)，重复跑幂等；
  * URL 已存在于 stations（url 或 url_resolved）→ 跳过，记 skipped；
  * 台名归一化后已存在 → 跳过（避免同名重复卡片），记 skipped_name；
  * countrycode 推断顺序：清单给的 > 流派语种 > 推流商（laut.fm/streamabc = DE）> 域名 TLD > 空；
  * tags 写流派（小写、逗号分隔），供前端分类/搜索用。

用法
  python3 scripts/import_external_stations.py --input x.jsonl --batch step1 --source deroverda --dry-run
  python3 scripts/import_external_stations.py --input x.jsonl --batch junguler-1 --source junguler
"""
import argparse
import json
import os
import re
import sys
import uuid
from urllib.parse import urlsplit

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv  # noqa: E402

try:
    import paramiko
except ImportError:
    sys.exit('需要 paramiko：pip3 install paramiko')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, '.env'))
NS = uuid.UUID('6f9c1a52-3d0e-4b7a-9c1e-5a7d2f0b8c31')

# 流派名 → 国家（只收语种/地域明确的）
GENRE_CC = {
    'deutsch': 'DE', 'france': 'FR', 'usa': 'US', 'polish': 'PL', 'italian': 'IT',
    'portugal': 'PT', 'romanian': 'RO', 'russian': 'RU', 'spain': 'ES', 'turk': 'TR',
    'india': 'IN', 'greek': 'GR', 'jpop': 'JP', 'schlager': 'DE', 'discofox': 'DE',
}
# 推流商 → 国家（这些平台是单一国家的商用/CDN 服务）
HOST_CC = [
    ('laut.fm', 'DE'), ('streamabc', 'DE'), ('radiohost.de', 'DE'),
    ('securenetsystems', 'US'), ('streamtheworld', 'US'), ('live365', 'US'),
    ('revma', 'US'), ('ihrhls', 'US'), ('streamon.fm', 'US'), ('openstream', 'US'),
    ('radioking', 'FR'), ('ice.infomaniak.ch', 'CH'), ('shoutcast', ''),
]
TLD_CC = {
    'de': 'DE', 'fr': 'FR', 'pl': 'PL', 'br': 'BR', 'ru': 'RU', 'it': 'IT', 'es': 'ES',
    'nl': 'NL', 'ch': 'CH', 'at': 'AT', 'se': 'SE', 'no': 'NO', 'fi': 'FI', 'dk': 'DK',
    'cz': 'CZ', 'gr': 'GR', 'tr': 'TR', 'in': 'IN', 'jp': 'JP', 'us': 'US', 'ca': 'CA',
    'au': 'AU', 'mx': 'MX', 'ar': 'AR', 'cl': 'CL', 'za': 'ZA', 'ie': 'IE', 'pt': 'PT',
    'ro': 'RO', 'hu': 'HU', 'bg': 'BG', 'hr': 'HR', 'rs': 'RS', 'si': 'SI', 'sk': 'SK',
    'ua': 'UA', 'lt': 'LT', 'lv': 'LV', 'ee': 'EE', 'be': 'BE', 'nz': 'NZ',
}
CC_NAME = {
    'DE': 'Germany', 'FR': 'France', 'US': 'The United States Of America', 'PL': 'Poland',
    'IT': 'Italy', 'PT': 'Portugal', 'RO': 'Romania', 'RU': 'Russia', 'ES': 'Spain',
    'TR': 'Turkey', 'IN': 'India', 'GR': 'Greece', 'JP': 'Japan', 'BR': 'Brazil',
    'NL': 'Netherlands', 'CH': 'Switzerland', 'AT': 'Austria', 'SE': 'Sweden',
    'NO': 'Norway', 'FI': 'Finland', 'DK': 'Denmark', 'CZ': 'Czechia', 'CA': 'Canada',
    'AU': 'Australia', 'MX': 'Mexico', 'AR': 'Argentina', 'CL': 'Chile',
    'ZA': 'South Africa', 'IE': 'Ireland', 'HU': 'Hungary', 'BG': 'Bulgaria',
    'HR': 'Croatia', 'RS': 'Serbia', 'SI': 'Slovenia', 'SK': 'Slovakia',
    'UA': 'Ukraine', 'LT': 'Lithuania', 'LV': 'Latvia', 'EE': 'Estonia',
    'BE': 'Belgium', 'NZ': 'New Zealand',
}

DDL = """
CREATE TABLE IF NOT EXISTS station_import_log (
    id           serial PRIMARY KEY,
    station_uuid uuid NOT NULL,
    batch        text NOT NULL,
    source       text,
    name         text,
    url          text,
    genre        text,
    verified_ok  boolean,
    verified_at  timestamptz,
    rollback_at  timestamptz,
    imported_at  timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sil_batch_uuid ON station_import_log (batch, station_uuid);
CREATE INDEX IF NOT EXISTS idx_sil_batch  ON station_import_log (batch);
CREATE INDEX IF NOT EXISTS idx_sil_uuid   ON station_import_log (station_uuid);
"""


def lit(v):
    if v is None:
        return 'NULL'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def norm_url(u):
    u = (u or '').strip().lower()
    u = re.sub(r'^https?://', '', u)
    u = re.sub(r'^www\.', '', u)
    return u.rstrip('/')


def norm_name(n):
    n = (n or '').lower()
    n = re.sub(r'[\u3000\s]+', '', n)
    return re.sub(r'[\(\)\[\]\-–—_:：|,\./·]', '', n)


def guess_cc(name, url, genre, given):
    if given:
        return given.upper()[:2]
    g = (genre or '').lower()
    if g in GENRE_CC:
        return GENRE_CC[g]
    host = (urlsplit(url).hostname or '').lower()
    for key, cc in HOST_CC:
        if key and key in host and cc:
            return cc
    tld = host.rsplit('.', 1)[-1] if '.' in host else ''
    if host.endswith('.co.uk'):
        return 'GB'
    return TLD_CC.get(tld, '')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True, help='JSONL: {name,url,genre,kind,countrycode}')
    ap.add_argument('--batch', required=True)
    ap.add_argument('--source', required=True)
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    rows = []
    with open(args.input, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            if not (r.get('url') or '').startswith('http'):
                continue
            rows.append(r)
    if args.limit:
        rows = rows[:args.limit]
    print(f'[读取] {args.input} → {len(rows)} 行')

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    host = os.getenv('BR_SSH_SERVER')
    if not host:
        sys.exit('.env 缺 BR_SSH_SERVER')
    ssh.connect(host, username=os.getenv('BR_SSH_USER'), key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'),
                timeout=25, allow_agent=False, look_for_keys=False)

    def psql(sql, t=300):
        cmd = (f"PGPASSWORD='{os.getenv('BR_DB_PASSWORD')}' psql -h {os.getenv('BR_DB_HOST')} "
               f"-p {os.getenv('BR_DB_PORT')} -U {os.getenv('BR_DB_USER')} -d {os.getenv('BR_DB_NAME')} "
               f"-v ON_ERROR_STOP=1 -At -F '\t' -f -")
        i, o, e = ssh.exec_command(cmd, timeout=t)
        i.write(sql)
        i.channel.shutdown_write()
        out, err = o.read().decode(), e.read().decode()
        # psql 的 NOTICE/WARNING 走 stderr（例如 "relation already exists, skipping"），
        # 不是错误；只有真正的 ERROR/FATAL 才中断。
        bad = [ln for ln in err.splitlines()
               if ('ERROR' in ln or 'FATAL' in ln) and 'NOTICE' not in ln]
        if bad:
            raise RuntimeError('\n'.join(bad)[:600])
        return out.strip()

    if not args.dry_run:
        for stmt in [s.strip() for s in DDL.split(';') if s.strip()]:
            psql(stmt)

    existing_urls, existing_names = set(), set()
    for line in psql("SELECT coalesce(url,''), coalesce(url_resolved,''), name FROM stations WHERE is_active;" + ';').splitlines():
        p = line.split('\t')
        if len(p) >= 2:
            for u in (p[0], p[1]):
                if u:
                    existing_urls.add(norm_url(u))
        if len(p) >= 3 and p[2]:
            existing_names.add(norm_name(p[2]))
    print(f'[基线] 库内在播 {len(existing_names)} 个台名 / {len(existing_urls)} 个 URL')

    picked, skip_url, skip_name, seen = [], 0, 0, set()
    for r in rows:
        k = norm_url(r['url'])
        if not k or k in seen:
            continue
        seen.add(k)
        if k in existing_urls:
            skip_url += 1
            continue
        nm = norm_name(r.get('name'))
        if nm and nm in existing_names:
            skip_name += 1
            continue
        picked.append(r)
        if nm:
            existing_names.add(nm)
        existing_urls.add(k)

    print(f'[筛选] 待入库 {len(picked)}｜URL 已存在 {skip_url}｜同名已存在 {skip_name}')
    cc_stat = {}
    for r in picked:
        cc = guess_cc(r.get('name'), r['url'], r.get('genre'), r.get('countrycode'))
        r['cc'] = cc
        cc_stat[cc or '(未知)'] = cc_stat.get(cc or '(未知)', 0) + 1
    print('[国家推断]', dict(sorted(cc_stat.items(), key=lambda x: -x[1])[:12]))

    if args.dry_run:
        for r in picked[:5]:
            print('   ', r['cc'] or '--', r.get('genre', ''), r.get('name', '')[:30], r['url'][:60])
        return

    stmts, uuids = [], []
    for r in picked:
        sid = str(uuid.uuid5(NS, norm_url(r['url'])))
        uuids.append(sid)
        cc = r['cc']
        genre = (r.get('genre') or '').strip().lower()
        hls = 1 if (r.get('kind') or '').startswith('hls') else 0
        codec = 'AAC' if hls else ('MP3' if r['url'].lower().split('?')[0].endswith('.mp3') else '')
        stmts.append(
            "INSERT INTO stations (station_uuid, name, url, url_resolved, homepage, favicon, country, countrycode, "
            "state, language, languagecodes, tags, codec, bitrate, hls, votes, clickcount, clicktrend, "
            "lastcheckok, lastchecktime, lastlocalchecktime, is_active, created_at, updated_at) VALUES ("
            f"{lit(sid)}, {lit(r.get('name') or '')}, {lit(r['url'])}, {lit(r['url'])}, '', '', "
            f"{lit(CC_NAME.get(cc, ''))}, {lit(cc)}, '', '', '', {lit(genre)}, {lit(codec)}, 0, {hls}, 0, 0, 0, "
            "false, NULL, NULL, true, now(), now()) ON CONFLICT (station_uuid) DO NOTHING;"
            f"INSERT INTO station_import_log (station_uuid, batch, source, name, url, genre) VALUES "
            f"({lit(sid)}, {lit(args.batch)}, {lit(args.source)}, {lit(r.get('name') or '')}, "
            f"{lit(r['url'])}, {lit(genre)}) ON CONFLICT (batch, station_uuid) DO NOTHING;")

    for i in range(0, len(stmts), 80):
        psql('BEGIN;' + ''.join(stmts[i:i + 80]) + 'COMMIT;')
        print(f'   …{min(i + 80, len(stmts))}/{len(stmts)}')

    print('[DONE] 本批入库:', psql(f"SELECT count(*) FROM station_import_log WHERE batch = {lit(args.batch)};"))
    print('[DONE] stations 总量:', psql("SELECT count(*) || ' (active ' || count(*) FILTER (WHERE is_active) || ')' FROM stations;"))
    out = os.path.join('/tmp', f'batch_{args.batch}_uuids.json')
    json.dump(uuids, open(out, 'w'))
    print('[UUID 清单]', out)


if __name__ == '__main__':
    main()
