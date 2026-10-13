import paramiko
import os

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect('43.159.51.5', username='ubuntu', key_filename='C:/Users/phili/.ssh/tencent-vpn')

sftp = client.open_sftp()
apk_file = '寰宇听风-3.33.0.apk'
local_path = f'D:/Working/Claw/radio-pwa/android/app/build/outputs/apk/release/{apk_file}'
remote_path = f'/var/www/breezeradio/{apk_file}'

print(f'上传 {apk_file} ...')
sftp.put(local_path, remote_path)
print(f'[OK] 已上传到 {remote_path}')
sftp.close()
client.close()
print(f'[OK] APK 文件已同步到 https://breezeradio.com.cn/{apk_file}')
