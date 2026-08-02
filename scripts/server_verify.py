import sys, os, json
sys.path.insert(0, r'D:\Working\Claw\radio-pwa\scripts')
from scripts.ssh_client import get_ssh_client

c = get_ssh_client()
sftp = c.open_sftp()

with sftp.open('/var/www/breezeradio/app-version.json', 'r') as f:
    sv = json.loads(f.read().decode('utf-8'))
print('Server version:', sv['versionName'], '(code=', sv['versionCode'], ')')
apk_stat = sftp.stat('/var/www/breezeradio/breezeradio.apk')
print('APK size:', apk_stat.st_size / 1024 / 1024, 'MB')
cs_stat = sftp.stat('/var/www/breezeradio/cache-system.js')
print('cache-system.js:', cs_stat.st_size, 'bytes')

sftp.close()
c.close()
print('\n✅ All server files verified')
