#!/usr/bin/env python3
"""把 station_candidates 里「同名不同源」的候选灌进 station_alt_urls 作备用播放源。

口径：
  - 只取 promote_uuid IS NULL（未转正）的 name_exact / name_norm 候选
  - 必须 alive = true
  - 台名(lower(trim))在活跃电台里**唯一**命中一台（一名字多台不猜，跳过）
  - 候选 url != 该台主源 url_resolved
  - 该 (station_uuid, url) 尚不在 station_alt_urls
写入：source='same-name-candidate', genre='backup'
默认干跑（只读 + 打印），--apply 才写库（事务内）。
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv('.env')

import paramiko

BATCH = 'same-name-2026-11-07'


def conn():
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'),
              password=os.getenv('BR_SSH_PASSWORD'), timeout=30,
              allow_agent=False, look_for_keys=False)
    return c


def run(ssh, sql, t=180):
    cmd = ("PGPASSWORD='%s' psql -h %s -p %s -U %s -d %s -At -F '|||' -f -"
           % (os.getenv('BR_DB_PASSWORD'), os.getenv('BR_DB_HOST'),
              os.getenv('BR_DB_PORT'), os.getenv('BR_DB_USER'), os.getenv('BR_DB_NAME')))
    i, o, e = ssh.exec_command(cmd, timeout=t)
    i.write((sql + '\n').encode())
    i.channel.shutdown_write()
    out = o.read().decode(errors='replace').strip()
    err = e.read().decode(errors='replace').strip()
    if err and 'NOTICE' not in err:
        return None, err
    return out, None


BASE = """
FROM station_candidates c
JOIN stations s ON lower(trim(s.name)) = lower(trim(c.name)) AND s.is_active = true
WHERE c.promote_uuid IS NULL
  AND c.match_type IN ('name_exact','name_norm')
  AND c.alive = true
  AND s.url_resolved <> c.url
  AND (SELECT count(*) FROM stations s2
       WHERE lower(trim(s2.name)) = lower(trim(c.name)) AND s2.is_active = true) = 1
  AND NOT EXISTS (SELECT 1 FROM station_alt_urls a
                  WHERE a.station_uuid = s.station_uuid AND a.url = c.url)
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true')
    args = ap.parse_args()

    ssh = conn()
    try:
        out, err = run(ssh, "SELECT count(*) " + BASE)
        if err:
            print('查询失败:', err[:400]); sys.exit(1)
        n = int(out.strip())
        print('可灌入的新备用源：%d 条' % n)

        out2, _ = run(ssh, "SELECT count(*) FROM station_alt_urls")
        print('当前 station_alt_urls：%s 条' % out2.strip())

        # 灌入计划抽样
        plan, _ = run(ssh,
            "SELECT s.name||' || '||split_part(split_part(s.url_resolved,'/',3),'?',1)"
            "||' || ->候选 '||split_part(split_part(c.url,'/',3),'?',1) "
            + BASE + " ORDER BY random() LIMIT 12")
        print('\n抽样：')
        for line in (plan or '').splitlines():
            print('  ' + line.replace('|||', ' | '))

        if not args.apply:
            print('\n[干跑] 未写库。确认后加 --apply。')
            return
        if n == 0:
            print('无可灌入数据。'); return

        stmt = """
BEGIN;
INSERT INTO station_alt_urls (station_uuid, url, source, genre)
SELECT s.station_uuid, c.url, 'same-name-candidate', 'backup'
%s
;
SELECT count(*) FROM station_alt_urls WHERE source='same-name-candidate';
COMMIT;
""" % BASE
        res, err = run(ssh, stmt, 240)
        if err:
            print('写库失败:', err[:500]); sys.exit(1)
        print('\n写库完成。source=same-name-candidate 现有：', res.strip())
        total, _ = run(ssh, "SELECT count(*) FROM station_alt_urls")
        print('station_alt_urls 总数：', total.strip())
    finally:
        ssh.close()


if __name__ == '__main__':
    main()
