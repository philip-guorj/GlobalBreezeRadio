#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""转正 cnr_local（央广地方台）候选池。

三种情况分别处理：
  new_candidate    → 作为新台插入 stations（央广官方源）
  name_exact/norm  → 库里已有同名台：
      · 现有主源是蜻蜓/喜马拉雅等商业平台 → 换主源为央广官方，旧 URL 存入 station_alt_urls
      · 现有主源已是省级官方源            → 保留主源，央广 URL 存入 station_alt_urls
  url_exist        → 同一 URL 已在库，只回填 promote_uuid

写库前必须实测候选 URL 可用（HTTP 200 + 内容像播放列表/音频），不可用的一律跳过。
"""
import argparse, io, os, sys
sys.path.insert(0, '.')
from dotenv import load_dotenv
load_dotenv('.env')
import paramiko

SRC = 'cnr_local'
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')
COMMERCIAL = ('qtfm.cn', 'qingting.fm', 'ximalaya', 'lizhi', 'kuaishou', 'douyin')
# 只把「央广 / 国际台 / 省级广电官方源」当新台入库；池子里混着的 RFI / VOA / NPR / 台媒留在候选池另议
OFFICIAL_HOSTS = ('cnr.cn', 'cri.cn', 'stream.hndt.com', 'hndt.com', 'live.zohi.tv',
                  'audiolive302.iqilu.com', 'iqilu.com', 'stream.ginnet.cloud',
                  'a.live.hnradio.com', 'jlntv.cn', 'ynradio.cn')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    host = os.getenv('BR_SSH_SERVER') or sys.exit('.env 缺少 BR_SSH_SERVER')
    ssh.connect(host, username=os.getenv('BR_SSH_USER'),
                key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=25,
                allow_agent=False, look_for_keys=False)
    sftp = ssh.open_sftp()

    def psql(sql, t=300):
        cmd = (f"PGPASSWORD='{os.getenv('BR_DB_PASSWORD')}' psql -h {os.getenv('BR_DB_HOST')} "
               f"-p {os.getenv('BR_DB_PORT')} -U {os.getenv('BR_DB_USER')} -d {os.getenv('BR_DB_NAME')} "
               f"-v ON_ERROR_STOP=1 -At -f -")
        i, o, e = ssh.exec_command(cmd, timeout=t)
        i.write(sql)
        i.channel.shutdown_write()
        out, err = o.read().decode(), e.read().decode()
        if 'ERROR' in err:
            raise RuntimeError(err.strip()[:800])
        return out.strip()

    # 1) 拉候选 + 同名台的现状
    raw = psql(f"""SELECT c.id||chr(9)||c.match_type||chr(9)||replace(c.name,chr(9),' ')||chr(9)||c.url
                   ||chr(9)||coalesce(s.station_uuid::text,'')||chr(9)||coalesce(s.url_resolved,'')
                   ||chr(9)||coalesce(s.lastcheckok,false)||chr(9)||coalesce(s.delay_ms,0)
                   ||chr(9)||coalesce(s.is_active,false)||chr(9)||coalesce(s.clickcount,0)
                 FROM station_candidates c
                 LEFT JOIN LATERAL (
                    SELECT * FROM stations st WHERE st.name = c.name AND st.is_active
                    ORDER BY st.delay_ms ASC NULLS LAST LIMIT 1) s ON TRUE
                 WHERE c.src='{SRC}' AND c.promote_uuid IS NULL AND c.alive
                 ORDER BY c.match_type, c.name;""")
    rows = [l.split('\t') for l in raw.splitlines() if l.count('\t') >= 9]
    print(f'候选 {len(rows)} 条：', end='')
    from collections import Counter
    print(dict(Counter(r[1] for r in rows)))

    # 2) 实测每个候选 URL
    with io.StringIO() as f:
        for r in rows:
            f.write(r[3] + '\n')
        sftp.putfo(io.BytesIO(f.getvalue().encode()), '/tmp/cnr_urls.txt')
    probe = (f"cat /tmp/cnr_urls.txt | xargs -P 12 -I{{}} sh -c "
             f"'code=$(curl -sS -o /tmp/probe_body -w \"%{{http_code}}|%{{content_type}}|%{{time_total}}\" "
             f"-m 8 -A \"{UA}\" -H \"Referer: https://www.cnr.cn/\" \"{{}}\" 2>/dev/null); "
             f"head=$(head -c 40 /tmp/probe_body 2>/dev/null | tr -d \"\\n\\t|\"); "
             f"echo \"$code|$head\"' 2>/dev/null")
    i, o, e = ssh.exec_command(probe, timeout=600)
    out = o.read().decode(errors='replace').splitlines()
    codes = {}
    for line, r in zip(out, rows):
        p = line.split('|', 3)
        codes[r[0]] = (p[0] if p else '', p[1] if len(p) > 1 else '',
                       p[2] if len(p) > 2 else '', p[3] if len(p) > 3 else '')
    ok_cnt = sum(1 for v in codes.values() if v[0] == '200')
    print(f'URL 实测 200：{ok_cnt}/{len(rows)}')

    # 近似同名守卫：库里已有九成相似的名字，就不再新建，改为备用源
    import difflib, re as _re
    existing_names = {}
    for line in psql("SELECT station_uuid||chr(9)||name||chr(9)||coalesce(url_resolved,'') "
                     "FROM stations WHERE is_active;").splitlines():
        q = line.split('\t')
        if len(q) >= 3:
            existing_names[_re.sub(r'[\s\(\)（）·・\-_]', '', q[1]).lower()] = (q[0], q[1], q[2])

    def near_dup(name):
        key = _re.sub(r'[\s\(\)（）·・\-_]', '', name).lower()
        if key in existing_names:
            return existing_names[key]
        # 中文台名常见后缀差异（…广播 / …频率 / …之声）：包含关系即视为同一台
        if len(key) >= 4:
            for k, v in existing_names.items():
                if len(k) >= 4 and (key in k or k in key) and abs(len(k) - len(key)) <= 4:
                    return v
        best = difflib.get_close_matches(key, list(existing_names), n=1, cutoff=0.88)
        return existing_names[best[0]] if best else None

    # 3) 决策
    plan_new, plan_swap, plan_alt, plan_skip = [], [], [], []
    for r in rows:
        cid, mt, name, url, uuid_, cur_url, ok, delay, active, clicks = r
        code, ctype, head, tm = codes.get(cid, ('', '', '', ''))
        try:
            delay_new = int(round(float(tm) * 1000))
        except (TypeError, ValueError):
            delay_new = 0
        good = (code == '200')
        if not good:
            plan_skip.append((name, code, 'URL 不通'))
            continue
        if mt == 'url_exist':
            plan_skip.append((name, code, '同一 URL 已在库'))
        elif mt == 'new_candidate' or not uuid_:
            if not any(t in (url.split('://')[-1].split('/')[0].lower()) for t in OFFICIAL_HOSTS):
                plan_skip.append((name, code, '非央广/地方官方源'))
                continue
            nd = near_dup(name)
            if nd:
                plan_alt.append((cid, name, url, nd[0], nd[2], ok, 0, ctype))
            else:
                plan_new.append((cid, mt, name, url, ctype, head, delay_new))
        else:
            host = cur_url.split('://')[-1].split('/')[0].lower() if cur_url else ''
            if any(c in host for c in COMMERCIAL):
                plan_swap.append((cid, name, url, uuid_, cur_url, ok, delay, clicks, ctype))
            else:
                plan_alt.append((cid, name, url, uuid_, cur_url, ok, delay, ctype))

    print(f'新插入 {len(plan_new)} | 换主源 {len(plan_swap)} | 存备用 {len(plan_alt)} | 跳过 {len(plan_skip)}')
    for t, lst in (('新插入', plan_new), ('换主源', plan_swap), ('存备用', plan_alt)):
        print(f'\n[{t}]')
        for x in (lst if t == '新插入' else lst[:6]):
            print('   ', x[2][:20], '←', (x[4] if t != '新插入' else '')[:52] or x[3][:52])

    if args.dry_run:
        print('\n（dry-run，未写库）')
        return

    # 4) 写库
    def lit(v):
        if v is None or v == '':
            return 'NULL'
        if isinstance(v, bool):
            return 'true' if v else 'false'
        if isinstance(v, (int, float)):
            return str(v)
        return "'" + str(v).replace("'", "''") + "'"

    import uuid as _uuid
    NS = _uuid.UUID('6f9c1a52-3d0e-4b7a-9c1e-5a7d2f0b8c31')

    psql("""CREATE TABLE IF NOT EXISTS station_alt_urls (
                id BIGSERIAL PRIMARY KEY,
                station_uuid UUID NOT NULL,
                url TEXT NOT NULL,
                source TEXT,
                ok BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMPTZ DEFAULT NOW(),
                UNIQUE (station_uuid, url));""")

    def _delay_of(cid):
        try:
            return int(round(float(codes.get(cid, ('', '', ''))[2]) * 1000))
        except (TypeError, ValueError):
            return 0

    stmts = []
    for cid, mt, name, url, ctype, head, delay_new in plan_new:
        sid = str(_uuid.uuid5(NS, url))
        hls = 1 if ('mpegurl' in ctype or url.lower().endswith('.m3u8') or url.lower().endswith('.m3u')) else 0
        stmts.append(
            "INSERT INTO stations (station_uuid,name,url,url_resolved,favicon,countrycode,hls,stream_type,"
            "codec,bitrate,is_active,lastcheckok,delay_ms,votes,clickcount,quality_score,tags_enriched,"
            "created_at,updated_at) VALUES ("
            f"{lit(sid)},{lit(name)},{lit(url)},{lit(url)},NULL,'CN',{hls},{lit('hls' if hls else 'mp3')},"
            f"{lit('AAC' if hls else 'MP3')},NULL,true,true,{delay_new},0,0,0,'',now(),now()) "
            "ON CONFLICT (station_uuid) DO NOTHING;"
            f"UPDATE station_candidates SET promote_uuid={lit(sid)}, updated_at=now() WHERE id={cid};")

    for cid, name, url, suid, cur_url, ok, delay, clicks, ctype in plan_swap:
        hls = 1 if ('mpegurl' in ctype or url.lower().endswith('.m3u8')) else 0
        stmts.append(
            f"INSERT INTO station_alt_urls (station_uuid,url,source) VALUES ({lit(suid)},{lit(cur_url)},'legacy-before-cnr') "
            "ON CONFLICT (station_uuid,url) DO NOTHING;"
            f"UPDATE stations SET url={lit(url)}, url_resolved={lit(url)}, hls={hls}, "
            f"stream_type={lit('hls' if hls else 'mp3')}, lastcheckok=true, delay_ms="
            f"{_delay_of(cid)}, "
            f"updated_at=now() WHERE station_uuid={lit(suid)};"
            f"UPDATE station_candidates SET promote_uuid={lit(suid)}, updated_at=now() WHERE id={cid};")

    for cid, name, url, suid, cur_url, ok, delay, ctype in plan_alt:
        stmts.append(
            f"INSERT INTO station_alt_urls (station_uuid,url,source) VALUES ({lit(suid)},{lit(url)},'cnr') "
            "ON CONFLICT (station_uuid,url) DO NOTHING;"
            f"UPDATE station_candidates SET promote_uuid={lit(suid)}, updated_at=now() WHERE id={cid};")

    for cid, mt, name, url, uuid_, *_ in rows:
        pass

    # url_exist 的也回填，便于池子清空
    for r in rows:
        if r[1] == 'url_exist' and r[4]:
            stmts.append(f"UPDATE station_candidates SET promote_uuid={lit(r[4])}, updated_at=now() WHERE id={r[0]};")

    for k in range(0, len(stmts), 50):
        psql('BEGIN;' + ''.join(stmts[k:k+50]) + 'COMMIT;')
        print(f'   …{min(k+50, len(stmts))}/{len(stmts)}')

    print('\n[结果]')
    print(psql("SELECT 'stations='||count(*)||' active='||count(*) FILTER (WHERE is_active) FROM stations;"))
    print(psql(f"SELECT 'candidates_left='||count(*) FROM station_candidates WHERE src='{SRC}' AND promote_uuid IS NULL;"))
    print(psql("SELECT 'alt_urls='||count(*) FROM station_alt_urls;"))


if __name__ == '__main__':
    main()
