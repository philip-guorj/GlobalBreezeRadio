import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
pw = os.environ.get("BR_DB_PASSWORD", "")
# 提取可识别的电台名（不含CCTV/CNR/CRI/CGTN等国家级前缀的）
out, err = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -t -A -F '|' -c \"SELECT name FROM stations WHERE countrycode='CN' AND state='National' AND name !~ '^(CCTV|CNR|CRI|CGTN|AsiaFM|BBN|CMG)' AND name !~ '(测试|\\\\.Quran)' AND LENGTH(name) > 4 ORDER BY name;\" 2>&1")
names = [l.strip() for l in out.split('\n') if '|' not in l and l.strip()]
print(f"可识别电台数: {len(names)}")
for n in names[:10]:
    print(f"  {n}")
client.close()
