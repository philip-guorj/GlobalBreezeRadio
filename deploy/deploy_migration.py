#!/usr/bin/env python3
"""部署响度标准化 — 上传文件 + 运行迁移 + 重启服务"""

import os, sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from dotenv import load_dotenv
load_dotenv()

import paramiko

SERVER = os.getenv('BR_SSH_SERVER')
USER = os.getenv('BR_SSH_USER')
PASSWORD = os.getenv('BR_SSH_PASSWORD')

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
print('Connecting...')
client.connect(SERVER, username=USER, key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), timeout=15,
               allow_agent=False, look_for_keys=False)

def run_cmd(cmd, timeout=30):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode('utf-8', errors='replace')
    err = stderr.read().decode('utf-8', errors='replace')
    return out, err

# Step 1: Check if gain_db column exists
print('=== Check gain_db column ===')
out, err = run_cmd(
    "cd /home/ubuntu && python3 -c "
    '"from db_config import get_conn; '
    "conn=get_conn(); cur=conn.cursor(); "
    "cur.execute('SELECT column_name FROM information_schema.columns WHERE table_name=%%s AND column_name=%%s', ('stations','gain_db')); "
    "r=cur.fetchone(); "
    "print('exists:', r[0] if r else 'NO'); "
    "conn.close()\""
)
print(out)
if err: print('STDERR:', err[-300:])

# Step 2: Run migration
print('\n=== Run migration ===')
out, err = run_cmd('cd /home/ubuntu && python3 -u migrate_add_gain.py 2>&1', timeout=60)
print(out)
if err: print('STDERR:', err[-300:])

# Step 3: Check stats
print('\n=== Final stats ===')
out, err = run_cmd(
    "cd /home/ubuntu && python3 -c "
    '"from db_config import get_conn; '
    "conn=get_conn(); cur=conn.cursor(); "
    "cur.execute('SELECT count(*) FROM stations WHERE gain_db IS NOT NULL'); "
    "ng=cur.fetchone()[0]; "
    "cur.execute('SELECT count(*) FROM stations'); "
    "tot=cur.fetchone()[0]; "
    "cur.execute('SELECT count(*) FROM stations WHERE loudness_db IS NOT NULL'); "
    "nl=cur.fetchone()[0]; "
    "print(f'Total: {tot}, With loudness: {nl}, With gain: {ng}'); "
    "conn.close()\""
)
print(out)
if err: print('STDERR:', err[-300:])

client.close()
print('DONE')
