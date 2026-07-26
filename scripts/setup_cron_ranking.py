#!/usr/bin/env python3
"""配置服务器 crontab 每天自动生成排行榜"""
import sys
sys.stdout.reconfigure(encoding='utf-8')
import paramiko

SSH_HOST = '43.159.51.5'
SSH_PORT = 22
SSH_USER = 'ubuntu'
SSH_PASSWORD = 'gRj!0@0711'

def main():
    print('[INFO] 连接服务器...')
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(SSH_HOST, SSH_PORT, SSH_USER, SSH_PASSWORD, timeout=10)
    
    # 1. 查看当前 crontab
    print('[INFO] 查看当前 crontab...')
    stdin, stdout, stderr = ssh.exec_command('crontab -l', timeout=10)
    current_crontab = stdout.read().decode('utf-8').strip()
    
    # 检查是否已有 stations_top 任务
    has_task = False
    for line in current_crontab.split('\n'):
        if 'stations_top' in line or 'generate_stations_top' in line:
            has_task = True
            print('  已存在: {}'.format(line.strip()))
    
    if not has_task:
        # 2. 添加新任务（每天凌晨 1:30 执行）
        new_line = '# Daily 01:30 - Generate stations_top.js (TOP 50 by duration)\n30 1 * * * cd /var/www/breezeradio/server && PYTHONPATH=/var/www/breezeradio/server /usr/bin/python3 generate_stations_top.py /var/www/breezeradio >> /home/ubuntu/logs/br-stations-top.log 2>&1'
        
        updated_crontab = current_crontab + '\n' + new_line
        
        print('\n[INFO] 添加 crontab 任务...')
        stdin, stdout, stderr = ssh.exec_command('crontab -')
        stdin.write(updated_crontab)
        stdin.flush()
        exit_status = stdout.channel.recv_exit_status()
        
        if exit_status == 0:
            print('[OK] crontab 任务已添加')
        else:
            print('[FAIL] crontab 更新失败')
            ssh.close()
            return
    else:
        print('\n[OK] crontab 任务已存在，无需添加')
    
    # 3. 验证
    print('\n[INFO] 验证 crontab...')
    stdin, stdout, stderr = ssh.exec_command('crontab -l | grep stations_top')
    output = stdout.read().decode('utf-8').strip()
    if output:
        print('  {}'.format(output))
    
    # 4. 测试运行一次
    print('\n[INFO] 测试运行生成脚本...')
    stdin, stdout, stderr = ssh.exec_command(
        'cd /var/www/breezeradio/server && PYTHONPATH=/var/www/breezeradio/server /usr/bin/python3 generate_stations_top.py /var/www/breezeradio',
        timeout=60
    )
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    
    if output:
        print('  {}'.format(output))
    if error and 'Traceback' in error:
        print('  [ERROR] {}'.format(error))
    
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
