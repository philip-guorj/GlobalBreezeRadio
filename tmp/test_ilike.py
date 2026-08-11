#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Test ILIKE language query vs exact match on server"""
import sys, os, tempfile
sys.path.insert(0, r'd:\Working\Claw\radio-pwa')
from scripts.ssh_client import get_ssh_client, run

ssh = get_ssh_client()

script = '''# -*- coding: utf-8 -*-
import sys
sys.path.insert(0, '/home/ubuntu')
from db_config import get_conn

langs = ['chinese', 'english', 'spanish', 'german', 'french']
conn = get_conn()
cur = conn.cursor()

print("=== EXACT match (old) ===")
for lang in langs:
    cur.execute("SELECT COUNT(*) FROM stations WHERE lastcheckok = true AND language = %s", (lang,))
    print(lang + ": " + str(cur.fetchone()[0]))

print("=== ILIKE match (new) ===")
for lang in langs:
    cur.execute("SELECT COUNT(*) FROM stations WHERE lastcheckok = true AND language ILIKE %s", ('%' + lang + '%',))
    print(lang + ": " + str(cur.fetchone()[0]))

# 查看前几条 chinese 的 language 字段
cur.execute("SELECT language FROM stations WHERE language ILIKE '%chinese%' LIMIT 5")
print("=== chinese samples ===")
for row in cur.fetchall():
    print(repr(row[0]))

# 检查多语言电台
cur.execute("SELECT language, COUNT(*) FROM stations WHERE language LIKE '%,%' AND lastcheckok = true GROUP BY language ORDER BY COUNT(*) DESC LIMIT 10")
print("=== multi-language stations ===")
for row in cur.fetchall():
    print(repr(row[0]) + ": " + str(row[1]))

cur.close(); conn.close()
'''

with tempfile.NamedTemporaryFile('w', suffix='.py', delete=False, dir=r'd:\Working\Claw\radio-pwa\tmp') as f:
    f.write(script)
    tmp = f.name
try:
    sftp = ssh.open_sftp()
    sftp.put(tmp, '/tmp/test_ilike.py')
    sftp.close()
    out, err = run(ssh, 'python3 /tmp/test_ilike.py')
    print(out)
    if err:
        print('STDERR:', err)
finally:
    os.unlink(tmp)
    ssh.close()
