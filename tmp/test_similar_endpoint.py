#!/usr/bin/env python3
"""测试 /api/v1/stations/similar 的 SQL 逻辑（只读，不改服务器文件）

通过 SSH 把测试代码以 stdin 方式喂给服务器 python3 执行，
远程代码复制自 server/api_server.py 的 similar_stations 函数核心逻辑。
"""
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from scripts.ssh_client import get_ssh_client

REMOTE_SCRIPT = r'''# -*- coding: utf-8 -*-
import sys
sys.path.insert(0, "/home/ubuntu")
import db_config
import psycopg2

conn = db_config.get_conn()
cur = conn.cursor()

# ---------- 1) 找一个土耳其电台作为当前播放台 ----------
cur.execute(
    "SELECT station_uuid, name, country, language, languagecodes, tags, tags_enriched "
    "FROM stations WHERE is_active=true AND lower(countrycode)='tr' "
    "ORDER BY clickcount DESC LIMIT 1"
)
me = cur.fetchone()
if not me:
    print("NO_TURKEY_STATION")
    sys.exit(0)
me_uuid, me_name, me_country, me_lang, me_langcodes, me_tags, me_tags_enr = me
print("=== 当前播放电台 ===")
print("uuid:", me_uuid)
print("name:", me_name)
print("country:", me_country, "| language:", me_lang)
print("languagecodes:", me_langcodes)
print("tags:", (me_tags or "")[:100])
print("tags_enriched:", (me_tags_enr or "")[:100])
print()

# ---------- 2) 复制 api_server.py similar 接口的 SQL 构建 ----------
def build_query(station_uuid):
    cur.execute(
        "SELECT tags, tags_enriched, language, languagecodes, country, countrycode "
        "FROM stations WHERE station_uuid=%s AND is_active=true",
        (station_uuid,),
    )
    me = cur.fetchone()
    tags_raw = me[1] or me[0] or ""
    my_tags = [t.strip().lower() for t in tags_raw.split(",") if t.strip()]
    lang_raw = me[2] or ""
    my_langs = [l.strip().lower() for l in lang_raw.split(",") if l.strip()]
    langcodes_raw = me[3] or ""
    my_langcodes = [c.strip().lower() for c in langcodes_raw.split(",") if c.strip()]
    country = (me[4] or "").strip().lower()
    countrycode = (me[5] or "").strip().lower()

    tag_hits_expr = """COALESCE((
        SELECT count(*) FROM unnest(
            string_to_array(COALESCE(NULLIF(s.tags_enriched,''), s.tags), ',')
        ) AS t(tag)
        WHERE lower(btrim(t.tag)) = ANY(%s)
    ), 0)"""

    lang_patterns = [f"%{l}%" for l in my_langs]
    code_patterns = [f"%{c}%" for c in my_langcodes]
    cc_patterns = [f"%{countrycode}%"] if countrycode else []
    country_patterns = [f"%{country}%"] if country else []

    match_cond = (
        f"{tag_hits_expr} > 0"
        f" OR lower(s.language) ILIKE ANY(%s)"
        f" OR lower(COALESCE(s.languagecodes,'')) ILIKE ANY(%s)"
        f" OR lower(s.countrycode) ILIKE ANY(%s)"
        f" OR lower(s.country) ILIKE ANY(%s)"
    )
    score_expr = (
        f"{tag_hits_expr} * 3"
        f" + CASE WHEN lower(s.language) ILIKE ANY(%s) THEN 2 ELSE 0 END"
        f" + CASE WHEN lower(COALESCE(s.languagecodes,'')) ILIKE ANY(%s) THEN 2 ELSE 0 END"
        f" + CASE WHEN lower(s.countrycode) ILIKE ANY(%s) THEN 1 ELSE 0 END"
        f" + CASE WHEN lower(s.country) ILIKE ANY(%s) THEN 1 ELSE 0 END"
    )
    score_params = [my_tags, lang_patterns, code_patterns, cc_patterns, country_patterns]
    where_params = [my_tags, lang_patterns, code_patterns, cc_patterns, country_patterns]
    query_sql = f"""
        SELECT s.id, s.station_uuid, s.name, s.country, s.countrycode, s.language,
               s.languagecodes, s.tags, s.clickcount,
               {score_expr} AS sim_score
        FROM stations s
        WHERE s.is_active = true AND s.station_uuid <> %s
          AND ({match_cond})
        ORDER BY sim_score DESC, s.clickcount DESC
        LIMIT %s
    """
    params_sql = score_params + [station_uuid] + where_params + [12]
    return query_sql, params_sql

query_sql, params_sql = build_query(me_uuid)
cur.execute(query_sql, params_sql)
rows = cur.fetchall()

print("=== 数据库推荐结果 (%d 条) ===" % len(rows))
from collections import Counter
cc = Counter(); clang = Counter(); china = 0; turkey = 0
for r in rows:
    c = (r[3] or "").lower()
    lg = (r[5] or "").lower()
    cc[c[:24]] += 1
    clang[lg[:14]] += 1
    if "china" in c: china += 1
    if "turkey" in c or "türk" in c: turkey += 1
    print("  %-34s | %-16s | %-14s | clicks=%-5s" % (r[2][:34], r[3][:16], r[5][:14], r[8]))
print()
print("=== 国家分布 ===")
for k, v in cc.most_common(10):
    print("  %s: %d" % (k, v))
print("=== 语言分布 ===")
for k, v in clang.most_common(10):
    print("  %s: %d" % (k, v))
print("中国台数量: %d / %d" % (china, len(rows)))
print("土耳其台数量: %d / %d" % (turkey, len(rows)))

# ---------- 3) 对比：旧逻辑（内存列表=中文台兜底）会推荐什么 ----------
cur.execute(
    "SELECT country, count(*) FROM stations WHERE is_active=true "
    "AND lower(country) LIKE '%china%' GROUP BY country"
)
print()
print("=== 数据库中文台总数 ===")
for r in cur.fetchall():
    print("  %s: %d" % (r[0], r[1]))

conn.close()
'''

client = get_ssh_client()
try:
    stdin, stdout, stderr = client.exec_command("python3 -", timeout=90)
    stdin.write(REMOTE_SCRIPT)
    stdin.channel.shutdown_write()
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    print(out)
    if err.strip():
        print("--- stderr ---")
        print(err)
finally:
    client.close()
