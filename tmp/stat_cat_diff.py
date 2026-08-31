# -*- coding: utf-8 -*-
"""查询 tags 能匹配但 tags_enriched 不能匹配的分类差异电台，确认微降原因"""
import sys
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, r"d:\Working\Claw\radio-pwa")
from scripts.ssh_client import get_ssh_client

REMOTE = r'''# -*- coding: utf-8 -*-
import db_config, sys
conn = db_config.get_conn(); cur = conn.cursor()

# music: 旧能新不能
print("=== music: 旧(tags)能匹配 新(tags_enriched)不能 ===")
cur.execute("""
SELECT name, countrycode, left(tags,80), left(tags_enriched,80)
FROM stations WHERE is_active=true
AND (COALESCE(tags,'') ILIKE '%music%' OR COALESCE(tags,'') ILIKE '%pop%' OR COALESCE(tags,'') ILIKE '%rock%'
     OR COALESCE(tags,'') ILIKE '%jazz%' OR COALESCE(tags,'') ILIKE '%classical%' OR COALESCE(tags,'') ILIKE '%classic%')
AND tags_enriched IS NOT NULL AND tags_enriched!=''
AND NOT (COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%music%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%pop%'
     OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%rock%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%jazz%'
     OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%classical%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%classic%')
LIMIT 12
""")
for r in cur.fetchall():
    print(f"  {r[0]} [{r[1]}] tags={r[2]} => enriched={r[3]}")

print("\n=== talk: 旧能新不能 ===")
cur.execute("""
SELECT name, countrycode, left(tags,80), left(tags_enriched,80)
FROM stations WHERE is_active=true
AND (COALESCE(tags,'') ILIKE '%talk%' OR COALESCE(tags,'') ILIKE '%discussion%' OR COALESCE(tags,'') ILIKE '%interview%')
AND tags_enriched IS NOT NULL AND tags_enriched!=''
AND NOT (COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%talk%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%discussion%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%interview%')
LIMIT 12
""")
for r in cur.fetchall():
    print(f"  {r[0]} [{r[1]}] tags={r[2]} => enriched={r[3]}")
conn.close()
'''

local_py = r"d:\Working\Claw\radio-pwa\tmp\_remote_cat_diff.py"
with open(local_py, "w", encoding="utf-8") as f:
    f.write(REMOTE)

client = get_ssh_client()
try:
    sftp = client.open_sftp()
    sftp.put(local_py, "/home/ubuntu/stat_cat_diff.py")
    sftp.close()
    stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 stat_cat_diff.py")
    err = stderr.read().decode()
    out = stdout.read().decode()
    if err.strip():
        print("STDERR:", err[:2000])
    print(out)
finally:
    client.close()
