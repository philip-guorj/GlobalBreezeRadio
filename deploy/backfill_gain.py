#!/usr/bin/env python3
"""使用 postgres 超级用户回填 gain_db (修复 ROUND 类型问题)"""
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

# Write SQL file on server first, then execute it (avoids all quoting issues)
print("=== Write SQL file on server ===")
sql = (
    "UPDATE stations SET gain_db = ROUND(CAST(-13.0 - loudness_db AS NUMERIC), 1)::real, "
    "updated_at = NOW() WHERE loudness_db IS NOT NULL AND gain_db IS NULL;"
)
# Use heredoc to avoid quoting issues
stdin, stdout, stderr = client.exec_command('cat > /tmp/backfill_gain.sql')
stdin.write(sql + '\n')
stdin.flush()
stdin.close()
o = stdout.read().decode()
e = stderr.read().decode()
print('File written')

print("=== Execute backfill ===")
o,e = run('sudo -u postgres psql -d radiobreeze -f /tmp/backfill_gain.sql', timeout=30)
print(o)
if e and not e.startswith('could not change'): print('ERR:', e[:300])

print("=== Clean up SQL file ===")
run('rm /tmp/backfill_gain.sql')

print("=== Verify ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c 'SELECT count(*) as total, count(loudness_db) as with_loudness, count(gain_db) as with_gain FROM stations'")
print(o)

print("=== Samples ===")
o,e = run("sudo -u postgres psql -d radiobreeze -c \"SELECT name, loudness_db, gain_db FROM stations WHERE gain_db IS NOT NULL ORDER BY RANDOM() LIMIT 5\"")
print(o)

client.close()
print("DONE")
