# -*- coding: utf-8 -*-
"""对比 explore 分类匹配新旧逻辑的命中数量（验证 tags_enriched 规范化收益）"""
import sys
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, r"d:\Working\Claw\radio-pwa")
from scripts.ssh_client import get_ssh_client

REMOTE = r'''# -*- coding: utf-8 -*-
import db_config, sys
conn = db_config.get_conn(); cur = conn.cursor()

CATS = {
    "news": ["news", "talk", "information", "current"],
    "talk": ["talk", "discussion", "interview"],
    "music": ["music", "pop", "rock", "jazz", "classical", "classic", "oldies", "electronic", "ambient", "country", "folk", "blues", "soul", "hip hop", "rap", "rnb", "dance", "house", "techno", "trance", "reggae", "metal", "punk", "latin", "reggaeton", "salsa", "merengue", "bachata", "cumbia", "tropical", "banda", "norteño", "ranchera", "mariachi", "grupera", "regional mexican", "ballads", "romantic", "hits", "top 40", "christmas", "instrumental", "piano", "opera", "world", "indie", "alternative"],
    "economy": ["economy", "business", "finance"],
    "culture": ["culture", "cultural", "arts"],
    "sports": ["sports", "sport"],
    "entertainment": ["entertainment", "variety", "comedy"],
    "religious": ["religious", "religion", "christian", "gospel"],
}
print(f"{'分类':<16}{'旧(原始tags)':>12}{'新(tags_enriched优先)':>22}{'提升':>8}")
print("-" * 62)
for cat, pats in CATS.items():
    ors_old = " OR ".join(["COALESCE(tags,'') ILIKE '%%%s%%'" % p for p in pats])
    ors_new = " OR ".join(["COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%%%s%%'" % p for p in pats])
    cur.execute(f"SELECT count(*) FROM stations WHERE is_active=true AND ({ors_old})")
    old_n = cur.fetchone()[0]
    cur.execute(f"SELECT count(*) FROM stations WHERE is_active=true AND ({ors_new})")
    new_n = cur.fetchone()[0]
    gain = new_n - old_n
    print(f"{cat:<16}{old_n:>12}{new_n:>22}{gain:+8d}")

# 汇总：规范化标签覆盖了多少原标签匹配不到的电台
cur.execute("""
SELECT count(*) FROM stations
WHERE is_active=true AND tags_enriched IS NOT NULL AND tags_enriched!=''
  AND NOT (COALESCE(tags,'') ILIKE '%music%' OR COALESCE(tags,'') ILIKE '%news%'
           OR COALESCE(tags,'') ILIKE '%talk%' OR COALESCE(tags,'') ILIKE '%pop%'
           OR COALESCE(tags,'') ILIKE '%rock%' OR COALESCE(tags,'') ILIKE '%jazz%'
           OR COALESCE(tags,'') ILIKE '%classic%' OR COALESCE(tags,'') ILIKE '%oldies%')
""")
print("\n仅靠 tags_enriched 新增可被 music/news/talk 等大分类覆盖的电台:", cur.fetchone()[0])

# tags_enriched 分布抽样
cur.execute("SELECT tags_enriched FROM stations WHERE tags_enriched IS NOT NULL AND tags_enriched!='' LIMIT 10")
print("\n=== tags_enriched 样例 ===")
for (t,) in cur.fetchall():
    print(" ", t[:90])
conn.close()
'''

local_py = r"d:\Working\Claw\radio-pwa\tmp\_remote_cat_gain.py"
with open(local_py, "w", encoding="utf-8") as f:
    f.write(REMOTE)

client = get_ssh_client()
try:
    sftp = client.open_sftp()
    sftp.put(local_py, "/home/ubuntu/stat_cat_gain.py")
    sftp.close()
    stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 stat_cat_gain.py")
    err = stderr.read().decode()
    out = stdout.read().decode()
    if err.strip():
        print("STDERR:", err[:2000])
    print(out)
finally:
    client.close()
