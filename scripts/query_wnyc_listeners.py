#!/usr/bin/env python3
"""
查询 WNYC-FM 93.9 New York 的收听用户记录
"""
import os
import sys
sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_db_password, get_ssh_client

PW = get_db_password()



def run_cmd(ssh, cmd, timeout=60):
    """执行命令并返回输出"""
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=timeout)
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    return output, error

def main():
    print('[INFO] 连接服务器...')
    ssh = get_ssh_client()
    print('[OK] 连接成功\n')
    
    # 1. 查找 WNYC-FM 电台信息
    print('[INFO] 查找 WNYC-FM 93.9 New York 电台信息...')
    cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT id, station_uuid, name FROM stations WHERE name ILIKE '%wnyc%' LIMIT 5;\"" """
    output, error = run_cmd(ssh, cmd)
    print(output)
    
    # 提取 ID 和 UUID
    station_id = None
    station_uuid = None
    
    for line in output.split('\n'):
        if 'WNYC' in line and '|' in line:
            parts = [p.strip() for p in line.split('|')]
            if len(parts) >= 3:
                station_id = int(parts[0]) if parts[0].isdigit() else None
                station_uuid = parts[2] if parts[2] != '' else None
                break
    
    if station_id:
        print(f'\n[INFO] 找到电台 ID: {station_id}, UUID: {station_uuid}')
        
        # 2. 查询最近 50 条收听记录
        print('\n[INFO] 查询最近 50 条收听记录...')
        cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT uh.id, uh.user_id, uh.nickname, uh.played_at, uh.duration, uh.source, uh.device_id FROM user_history uh WHERE uh.station_id = {station_id} ORDER BY uh.played_at DESC LIMIT 50;\"" """
        output, error = run_cmd(ssh, cmd)
        print(output)
        if error:
            print(f'[ERROR] {error}')
        
        # 3. 统计用户分布
        print('\n[INFO] 统计用户分布...')
        cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT uh.user_id, uh.nickname, COUNT(*) as listen_count, MIN(uh.played_at) as first_listen, MAX(uh.played_at) as last_listen FROM user_history uh WHERE uh.station_id = {station_id} GROUP BY uh.user_id, uh.nickname ORDER BY listen_count DESC;\"" """
        output, error = run_cmd(ssh, cmd)
        print(output)
        if error:
            print(f'[ERROR] {error}')
        
        # 4. 总收听次数和时长
        print('\n[INFO] 总收听统计...')
        cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT COUNT(*) as total_listens, COALESCE(SUM(duration), 0) as total_duration_seconds, COUNT(DISTINCT user_id) as unique_users FROM user_history WHERE station_id = {station_id};\"" """
        output, error = run_cmd(ssh, cmd)
        print(output)
        if error:
            print(f'[ERROR] {error}')
    
    else:
        print('\n[WARN] 未找到 WNYC-FM 电台')
        # 尝试列出所有包含 NY 的电台
        print('\n[INFO] 列出所有包含 NY 的电台...')
        cmd = rf"""bash -c "PGPASSWORD={PW} psql -h localhost -U br_admin -d radiobreeze -c \"SELECT id, station_uuid, name FROM stations WHERE name ILIKE '%ny%' AND countrycode = 'US' LIMIT 20;\"" """
        output, error = run_cmd(ssh, cmd)
        print(output)
    
    # 关闭连接
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
