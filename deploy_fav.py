import paramiko, os, sys
sys.path.insert(0, 'D:\\Working\\Claw\\radio-pwa')
from dotenv import load_dotenv
load_dotenv()
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'), key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=30)
sftp = ssh.open_sftp()
sftp.put(r'D:\Working\Claw\radio-pwa\www\favicon.ico', '/var/www/breezeradio/favicon.ico')
print("✅ favicon.ico 已上传")
sftp.close()
ssh.close()
