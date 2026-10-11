#!/usr/bin/env python3
"""部署 geo_lat/geo_long 支持 — 迁移数据库 + 上传更新文件"""

import os, sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from dotenv import load_dotenv
load_dotenv()

import paramiko

SERVER = os.getenv('BR_SSH_SERVER')
USER = os.getenv('BR_SSH_USER')
PASSWORD = os.getenv('BR_SSH_PASSWORD')
REMOTE_DIR = '/home/ubuntu'

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
print('Connecting...')
client.connect(SERVER, username=USER, password=PASSWORD, timeout=15,
               allow_agent=False, look_for_keys=False)

def run_cmd(cmd, timeout=30):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode('utf-8', errors='replace')
    err = stderr.read().decode('utf-8', errors='replace')
    return out, err

# Step 1: ALTER TABLE as postgres superuser (add geo columns)
print('\n=== ALTER TABLE (add columns) ===')
out, err = run_cmd(
    "sudo -u postgres psql -d radiobreeze -c "
    '"ALTER TABLE stations ADD COLUMN IF NOT EXISTS geo_lat DOUBLE PRECISION; '
    'ALTER TABLE stations ADD COLUMN IF NOT EXISTS geo_long DOUBLE PRECISION"',
    timeout=15
)
print(out)
if err and not err.startswith('could not change'):
    print('ERR:', err[:300])

# Step 2: Grant ALL to br_admin
print('\n=== GRANT ===')
out, err = run_cmd(
    "sudo -u postgres psql -d radiobreeze -c 'GRANT ALL ON stations TO br_admin'",
    timeout=15
)
print(out)
if err and not err.startswith('could not change'):
    print('ERR:', err[:300])

# Step 3: Upload updated Python files
print('\n=== Upload files ===')
sftp = client.open_sftp()
local_dir = os.path.join(os.path.dirname(__file__), '..', 'server')
files_to_upload = ['migrate_add_geo.py', 'fetch_stations.py', 'api_server.py']
for fname in files_to_upload:
    local_path = os.path.normpath(os.path.join(local_dir, fname))
    remote_path = f'{REMOTE_DIR}/{fname}'
    sftp.put(local_path, remote_path)
    print(f'  ↑ {fname} → {remote_path}')
sftp.close()
print('  ✅ Upload complete')

# Step 4: Run migration (add columns + backfill from API)
print('\n=== Run geo migration (with backfill) ===')
out, err = run_cmd(
    f'cd {REMOTE_DIR} && python3 -u migrate_add_geo.py --backfill 2>&1',
    timeout=600  # backfill could take a while
)
print(out)
if err:
    print('STDERR:', err[-500:])

# Step 5: Stats
print('\n=== Final stats ===')
out, err = run_cmd(
    f'cd {REMOTE_DIR} && python3 -c '
    '"from db_config import get_conn; '
    'conn=get_conn(); cur=conn.cursor(); '
    'cur.execute(\'SELECT count(*) FROM stations WHERE geo_lat IS NOT NULL\'); '
    'ng=cur.fetchone()[0]; '
    'cur.execute(\'SELECT count(*) FROM stations\'); '
    'tot=cur.fetchone()[0]; '
    'print(f\'Total: {tot}, With geo: {ng} ({ng/tot*100:.1f}%)\'); '
    'conn.close()"'
)
print(out)
if err:
    print('ERR:', err[:200])

# Step 6: Restart API service
print('\n=== Restart API service ===')
out, err = run_cmd('sudo systemctl restart breezeradio-api 2>&1 || sudo supervisorctl restart breezeradio-api 2>&1', timeout=15)
print(out)
if err:
    print('ERR:', err[:200])

client.close()
print('\nDONE')
