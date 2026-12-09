#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
按 URL 归一（lower+trim）对 stations 表做去重：
  * 每组保留「主记录」，其余 is_active=false
  * 主记录判定（优先级从高到低）：
      1) clickcount 最大
      2) created_at 最早（老台更可信）
      3) id 最小
  * 仅对 active 行参与分组；非 active 行不受影响
  * 支持 --dry-run（只打印，不改库）
  * 支持 --batch 指定 station_import_log 批次名（默认 url-dedup-1），
    写 station_import_log 记账，source='url-dedup'，便于回滚
"""
import argparse, os, sys
import paramiko
from dotenv import load_dotenv

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, ".env"))

def psql_factory():
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    host = os.getenv("BR_SSH_SERVER")
    if not host:
        sys.exit(".env 缺 BR_SSH_SERVER")
    ssh.connect(host, username=os.getenv("BR_SSH_USER"),
                key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv("BR_SSH_PASSWORD"), timeout=25,
                allow_agent=False, look_for_keys=False)
    def psql(sql, t=300):
        cmd = (f"PGPASSWORD='{os.getenv('BR_DB_PASSWORD')}' psql -h {os.getenv('BR_DB_HOST')} "
               f"-p {os.getenv('BR_DB_PORT')} -U {os.getenv('BR_DB_USER')} -d {os.getenv('BR_DB_NAME')} "
               f"-v ON_ERROR_STOP=1 -At -F $'\t' -f -")
        i,o,e = ssh.exec_command(cmd, timeout=t)
        i.write(sql); i.channel.shutdown_write()
        out, err = o.read().decode(), e.read().decode()
        bad = [ln for ln in err.splitlines()
               if ("ERROR" in ln or "FATAL" in ln) and "NOTICE" not in ln]
        if bad:
            raise RuntimeError("\n".join(bad)[:800])
        return out.strip()
    return psql

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--batch", default="url-dedup-1")
    ap.add_argument("--limit-groups", type=int, default=0, help="只处理前 N 组，0=全部")
    args = ap.parse_args()

    psql = psql_factory()

    # 拉出所有 active 重复组
    q = """
SELECT url_key, count(*) AS n,
       array_agg(id ORDER BY rank) AS ordered_ids,
       array_agg(name ORDER BY rank) AS ordered_names
FROM (
  SELECT lower(btrim(url)) AS url_key, id, name, clickcount, created_at,
         row_number() OVER (
           PARTITION BY lower(btrim(url))
           ORDER BY clickcount DESC NULLS LAST, created_at ASC, id ASC
         ) AS rank
  FROM stations WHERE is_active AND url IS NOT NULL AND url<>''
) s
GROUP BY url_key HAVING count(*)>1
ORDER BY n DESC, url_key
"""
    out = psql(q)
    lines = [l for l in out.split("\n") if l]
    if args.limit_groups:
        lines = lines[:args.limit_groups]
    print(f"[分组] active URL 重复组: {len(lines)}")

    keep, drop, log_rows = [], [], []
    for l in lines:
        p = l.split("\t")
        url_key, n = p[0], int(p[1])
        raw_ids = p[2]  # PostgreSQL array literal: {1,2,3}
        raw_names = p[3]
        # 去外层大括号，按逗号切
        ids = raw_ids.strip("{}").split(",") if raw_ids else []
        # 保留第一个（rank=1），其余 drop
        keeper = ids[0]
        others = ids[1:]
        keep.append(keeper)
        # 解析 raw_names 里的对应 name（PG 字符串数组含转义引号，简单用 | 分隔取不到，用原字符串切）
        # 这里简化：只记 station_uuid，name 后续再查
        for oid in others:
            drop.append(oid)
            log_rows.append((oid, "", url_key))

    print(f"[保留] 主记录 {len(keep)} 条 | [下架] 其余 {len(drop)} 条")
    if args.dry_run:
        print("\n--- dry-run 前 20 组明细 ---")
        for l in lines[:20]:
            p = l.split("\t")
            print(f"  {p[0][:70]}  keep={p[2].split('|')[0]} drop={p[2].split('|')[1:]}")
        print("(dry-run 未改库)")
        return

    # 执行
    # 表已存在（带 id 自增 + (batch, station_uuid) 唯一约束），直接走 INSERT

    # 下架 drop（保留 is_active=false 但保留所有字段，便于回滚）
    if drop:
        ids_csv = ",".join(drop)
        psql(f"UPDATE stations SET is_active=false WHERE id IN ({ids_csv});")
        print(f"[下架] {len(drop)} 条")
    else:
        print("[!] 无下架条目（所有组都只有 1 条？请检查分组 SQL）")
        return

    # 记账
    if log_rows:
        ins = []
        for oid, nm, url in log_rows:
            ins.append(f"({oid}::uuid, '{args.batch}', 'url-dedup', '{nm.replace(chr(39), chr(39)*2)}', '{url.replace(chr(39), chr(39)*2)}', '', now(), false, NULL)")
        # station_uuid 列是 uuid，但这里 oid 是 stations.id（int），需要换成 station_uuid
        # 重新拉 station_uuid
        uuids_out = psql("SELECT id::text || '|' || coalesce(station_uuid::text,'') FROM stations WHERE id IN (" + ",".join(drop) + ");")
        id2uuid = {}
        for ln in uuids_out.split("\n"):
            if "|" in ln:
                i, u = ln.split("|", 1)
                id2uuid[i] = u
        ins = []
        for oid, nm, url in log_rows:
            u = id2uuid.get(oid, oid)
            nm2 = nm.replace("'", "''")
            ins.append(f"('{u}', '{args.batch}', 'url-dedup', '{nm2}', '{url}', '', now(), false, NULL)")
        for i in range(0, len(ins), 50):
            psql("INSERT INTO station_import_log (station_uuid, batch, source, name, url, genre, imported_at, verified_ok, rollback_at) VALUES "
                 + ",".join(ins[i:i+50]) + " ON CONFLICT (station_uuid) DO NOTHING;")
        print(f"[记账] {len(log_rows)} 条 → station_import_log batch='{args.batch}'")

    # 回检
    print("\n--- 回检 ---")
    print(psql("SELECT count(*) AS active FROM stations WHERE is_active;"))
    print(psql("SELECT count(*) AS dedup_inactive FROM stations WHERE is_active=false;"))
    print(psql(f"SELECT count(*) FROM station_import_log WHERE batch='{args.batch}';"))

if __name__ == "__main__":
    main()
