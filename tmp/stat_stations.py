# -*- coding: utf-8 -*-
"""统计 stations 表数据分布：tags 质量、国家/语言覆盖、tags_enriched 覆盖率"""
import json
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, r"d:\Working\Claw\radio-pwa")
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()
try:
    py = """
import db_config, psycopg2, json
conn = db_config.get_conn()
cur = conn.cursor()
out = {}
def one(key, sql):
    cur.execute(sql)
    out[key] = cur.fetchone()[0]
one("total", "SELECT count(*) FROM stations")
one("active", "SELECT count(*) FROM stations WHERE is_active=true")
one("tags", "SELECT count(*) FROM stations WHERE is_active=true AND tags IS NOT NULL AND tags != ''")
one("tags_enriched", "SELECT count(*) FROM stations WHERE is_active=true AND tags_enriched IS NOT NULL AND tags_enriched != ''")
one("lang", "SELECT count(*) FROM stations WHERE is_active=true AND language != ''")
one("countries", "SELECT count(DISTINCT countrycode) FROM stations WHERE is_active=true AND countrycode != ''")
one("langs", "SELECT count(DISTINCT lower(language)) FROM stations WHERE is_active=true AND language != ''")
cur.execute(\"\"\"SELECT trim(unnest(string_to_array(tags, ','))) AS t, count(*) AS c
FROM stations WHERE is_active=true AND tags != ''
GROUP BY t ORDER BY c DESC LIMIT 25\"\"\")
out["top_tags"] = cur.fetchall()
cur.execute(\"\"\"SELECT countrycode, count(*) AS c FROM stations
WHERE is_active=true AND countrycode != '' GROUP BY countrycode ORDER BY c DESC LIMIT 15\"\"\")
out["top_countries"] = cur.fetchall()
cur.execute(\"\"\"SELECT lower(language) AS l, count(*) AS c FROM stations
WHERE is_active=true AND language != '' GROUP BY l ORDER BY c DESC LIMIT 15\"\"\")
out["top_langs"] = cur.fetchall()
cur.execute(\"\"\"SELECT round(avg(array_length(string_to_array(tags, ','),1)),1)
FROM stations WHERE is_active=true AND tags != ''\"\"\")
out["avg_tags"] = cur.fetchone()[0]
print(json.dumps(out, ensure_ascii=False, default=str))
conn.close()
"""
    stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 - " + repr(py).replace("'", "\\'") if False else "cd /home/ubuntu && python3 - <<'PYEOF'\n" + py + "\nPYEOF")
    err = stderr.read().decode()
    if err.strip():
        print("STDERR:", err)
    data = json.loads(stdout.read().decode())
    print(f"总电台: {data['total']}")
    print(f"有效电台: {data['active']}")
    print(f"tags 非空: {data['tags']} ({data['tags']*100//data['active']}%)")
    print(f"tags_enriched 非空: {data['tags_enriched']} ({data['tags_enriched']*100//data['active']}%)")
    print(f"语言非空: {data['lang']} ({data['lang']*100//data['active']}%)")
    print(f"平均每台 tags 数: {data['avg_tags']}")
    print(f"国家覆盖: {data['countries']} 个, 语言覆盖: {data['langs']} 种")
    print("\nTop 25 tags:")
    for t, c in data["top_tags"]:
        print(f"  {t}: {c}")
    print("\nTop 15 国家:")
    for c_, n in data["top_countries"]:
        print(f"  {c_}: {n}")
    print("\nTop 15 语言:")
    for l, n in data["top_langs"]:
        print(f"  {l}: {n}")
finally:
    client.close()
