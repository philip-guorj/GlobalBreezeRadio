# -*- coding: utf-8 -*-
"""统计 tags 全集 + 语言全量分布，为规范化映射表提供数据基础（SFTP 上传方式）"""
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, r"d:\Working\Claw\radio-pwa")
from scripts.ssh_client import get_ssh_client

# 远程脚本内容（写成本地文件再 SFTP 上传）
REMOTE_SQL = r'''
# -*- coding: utf-8 -*-
import db_config, psycopg2, json
conn = db_config.get_conn()
cur = conn.cursor()
out = {}

# 1. tags 全集频次（TOP 500）
cur.execute("""
SELECT trim(t) AS t, count(*) AS c FROM (
  SELECT unnest(string_to_array(tags, ',')) AS t
  FROM stations WHERE is_active=true AND tags IS NOT NULL AND tags != ''
) s GROUP BY trim(t) ORDER BY c DESC LIMIT 500
""")
out["tags_top500"] = cur.fetchall()

# 2. tags 总去重数
cur.execute("""
SELECT count(*) FROM (
  SELECT DISTINCT trim(t) FROM (
    SELECT unnest(string_to_array(tags, ',')) AS t
    FROM stations WHERE is_active=true AND tags IS NOT NULL AND tags != ''
  ) s
) t2
""")
out["tags_distinct"] = cur.fetchone()[0]

# 3. 语言全量分布
cur.execute("""
SELECT lower(trim(language)) AS l, count(*) AS c FROM stations
WHERE is_active=true AND language IS NOT NULL AND language != ''
GROUP BY lower(trim(language)) ORDER BY c DESC
""")
out["langs_all"] = cur.fetchall()

# 4. 语言种类数
out["langs_count"] = len(out["langs_all"])

# 5. 抽样 15 条原始 tags 记录
cur.execute("""
SELECT name, countrycode, tags FROM stations
WHERE is_active=true AND tags IS NOT NULL AND tags != ''
ORDER BY random() LIMIT 15
""")
out["tags_sample"] = cur.fetchall()

print(json.dumps(out, ensure_ascii=False, default=str))
conn.close()
'''

local_py = r"d:\Working\Claw\radio-pwa\tmp\_remote_stat_tags.py"
with open(local_py, "w", encoding="utf-8") as f:
    f.write(REMOTE_SQL)

client = get_ssh_client()
try:
    # SFTP 上传远程脚本
    sftp = client.open_sftp()
    sftp.put(local_py, "/home/ubuntu/stat_tags.py")
    sftp.close()
    # 执行
    stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 stat_tags.py")
    err = stderr.read().decode()
    if err.strip():
        print("STDERR:", err[:2000])
    data = json.loads(stdout.read().decode())
    print(f"tags 去重总数: {data['tags_distinct']}")
    print(f"语言种类: {data['langs_count']}")
    print("\n=== Top 60 tags ===")
    for t, c in data["tags_top500"][:60]:
        print(f"  {t}: {c}")
    print("\n=== 语言分布 Top 40 ===")
    for l, c in data["langs_all"][:40]:
        print(f"  {l}: {c}")
    print("\n=== 抽样原始 tags ===")
    for name, cc, tags in data["tags_sample"]:
        print(f"  [{cc}] {name} => {tags[:80]}")
    with open(r"d:\Working\Claw\radio-pwa\tmp\tags_full_data.json", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, default=str)
    print("\n完整数据已保存到 tmp/tags_full_data.json")
finally:
    client.close()
    if os.path.exists(local_py):
        os.remove(local_py)
