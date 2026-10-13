#!/usr/bin/env python3
"""上传脚本到服务器并执行"""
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
    
    # 使用 SFTP 上传脚本
    print('[INFO] 上传脚本...')
    sftp = ssh.open_sftp()
    sftp.put('scripts/check_global_ranking.py', '/tmp/check_global_ranking.py')
    sftp.close()
    
    # 执行脚本
    print('[INFO] 执行脚本...')
    stdin, stdout, stderr = ssh.exec_command('python3 /tmp/check_global_ranking.py', timeout=60)
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    
    if output:
        print(output)
    if error and 'Traceback' in error:
        print('[ERROR] {}'.format(error))
    
    # 清理
    ssh.exec_command('rm -f /tmp/check_global_ranking.py')
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
