#!/usr/bin/env python3
"""把 radio-browser 找到的官方替代源提升为主源（商业源降为备用）。

只处理 commercial_rb_found.tsv 里、且实测 HTTP 200 的行。
默认干跑（只读 + 打印计划），--apply 才写库。

写库动作（事务内）：
  1) 旧商业 URL 存入 station_alt_urls(source='legacy-commercial-rb')
  2) stations.url / url_resolved 换成官方替代源，lastcheckok=true，delay_ms=实测
  3) 写审计表 station_source_promote_log（含旧值，可回滚）
"""
import argparse
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv('.env')

import paramiko

TSV = '/Users/apple/.hermes/cache/scratch/commercial_rb_found.tsv'
BATCH = 'rb-official-2026-11-07'
COMMERCIAL = ('qtfm.cn', 'qingting.fm', 'ximalaya', 'xmcdn', 'lizhi', 'ajmide')


def ssh_conn():
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'),
              key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=25,
              allow_agent=False, look_for_keys=False)
    return c


def run_sql(ssh, sql, t=120):
    cmd = ("PGPASSWORD='%s' psql -h %s -p %s -U %s -d %s -At -F '|' -f -"
           % (os.getenv('BR_DB_PASSWORD'), os.getenv('BR_DB_HOST'),
              os.getenv('BR_DB_PORT'), os.getenv('BR_DB_USER'),
              os.getenv('BR_DB_NAME')))
    i, o, e = ssh.exec_command(cmd, timeout=t)
    i.write((sql + '\n').encode())
    i.channel.shutdown_write()
    out = o.read().decode(errors='replace').strip()
    err = e.read().decode(errors='replace').strip()
    if err and 'NOTICE' not in err:
        return None, err
    return out, None


def probe(url, timeout=8):
    try:
        t0 = time.time()
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 BreezeRadio'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            code = r.getcode()
        return code, int((time.time() - t0) * 1000)
    except Exception as ex:
        return 0, -1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--tsv', default=TSV)
    args = ap.parse_args()

    rows = []
    with open(args.tsv, encoding='utf-8') as f:
        f.readline()
        for ln in f:
            p = ln.rstrip('\n').split('\t')
            if len(p) < 11:
                continue
            rows.append(p)

    print('候选 %d 条，逐条复测新源…' % len(rows))
    plan = []
    for p in rows:
        su, name, cur_host, cur_url = p[0], p[1], p[2], p[3]
        rb_url, rb_host = p[5], p[6]
        if not any(h in cur_url for h in COMMERCIAL):
            continue  # 主源已经不是商业源，不动
        if any(h in rb_url for h in COMMERCIAL):
            print('  SKIP  目标源也是商业平台（%s），不换：%s' % (rb_host, name[:26]))
            continue
        code, ms = probe(rb_url)
        status = 'OK' if code == 200 else ('SLOW' if code and ms > 6000 else 'FAIL(%s)' % code)
        plan.append({'uuid': su, 'name': name, 'cur_host': cur_host, 'cur_url': cur_url,
                     'new_host': rb_host, 'new_url': rb_url, 'code': code, 'ms': ms,
                     'status': status})
        print('  %-3s %5sms %-26s %s → %s' % (status, ms, name[:26], cur_host, rb_host))

    good = [r for r in plan if r['code'] == 200]
    print('\n合计 %d 条，可换 %d 条，不可用 %d 条' % (len(plan), len(good), len(plan) - len(good)))

    if not args.apply:
        print('\n[干跑] 未写库。确认后加 --apply。')
        return
    if not good:
        print('没有可用替代源，退出。')
        return

    ssh = ssh_conn()
    try:
        stmts = ['BEGIN;',
                 """CREATE TABLE IF NOT EXISTS station_source_promote_log (
                        id BIGSERIAL PRIMARY KEY,
                        station_uuid UUID NOT NULL,
                        old_url TEXT, new_url TEXT,
                        old_host TEXT, new_host TEXT,
                        batch TEXT, applied_at TIMESTAMPTZ DEFAULT NOW());"""]
        for r in good:
            u = r['uuid']
            stmts.append(
                "INSERT INTO station_alt_urls(station_uuid,url,source,genre) "
                "SELECT '%s'::uuid,'%s','legacy-commercial-rb','backup' "
                "WHERE NOT EXISTS (SELECT 1 FROM station_alt_urls "
                "WHERE station_uuid='%s'::uuid AND url='%s');" % (u, r['cur_url'], u, r['cur_url']))
            stmts.append(
                "INSERT INTO station_source_promote_log(station_uuid,old_url,new_url,old_host,new_host,batch) "
                "VALUES ('%s'::uuid,'%s','%s','%s','%s','%s');" % (u, r['cur_url'], r['new_url'], r['cur_host'], r['new_host'], BATCH))
            stmts.append(
                "UPDATE stations SET url='%s', url_resolved='%s', "
                "lastcheckok=true, delay_ms=%d, lastchecktime=NOW(), updated_at=NOW() "
                "WHERE station_uuid='%s'::uuid;" % (r['new_url'], r['new_url'], max(r['ms'], 1), u))
        stmts.append('COMMIT;')
        out, err = run_sql(ssh, '\n'.join(stmts), 180)
        if err:
            print('写库失败：', err[:800])
            sys.exit(1)
        print('\n写库完成：%d 台' % len(good))
        chk, _ = run_sql(ssh, "SELECT count(*) FROM station_source_promote_log WHERE batch='%s';" % BATCH)
        print('审计表计数：', chk)
    finally:
        ssh.close()


if __name__ == '__main__':
    main()
