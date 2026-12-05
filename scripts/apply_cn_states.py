"""批量用 Excel 更新 state 到数据库"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run
from openpyxl import load_workbook

wb = load_workbook(os.path.join(os.path.dirname(__file__), '..', 'docs', 'cn_stations new.xlsx'))
ws = wb.active

# 按 state 分组，生成一条 SQL 批量更新
from collections import defaultdict
groups = defaultdict(list)
for r in range(2, ws.max_row + 1):
    name = ws.cell(r, 1).value
    state = ws.cell(r, 3).value
    if name and state:
        groups[state].append(name.replace("'", "''"))

client = get_ssh_client()
pw = os.environ.get("BR_DB_PASSWORD", "")
total = 0

for state, names in groups.items():
    # 分批更新，每批用 IN 子句
    batch = []
    for name in names:
        batch.append(f"'{name}'")
        if len(batch) >= 200:
            vals = ','.join(batch)
            out, _ = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -c \"UPDATE stations SET state='{state}' WHERE countrycode='CN' AND name IN ({vals});\" 2>&1")
            for l in out.split('\n'):
                if 'UPDATE' in l:
                    m = [int(s) for s in l.split() if s.isdigit()]
                    if m:
                        total += m[0]
                        print(f"  {state:15s} +{m[0]}")
            batch = []
    if batch:
        vals = ','.join(batch)
        out, _ = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -c \"UPDATE stations SET state='{state}' WHERE countrycode='CN' AND name IN ({vals});\" 2>&1")
        for l in out.split('\n'):
            if 'UPDATE' in l:
                m = [int(s) for s in l.split() if s.isdigit()]
                if m:
                    total += m[0]
                    print(f"  {state:15s} +{m[0]}")

print(f"\n=== 完成！共更新 {total} 条 ===")
# 验证
out2, _ = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -c \"SELECT COUNT(*) FROM stations WHERE countrycode='CN' AND (state IS NULL OR state='');\" 2>&1")
for l in out2.split('\n'):
    if l.strip().isdigit():
        print(f"剩余空 state: {l.strip()}")

out3, _ = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -c \"SELECT COUNT(*) FROM stations WHERE countrycode='CN' AND state='National';\" 2>&1")
for l in out3.split('\n'):
    if l.strip().isdigit():
        print(f"剩余 National: {l.strip()}")
client.close()
