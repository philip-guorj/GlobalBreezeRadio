#!/usr/bin/env python3
"""在服务器上测试 EPG 端点"""
import sys, os, json, subprocess

sys.path.insert(0, "/home/ubuntu")
from db_config import get_conn
conn = get_conn()
cur = conn.cursor()

# 检查 schedules
cur.execute("SELECT s.station_uuid, st.name, s.source FROM station_schedules s JOIN stations st USING(station_uuid) LIMIT 10")
rows = cur.fetchall()
print(f"station_schedules 中共 {cur.rowcount} 条（limit 10）")
for r in rows:
    uuid, name, source = r
    print(f"  {uuid} | {name[:30] if name else '?'} | {source}")

# 测试 epg-now 端点
cur.execute("SELECT station_uuid FROM station_schedules LIMIT 1")
first = cur.fetchone()
if first:
    uuid = first[0]
    print(f"\n测试 /api/v1/station/{uuid}/epg-now")
    result = subprocess.run(
        ["curl", "-s", "--max-time", "5", f"http://localhost:8100/api/v1/station/{uuid}/epg-now"],
        capture_output=True, text=True, timeout=10
    )
    if result.stdout:
        data = json.loads(result.stdout)
        print(json.dumps(data, ensure_ascii=False, indent=2)[:600])
    else:
        print(f"无响应 (err: {result.stderr})")
else:
    print("\n无 EPG 数据，跳过端点测试")

conn.close()
