#!/usr/bin/env python3
"""诊断2：点击量前100的国家/语言分布，确认默认加载列表构成"""
import sys
sys.path.insert(0, "/home/ubuntu")
import db_config
import psycopg2

conn = db_config.get_conn()
cur = conn.cursor()

cur.execute(
    "SELECT country, language, name FROM stations "
    "WHERE is_active=true ORDER BY clickcount DESC LIMIT 100"
)
rows = cur.fetchall()
from collections import Counter
c_country = Counter()
c_lang = Counter()
turkey_in_top = []
china_in_top = []
for r in rows:
    c_country[str(r[0])[:20]] += 1
    c_lang[str(r[1])[:12]] += 1
    cc = (r[0] or '').lower()
    if 'turkey' in cc or r[0] == 'Türkiye':
        turkey_in_top.append(r[2])
    if 'china' in cc:
        china_in_top.append(r[2])

print("=== 点击量前100国家分布 Top15 ===")
for k, v in c_country.most_common(15):
    print(f"{k}: {v}")
print("\n=== 点击量前100语言分布 Top15 ===")
for k, v in c_lang.most_common(15):
    print(f"{k}: {v}")
print(f"\n土耳其台在前100: {len(turkey_in_top)} 个 -> {turkey_in_top[:5]}")
print(f"中国台在前100: {len(china_in_top)} 个 -> {china_in_top[:5]}")

# 前500
cur.execute(
    "SELECT country FROM stations WHERE is_active=true ORDER BY clickcount DESC LIMIT 500"
)
c500 = Counter(str(r[0])[:20] for r in cur.fetchall())
print("\n=== 点击量前500国家分布 Top10 ===")
for k, v in c500.most_common(10):
    print(f"{k}: {v}")

conn.close()
