import paramiko
import sys
import os

sys.path.insert(0, 'D:\\Working\\Claw\\radio-pwa')
from dotenv import load_dotenv
load_dotenv()

server = os.getenv('BR_SSH_SERVER', '43.159.51.5')
user = os.getenv('BR_SSH_USER', 'ubuntu')
password = os.getenv('BR_SSH_PASSWORD', '')

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())

try:
    print(f"连接 {user}@{server}...")
    ssh.connect(server, username=user, key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), timeout=30)
    sftp = ssh.open_sftp()
    
    # 上传 station-manager.js
    local6 = r'D:\Working\Claw\radio-pwa\www\station-manager.js'
    remote6 = '/var/www/breezeradio/station-manager.js'
    sftp.put(local6, remote6)
    print("✅ station-manager.js 已上传")
    
    # 上传 recording-manager.js
    local = r'D:\Working\Claw\radio-pwa\www\recording-manager.js'
    remote = '/var/www/breezeradio/recording-manager.js'
    sftp.put(local, remote)
    print("✅ recording-manager.js 已上传")
    
    # 上传 station-renderer.js
    local4 = r'D:\Working\Claw\radio-pwa\www\station-renderer.js'
    remote4 = '/var/www/breezeradio/station-renderer.js'
    sftp.put(local4, remote4)
    print("✅ station-renderer.js 已上传")
    
    # 上传 station-favorites.js
    local7 = r'D:\Working\Claw\radio-pwa\www\station-favorites.js'
    remote7 = '/var/www/breezeradio/station-favorites.js'
    sftp.put(local7, remote7)
    print("✅ station-favorites.js 已上传")
    
    # 上传 styles.css
    local5 = r'D:\Working\Claw\radio-pwa\www\styles.css'
    remote5 = '/var/www/breezeradio/styles.css'
    sftp.put(local5, remote5)
    print("✅ styles.css 已上传")
    
    # 上传 cache-system.js
    local3 = r'D:\Working\Claw\radio-pwa\www\cache-system.js'
    remote3 = '/var/www/breezeradio/cache-system.js'
    sftp.put(local3, remote3)
    print("✅ cache-system.js 已上传")
    
    # 也上传 index.html（版本号和SW更新）
    local2 = r'D:\Working\Claw\radio-pwa\www\index.html'
    remote2 = '/var/www/breezeradio/index.html'
    sftp.put(local2, remote2)
    print("✅ index.html 已上传")
    
    # 验证
    stdin, stdout, stderr = ssh.exec_command('ls -lh /var/www/breezeradio/recording-manager.js /var/www/breezeradio/index.html')
    print(stdout.read().decode())
    
    sftp.close()
    print("✅ 上传完成")
    
except Exception as e:
    print(f"❌ 失败: {e}")
finally:
    ssh.close()
