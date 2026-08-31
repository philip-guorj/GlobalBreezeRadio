#!/usr/bin/env python3
"""诊断3：土耳其台 vs 中文台的 tags 交集验证"""
import sys
sys.path.insert(0, "/home/ubuntu")
import db_config
import psycopg2

conn = db_config.get_conn()
cur = conn.cursor()

# 土耳其台样例
cur.execute(
    "SELECT name, language, country, tags FROM stations "
    "WHERE (country ILIKE '%turkey%' OR countrycode='TR') AND is_active=true "
    "ORDER BY clickcount DESC LIMIT 8"
)
print("=== 土耳其台 ===")
tr_stations = cur.fetchall()
for r in tr_stations:
    print(f"{r[0]} | lang={r[1]} | country={r[2]} | tags={r[3]}")

# 中文台热门样例
cur.execute(
    "SELECT name, language, country, tags, clickcount FROM stations "
    "WHERE (country ILIKE '%china%' OR countrycode='CN') AND is_active=true "
    "ORDER BY clickcount DESC LIMIT 10"
)
print("\n=== 中文台(国家=中国) ===")
cn_stations = cur.fetchall()
for r in cn_stations:
    print(f"{r[0]} | lang={r[1]} | tags={r[3]} | click={r[4]}")

# 语言=Chinese 的电台
cur.execute(
    "SELECT name, language, country, tags FROM stations "
    "WHERE language ILIKE '%chinese%' AND is_active=true ORDER BY clickcount DESC LIMIT 10"
)
print("\n=== 语言=Chinese 电台 ===")
for r in cur.fetchall():
    print(f"{r[0]} | lang={r[1]} | country={r[2]} | tags={r[3]}")

# 标签交集模拟
print("\n=== 标签交集模拟（土耳其台tags ∩ 中文台tags）===")
if tr_stations and cn_stations:
    tr_tags = set(str(tr_stations[0][3] or '').lower().replace(' ', '').split(','))
    for r in cn_stations[:5]:
        cn_tags = set(str(r[3] or '').lower().replace(' ', '').split(','))
        inter = tr_tags & cn_tags
        print(f"土耳其[{tr_stations[0][0]}] vs 中文[{r[0]}]: 交集={inter if inter else '∅'}")

conn.close()
