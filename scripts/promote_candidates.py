#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 station_candidates 里的「新台候选」转正写入线上 stations 表。

口径（与 docs/station-candidates.md 一致）
  * 只转正 match_type='new_candidate'：库里确实没有这台。
    name_exact / name_norm 是「同名不同源」，stations 没有多源字段，直接插入会
    出现同名重复台，故留在候选池当兜底源，不转正。
  * url_exist 是库里已有同一 URL，直接跳过。
  * station_uuid 用 uuid5(NAMESPACE_URL, url_key) 确定性生成 → 重复跑幂等。
  * 写入时 lastcheckok=false / delay_ms=0：交给既有的体检流水线（api_server.py
    的 /stations/check 回调按 station_uuid 回写 lastcheckok+delay_ms）去判定，
    在体检通过前，前端「可用」筛选（lastcheckok=true AND delay_ms>0）不会放出来。

用法
  python3 scripts/promote_candidates.py --dry-run
  python3 scripts/promote_candidates.py            # 全量转正 new_candidate
  python3 scripts/promote_candidates.py --tier public --limit 20
"""
import argparse
import os
import re
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv  # noqa: E402

try:
    import paramiko
except ImportError:
    sys.exit('需要 paramiko：pip3 install paramiko')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, '.env'))
NS = uuid.UUID('6f9c1a52-3d0e-4b7a-9c1e-5a7d2f0b8c31')  # 本项目候选池命名空间


def lit(v):
    if v is None:
        return 'NULL'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def guess_codec(name, url, kind):
    u = url.lower()
    if kind.startswith('hls'):
        return 'AAC' if 'ximalaya' in u or '/64.' in u else 'AAC'
    if u.endswith('.mp3') or 'mp3' in u:
        return 'MP3'
    return None


def guess_bitrate(url):
    m = re.search(r'/(\d{2,3})k?\.(?:mp3|m3u8)', url.lower())
    return int(m.group(1)) if m else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tier', default='', help='只转正某一档：public / experimental')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    host = os.getenv('BR_SSH_SERVER')
    if not host:
        sys.exit('.env 里缺少 BR_SSH_SERVER')
    ssh.connect(host, username=os.getenv('BR_SSH_USER'), key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'),
                timeout=25, allow_agent=False, look_for_keys=False)

    def psql(sql, t=180):
        cmd = (f"PGPASSWORD='{os.getenv('BR_DB_PASSWORD')}' psql -h {os.getenv('BR_DB_HOST')} "
               f"-p {os.getenv('BR_DB_PORT')} -U {os.getenv('BR_DB_USER')} -d {os.getenv('BR_DB_NAME')} "
               f"-v ON_ERROR_STOP=1 -At -F '\t' -f -")
        i, o, e = ssh.exec_command(cmd, timeout=t)
        i.write(sql)
        i.channel.shutdown_write()
        out, err = o.read().decode(), e.read().decode()
        if err.strip():
            raise RuntimeError(err.strip()[:600])
        return out.strip()

    where = ["alive", "match_type = 'new_candidate'", "promote_uuid IS NULL"]
    if args.tier:
        where.append(f"tier = {lit(args.tier)}")
    lim = f" LIMIT {args.limit}" if args.limit else ''
    rows = []
    for line in psql("SELECT id, url_key, url, name, src, tier, kind, countrycode, favicon, token_ipbind "
                     f"FROM station_candidates WHERE {' AND '.join(where)} ORDER BY src, name{lim};").splitlines():
        p = line.split('\t')
        if len(p) < 10:
            continue
        rows.append({'id': p[0], 'url_key': p[1], 'url': p[2], 'name': p[3], 'src': p[4],
                     'tier': p[5], 'kind': p[6], 'countrycode': p[7] or 'CN',
                     'favicon': None if p[8] in ('', 'NULL') else p[8],
                     'token_ipbind': p[9] == 't'})

    if not rows:
        print('[INFO] 没有待转正的 new_candidate')
        return

    # 已存在同 URL 的跳过（双保险，防止并发入库或历史重复）
    existing = set()
    for line in psql("SELECT url, url_resolved FROM stations WHERE is_active;").splitlines():
        for x in line.split('\t'):
            if x:
                existing.add(x.strip())
    keep = [r for r in rows if r['url'].strip() not in existing]
    skipped_dup = len(rows) - len(keep)

    from collections import Counter
    print(f'[读取] 待转正 {len(rows)} 条，URL 已存在于 stations 跳过 {skipped_dup} 条 → 实际 {len(keep)} 条')
    print(f'[分档] {dict(Counter(r["tier"] for r in keep))}')
    print(f'[来源] {dict(Counter(r["src"] for r in keep))}')

    if args.dry_run:
        for r in keep[:5]:
            print('   ', r['tier'], r['name'], r['url'][:66],
                  'uuid=' + str(uuid.uuid5(NS, r['url_key']))[:8], 'logo=' + ('Y' if r['favicon'] else 'N'))
        return

    stmts = []
    for r in keep:
        sid = str(uuid.uuid5(NS, r['url_key']))
        hls = 1 if r['kind'].startswith('hls') else 0
        stype = 'hls' if hls else 'mp3'
        codec = guess_codec(r['name'], r['url'], r['kind'])
        bitrate = guess_bitrate(r['url'])
        stmts.append(
            "INSERT INTO stations (station_uuid, name, url, url_resolved, favicon, countrycode, "
            "hls, stream_type, codec, bitrate, is_active, lastcheckok, delay_ms, votes, clickcount, "
            "quality_score, tags_enriched, created_at, updated_at) VALUES ("
            f"{lit(sid)}, {lit(r['name'])}, {lit(r['url'])}, {lit(r['url'])}, {lit(r['favicon'])}, "
            f"{lit(r['countrycode'])}, {hls}, {lit(stype)}, {lit(codec)}, {lit(bitrate)}, "
            "true, false, 0, 0, 0, 0, '', now(), now()) "
            "ON CONFLICT (station_uuid) DO NOTHING;"
            f"UPDATE station_candidates SET promote_uuid = {lit(sid)}, updated_at = now() WHERE id = {r['id']};")

    for i in range(0, len(stmts), 60):
        psql('BEGIN;' + ''.join(stmts[i:i + 60]) + 'COMMIT;')
        print(f'   …{min(i + 60, len(stmts))}/{len(stmts)}')

    print('[DONE] stations 现有:',
          psql("SELECT count(*) || ' 台（active ' || count(*) FILTER (WHERE is_active) || '）' FROM stations;"))
    print('[CHECK] 本次入库带 fabicon 数:',
          psql("SELECT count(*) FROM stations WHERE created_at >= now() - interval '10 minutes' AND favicon <> '';"))


if __name__ == '__main__':
    main()
