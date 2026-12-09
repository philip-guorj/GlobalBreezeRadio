#!/usr/bin/env python3
"""使用 postgres 超级用户执行数据库迁移"""
import os, sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from dotenv import load_dotenv
load_dotenv()
import paramiko

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'),
               key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=15,
               allow_agent=False, look_for_keys=False)

def run(cmd, timeout=30):
    i,o,e = client.exec_command(cmd, timeout=timeout)
    return o.read().decode(), e.read().decode()

# 1. Check table owner
print("=== Table info ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c '\\dt stations'")
print(o); (e and print('ERR:', e[:200]))

# 2. ALTER TABLE (as postgres superuser)
print("=== ALTER TABLE ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c 'ALTER TABLE stations ADD COLUMN IF NOT EXISTS gain_db REAL'")
print(o); (e and print('ERR:', e[:200]))

# 3. Grant ALL to br_admin so future operations work
print("=== GRANT ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c 'GRANT ALL ON stations TO br_admin'")
print(o); (e and print('ERR:', e[:200]))

# 4. Backfill gain_db for existing loudness_db data
print("=== Backfill gain_db ===")
# Use single quotes to avoid escaping issues with -13.0
o,e = run(
    "sudo -u postgres psql -d radiobreeze -c "
    "\"UPDATE stations SET gain_db = ROUND(CAST(-13.0 - loudness_db AS REAL), 1), updated_at = NOW() "
    "WHERE loudness_db IS NOT NULL AND gain_db IS NULL\""
)
print(o); (e and print('ERR:', e[:200]))

# 5. Stats
print("=== Stats ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c 'SELECT count(*) as total, count(loudness_db) as with_loudness, count(gain_db) as with_gain FROM stations'")
print(o); (e and print('ERR:', e[:200]))

client.close()
print("DONE")
