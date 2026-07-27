import sys,os,json,tempfile
sys.path.insert(0, r'D:\Working\Claw\radio-pwa')
from scripts.ssh_client import get_ssh_client

root = r'D:\Working\Claw\radio-pwa'
c = get_ssh_client()
sftp = c.open_sftp()

# 1. Upload www files
for f in ['index.html', 'station-manager.js']:
    src = os.path.join(root, 'www', f)
    dst = '/var/www/breezeradio/' + f
    sftp.put(src, dst)
    sz = os.path.getsize(src) / 1024
    print(f'{f}: {sz:.0f} KB -> OK')

# 2. Upload APK
apk_src = os.path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', '寰宇听风-5.6.3.apk')
apk_dst = '/var/www/breezeradio/breezeradio.apk'
sftp.put(apk_src, apk_dst)
apk_sz = os.path.getsize(apk_src) / 1024 / 1024
local_sz = os.path.getsize(apk_src)
print(f'APK: {apk_sz:.2f} MB -> OK')

# 3. Verify size
remote_stat = sftp.stat(apk_dst)
if remote_stat.st_size == local_sz:
    print(f'  Size match: {local_sz} bytes')
else:
    print(f'  Size MISMATCH: local={local_sz}, remote={remote_stat.st_size}')

# 4. Update app-version.json
ver = {
    'versionCode': 624,
    'versionName': '5.6.3',
    'apkUrl': '/breezeradio.apk?v=624',
    'apkSize': local_sz
}
tmp = tempfile.NamedTemporaryFile(mode='w', suffix='.json', delete=False, encoding='utf-8')
json.dump(ver, tmp, separators=(',', ':'))
tmp.close()
sftp.put(tmp.name, '/var/www/breezeradio/app-version.json')
os.unlink(tmp.name)
print(f'app-version.json: v{ver["versionName"]} (code={ver["versionCode"]})')

sftp.close()
c.close()
print('\nAll done')
