#!/usr/bin/env python3
"""诊断：为什么播放土耳其电台时推荐列表全是中文电台"""
import sys
sys.path.insert(0, "/home/ubuntu")
sys.path.insert(0, "/var/www/breezeradio/server")
import db_config
import psycopg2

conn = db_config.get_conn()
cur = conn.cursor()

# 1. 土耳其电台样例（country 含 turkey）
cur.execute(
    "SELECT name, country, language, languagecodes, tags FROM stations "
    "WHERE (country ILIKE '%turkey%' OR countrycode='TR') AND is_active=true "
    "ORDER BY clickcount DESC LIMIT 6"
)
print("=== 土耳其电台样例(按点击量) ===")
for r in cur.fetchall():
    print(" | ".join(str(x) for x in r))

# 2. 默认加载列表 = 点击量前 20（前端首页加载的就是这个列表）
cur.execute(
    "SELECT name, country, language, clickcount FROM stations "
    "WHERE is_active=true ORDER BY clickcount DESC LIMIT 20"
)
print("\n=== 点击量前 20（默认加载列表）===")
for r in cur.fetchall():
    print(" | ".join(str(x) for x in r))

# 3. 数量统计
cur.execute("SELECT count(*) FROM stations WHERE is_active=true")
total = cur.fetchone()[0]
cur.execute(
    "SELECT count(*) FROM stations WHERE (country ILIKE '%turkey%' OR countrycode='TR') AND is_active=true"
)
tr = cur.fetchone()[0]
cur.execute(
    "SELECT count(*) FROM stations WHERE language ILIKE '%turkish%' OR languagecodes ILIKE '%tr%' OR languagecodes ILIKE '%tur%'"
)
tr_lang = cur.fetchone()[0]
cur.execute("SELECT count(*) FROM stations WHERE country ILIKE '%china%' OR countrycode='CN'")
cn = cur.fetchone()[0]
print(f"\n=== 在线总数={total} 土耳其国家={tr} 土耳其语={tr_lang} 中国国家={cn} ===")

# 4. 中国电台的 tags 抽样（点击量前 5 中国台）
cur.execute(
    "SELECT name, tags FROM stations WHERE (country ILIKE '%china%' OR countrycode='CN') "
    "AND is_active=true ORDER BY clickcount DESC LIMIT 5"
)
print("\n=== 中国热门电台 tags ===")
for r in cur.fetchall():
    print(f"{r[0]}: {r[1]}")

conn.close()
