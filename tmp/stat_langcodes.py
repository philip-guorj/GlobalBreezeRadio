# -*- coding: utf-8 -*-
"""统计 languagecodes 字段分布，确认语种清洗策略"""
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, r"d:\Working\Claw\radio-pwa")
from scripts.ssh_client import get_ssh_client

REMOTE_SQL = r'''
# -*- coding: utf-8 -*-
import db_config, psycopg2, json
conn = db_config.get_conn()
cur = conn.cursor()
out = {}

# languagecodes 分布 TOP 60
cur.execute("""
SELECT lower(trim(languagecodes)) AS lc, count(*) AS c FROM stations
WHERE is_active=true AND languagecodes IS NOT NULL AND languagecodes != ''
GROUP BY lower(trim(languagecodes)) ORDER BY c DESC LIMIT 60
""")
out["langcodes"] = cur.fetchall()
out["langcodes_count"] = len(out["langcodes"])

# 非空 languagecodes 的电台数
cur.execute("SELECT count(*) FROM stations WHERE is_active=true AND languagecodes IS NOT NULL AND languagecodes != ''")
out["langcodes_nonempty"] = cur.fetchone()[0]

# language 字段为空但 languagecodes 非空的 / 都非空交叉
cur.execute("""
SELECT count(*) FROM stations WHERE is_active=true AND language IS NOT NULL AND language != '' AND languagecodes IS NOT NULL AND languagecodes != ''
""")
out["both"] = cur.fetchone()[0]

# tags 非空且 tags_enriched 为空的电台数（规范化目标集）
cur.execute("""
SELECT count(*) FROM stations WHERE is_active=true AND tags IS NOT NULL AND tags != '' AND (tags_enriched IS NULL OR tags_enriched = '')
""")
out["norm_target"] = cur.fetchone()[0]

# tags 为空但 languagecodes 非空的
cur.execute("""
SELECT count(*) FROM stations WHERE is_active=true AND (tags IS NULL OR tags = '') AND languagecodes IS NOT NULL AND languagecodes != ''
""")
out["notags_have_lang"] = cur.fetchone()[0]

print(json.dumps(out, ensure_ascii=False, default=str))
conn.close()
'''

local_py = r"d:\Working\Claw\radio-pwa\tmp\_remote_stat_lang.py"
with open(local_py, "w", encoding="utf-8") as f:
    f.write(REMOTE_SQL)

client = get_ssh_client()
try:
    sftp = client.open_sftp()
    sftp.put(local_py, "/home/ubuntu/stat_lang.py")
    sftp.close()
    stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 stat_lang.py")
    err = stderr.read().decode()
    if err.strip():
        print("STDERR:", err[:2000])
    data = json.loads(stdout.read().decode())
    print(f"languagecodes 种类: {data['langcodes_count']}, 非空电台: {data['langcodes_nonempty']}")
    print(f"language+languagecodes 都非空: {data['both']}")
    print(f"tags非空且enriched空（规范化目标）: {data['norm_target']}")
    print(f"tags空但有语言: {data['notags_have_lang']}")
    print("\n=== languagecodes Top 50 ===")
    for lc, c in data["langcodes"][:50]:
        print(f"  {lc}: {c}")
finally:
    client.close()
    if os.path.exists(local_py):
        os.remove(local_py)
