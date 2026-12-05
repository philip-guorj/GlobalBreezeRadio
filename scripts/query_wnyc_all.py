#!/usr/bin/env python3
"""
查询所有 WNYC 电台的收听记录汇总
"""
import os
import sys
sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_db_password, get_ssh_client

PW = get_db_password()



def run_cmd(ssh, cmd, timeout=60):
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=timeout)
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    return output, error

def main():
    print('[INFO] 连接服务器...')
    ssh = get_ssh_client()
    print('[OK] 连接成功\n')
    
    # 1. 列出所有 WNYC 电台及其收听统计
    print('[INFO] 所有 WNYC 电台收听统计...')
    cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT s.id, s.station_uuid, s.name, COUNT(uh.id) as total_listens, COUNT(DISTINCT uh.user_id) as unique_users, COALESCE(SUM(uh.duration), 0) as total_duration FROM stations s LEFT JOIN user_history uh ON uh.station_id = s.id WHERE s.name ILIKE '%wnyc%' GROUP BY s.id, s.station_uuid, s.name ORDER BY total_listens DESC;\"" """
    output, error = run_cmd(ssh, cmd)
    print(output)
    if error:
        print(f'[ERROR] {error}')
    
    # 2. 重点查询 ID 32456 (WNYC-FM 93.9 New York Public Radio)
    print('\n[INFO] 重点查询 WNYC-FM 93.9 New York Public Radio (ID 32456)...')
    cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT uh.id, uh.user_id, uh.nickname, uh.played_at, uh.duration, uh.source, uh.ip_address, uh.device_id FROM user_history uh WHERE uh.station_id = 32456 ORDER BY uh.played_at DESC;\"" """
    output, error = run_cmd(ssh, cmd)
    print(output)
    if error:
        print(f'[ERROR] {error}')
    
    # 3. 用户详情
    print('\n[INFO] 收听用户详情...')
    cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT uh.user_id, u.username, u.email, COUNT(*) as listen_count, MIN(uh.played_at) as first_listen, MAX(uh.played_at) as last_listen FROM user_history uh LEFT JOIN users u ON u.id = uh.user_id WHERE uh.station_id = 32456 GROUP BY uh.user_id, u.username, u.email ORDER BY listen_count DESC;\"" """
    output, error = run_cmd(ssh, cmd)
    print(output)
    if error:
        print(f'[ERROR] {error}')
    
    # 关闭连接
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
