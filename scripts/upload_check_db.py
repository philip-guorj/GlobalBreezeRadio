"""上传并执行 check_history_db.py 到服务器"""
import paramiko
import os

script_path = os.path.join(os.path.dirname(__file__), 'check_history_db.py')

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect('breezeradio.com.cn', username='ubuntu')

sftp = ssh.open_sftp()
sftp.put(script_path, '/home/ubuntu/check_history_db.py')
sftp.close()

stdin, stdout, stderr = ssh.exec_command('python3 /home/ubuntu/check_history_db.py')
print(stdout.read().decode())
err = stderr.read().decode()
if err:
    print('STDERR:', err)

ssh.close()
