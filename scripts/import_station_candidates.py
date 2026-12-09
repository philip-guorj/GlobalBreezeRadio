#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 jiexiang-radio（github.com/haonanren118/jiexiang-radio）清单的探测结果导入
「候选池」表 station_candidates —— 只进暂存表，不写 stations，不影响线上任何查询。

设计要点
  1. 只导 alive=Y 的行（探测口径：真 #EXTINF 才算活，master 会再下一层解析）。
  2. 分档写入 tier：
       public       地方广电/CNR 公开推流（cnr_local）
       experimental 喜马拉雅 / 蜻蜓等商业平台直链（ximalaya / qingting）
     fallback 与否由 match_type 表达，不另建档。
  3. token_ipbind=Y 表示子播放列表带 wsSession/wsBindIP 之类 token 且 IP 绑定——
     这类必须「播放列表与分片同一出口 IP」，走多 IP 出口会概率性失败。
  4. url_key = 规范化 URL（去空白、小写 scheme+host），用于幂等 upsert；重复跑不会翻倍。
  5. 可选 --logo-index 传入 jiexiang 的 logo-index.json，按台名精确匹配补 favicon
     （该文件不入库/不随仓库分发，只在这里做一次性查询）。

用法
  python3 scripts/import_station_candidates.py --dry-run
  python3 scripts/import_station_candidates.py --csv docs/jiexiang-candidates-2026-11-06.csv \
      --logo-index /tmp/jiexiang-radio/presets/logo-index.json
"""
import argparse
import csv
import json
import os
import sys
from urllib.parse import urlsplit, urlunsplit

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv  # noqa: E402

try:
    import paramiko
except ImportError:
    sys.exit('需要 paramiko：pip3 install paramiko')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, '.env'))

DDL = """
CREATE TABLE IF NOT EXISTS station_candidates (
    id             serial PRIMARY KEY,
    url_key        text NOT NULL UNIQUE,
    url            text NOT NULL,
    name           text,
    src            text,                 -- ximalaya / cnr_local / qingting
    tier           text NOT NULL,        -- public / experimental
    kind           text,                 -- hls_media / hls_master / raw_audio
    countrycode    text DEFAULT 'CN',
    hls            boolean DEFAULT false,
    ttfb           numeric,
    ttfb2          numeric,
    token_ipbind   boolean DEFAULT false,
    match_type     text,                 -- new_candidate / name_exact / name_norm / url_exist
    favicon        text,                 -- 可空；来自 --logo-index 按台名精确匹配
    probe_at       timestamptz DEFAULT now(),
    last_probe_at  timestamptz,
    alive          boolean DEFAULT true,
    promote_uuid   uuid,                 -- 转正后写 stations.station_uuid
    note           text,
    created_at     timestamptz DEFAULT now(),
    updated_at     timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_station_candidates_tier  ON station_candidates (tier);
CREATE INDEX IF NOT EXISTS idx_station_candidates_match ON station_candidates (match_type);
CREATE INDEX IF NOT EXISTS idx_station_candidates_src   ON station_candidates (src);
"""

UPSERT = """
INSERT INTO station_candidates
    (url_key, url, name, src, tier, kind, countrycode, hls, ttfb, ttfb2,
     token_ipbind, match_type, favicon, probe_at, alive)
VALUES
    (%(url_key)s, %(url)s, %(name)s, %(src)s, %(tier)s, %(kind)s, %(countrycode)s, %(hls)s,
     %(ttfb)s, %(ttfb2)s, %(token_ipbind)s, %(match_type)s, %(favicon)s, now(), true)
ON CONFLICT (url_key) DO UPDATE SET
    name         = EXCLUDED.name,
    tier         = EXCLUDED.tier,
    kind         = EXCLUDED.kind,
    hls          = EXCLUDED.hls,
    ttfb         = EXCLUDED.ttfb,
    ttfb2        = EXCLUDED.ttfb2,
    token_ipbind = EXCLUDED.token_ipbind,
    match_type   = EXCLUDED.match_type,
    favicon      = COALESCE(EXCLUDED.favicon, station_candidates.favicon),
    last_probe_at= now(),
    alive        = true,
    updated_at   = now();
"""


def url_key(u: str) -> str:
    u = (u or '').strip()
    try:
        p = urlsplit(u)
        return urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path, p.query, ''))
    except Exception:
        return u


def guess_country(name: str, url: str, src: str) -> str:
    n = name or ''
    host = (urlsplit(url).hostname or '').lower()
    if any(k in n for k in ('台湾', '台北', '台中', '高雄', '飞碟', '中广')) or host.endswith('.tw'):
        return 'TW'
    if any(k in n for k in ('香港', '新城', '雷霆')) or host.endswith('.hk'):
        return 'HK'
    if '澳门' in n or host.endswith('.mo'):
        return 'MO'
    return 'CN'


def tier_of(src: str) -> str:
    return 'experimental' if src in ('ximalaya', 'qingting') else 'public'


def sql_literal(v):
    if v is None:
        return 'NULL'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def row_insert_sql(r: dict) -> str:
    cols = ['url_key', 'url', 'name', 'src', 'tier', 'kind', 'countrycode', 'hls',
            'ttfb', 'ttfb2', 'token_ipbind', 'match_type', 'favicon']
    vals = ', '.join(sql_literal(r.get(c)) for c in cols)
    upd = """name=EXCLUDED.name, tier=EXCLUDED.tier, kind=EXCLUDED.kind, hls=EXCLUDED.hls,
             ttfb=EXCLUDED.ttfb, ttfb2=EXCLUDED.ttfb2, token_ipbind=EXCLUDED.token_ipbind,
             match_type=EXCLUDED.match_type,
             favicon=COALESCE(EXCLUDED.favicon, station_candidates.favicon),
             last_probe_at=now(), alive=true, updated_at=now()"""
    return (f"INSERT INTO station_candidates ({', '.join(cols)}) VALUES ({vals}) "
            f"ON CONFLICT (url_key) DO UPDATE SET {upd};")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--csv', default=os.path.join(ROOT, 'docs', 'jiexiang-candidates-2026-11-06.csv'))
    ap.add_argument('--logo-index', default='', help='logo-index.json 路径（可选，按台名补 favicon）')
    ap.add_argument('--only-alive', dest='only_alive', action='store_true', default=True)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    if not os.path.exists(args.csv):
        sys.exit(f'找不到 CSV: {args.csv}')

    logos = {}
    if args.logo_index and os.path.exists(args.logo_index):
        idx = json.load(open(args.logo_index, encoding='utf-8'))
        for key in ('exact',):
            for name, v in (idx.get(key) or {}).items():
                # v = [优先级, 图片URL, 来源]
                if isinstance(v, list) and len(v) >= 2 and str(v[1]).startswith('http'):
                    logos[name.strip()] = v[1]
        print(f'[logo-index] 载入 {len(logos)} 条台名 → 台标')

    rows, skipped = [], 0
    with open(args.csv, encoding='utf-8-sig', newline='') as f:
        for r in csv.DictReader(f):
            if args.only_alive and (r.get('alive') or '').upper() != 'Y':
                skipped += 1
                continue
            url = (r.get('url') or '').strip()
            if not url:
                skipped += 1
                continue
            name = (r.get('name') or '').strip()
            src = (r.get('src') or '').strip()
            rows.append({
                'url_key': url_key(url),
                'url': url,
                'name': name,
                'src': src,
                'tier': tier_of(src),
                'kind': (r.get('kind') or '').strip(),
                'countrycode': guess_country(name, url, src),
                'hls': 'hls_' in (r.get('kind') or ''),
                'ttfb': float(r['ttfb']) if (r.get('ttfb') or '').strip() not in ('', 'None') else None,
                'ttfb2': float(r['ttfb2']) if (r.get('ttfb2') or '').strip() not in ('', 'None') else None,
                'token_ipbind': (r.get('token_ipbind') or '').upper() == 'Y',
                'match_type': (r.get('match') or '').strip(),
                'favicon': logos.get(name) or None,
            })

    # 去重（同一 url_key 只留第一条）
    seen, uniq = set(), []
    for r in rows:
        if r['url_key'] in seen:
            continue
        seen.add(r['url_key'])
        uniq.append(r)

    by_tier = {}
    by_match = {}
    for r in uniq:
        by_tier[r['tier']] = by_tier.get(r['tier'], 0) + 1
        key = f"{r['tier']}/{r['match_type']}"
        by_match[key] = by_match.get(key, 0) + 1
    has_logo = sum(1 for r in uniq if r['favicon'])
    print(f'[读取] {len(uniq)} 条待导入（跳过 {skipped} 条非存活/空 URL）')
    print(f'[分档] {by_tier}')
    print(f'[匹配] {dict(sorted(by_match.items()))}')
    print(f'[台标] {has_logo}/{len(uniq)} 条由 logo-index 补到图标')

    if args.dry_run:
        print('[DRY-RUN] 未写库。示例 3 条：')
        for r in uniq[:3]:
            print('   ', r['tier'], r['match_type'], r['name'], r['url'][:70], 'logo=' + ('Y' if r['favicon'] else 'N'))
        return

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh_host = os.getenv('BR_SSH_SERVER')
    if not ssh_host:
        sys.exit('.env 里缺少 BR_SSH_SERVER')
    ssh.connect(ssh_host, username=os.getenv('BR_SSH_USER'),
                key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=25,
                allow_agent=False, look_for_keys=False)

    def psql(sql, t=180):
        # SQL 走 stdin（-f -）而不是 -c：多行 DDL/批量 INSERT 里有换行与引号，
        # 塞进 shell 参数会被转义破坏（历史踩坑）。
        cmd = (f"PGPASSWORD='{os.getenv('BR_DB_PASSWORD')}' psql -h {os.getenv('BR_DB_HOST')} "
               f"-p {os.getenv('BR_DB_PORT')} -U {os.getenv('BR_DB_USER')} -d {os.getenv('BR_DB_NAME')} "
               f"-v ON_ERROR_STOP=1 -At -f -")
        i, o, e = ssh.exec_command(cmd, timeout=t)
        i.write(sql)
        i.channel.shutdown_write()
        out, err = o.read().decode(), e.read().decode()
        if err.strip():
            raise RuntimeError(err.strip()[:500])
        return out.strip()

    print('[DB] 建表（幂等）…')
    for stmt in [s.strip() for s in DDL.split(';') if s.strip()]:
        psql(stmt)

    print('[DB] 批量 upsert …')
    batch, done = [], 0
    for r in uniq:
        batch.append(row_insert_sql(r))
        if len(batch) >= 100:
            psql('BEGIN;' + ''.join(batch) + 'COMMIT;')
            done += len(batch); batch = []
            print(f'   …{done}/{len(uniq)}')
    if batch:
        psql('BEGIN;' + ''.join(batch) + 'COMMIT;')
        done += len(batch)

    total = psql('SELECT count(*) FROM station_candidates WHERE alive;')
    print(f'[DONE] 候选池 alive 总数: {total}（本次提交 {len(uniq)}）')
    print(psql("""SELECT tier, match_type, count(*) FROM station_candidates GROUP BY 1,2 ORDER BY 1,2;"""))


if __name__ == '__main__':
    main()
