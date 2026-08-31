#!/usr/bin/env python3
"""先摸清数据库里土耳其电台的 country 字段写法（只读）"""
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from scripts.ssh_client import get_ssh_client

REMOTE_SCRIPT = r'''# -*- coding: utf-8 -*-
import sys
sys.path.insert(0, "/home/ubuntu")
import db_config

conn = db_config.get_conn()
cur = conn.cursor()
cur.execute(
    "SELECT country, countrycode, count(*) FROM stations WHERE is_active=true "
    "AND (lower(country) LIKE '%turk%' OR lower(countrycode)='tr') "
    "GROUP BY country, countrycode ORDER BY count(*) DESC"
)
for r in cur.fetchall():
    print("country=%-20s cc=%-4s count=%s" % (r[0], r[1], r[2]))
conn.close()
'''

client = get_ssh_client()
try:
    stdin, stdout, stderr = client.exec_command("python3 -", timeout=60)
    stdin.write(REMOTE_SCRIPT)
    stdin.channel.shutdown_write()
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    print(out)
    if err.strip():
        print("--- stderr ---")
        print(err)
finally:
    client.close()
