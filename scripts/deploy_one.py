import paramiko, os

s = paramiko.SSHClient()
s.set_missing_host_key_policy(paramiko.AutoAddPolicy())
s.connect('breezeradio.com.cn', username='ubuntu', key_filename=os.path.expanduser('C:\\Users\\phili\\.ssh\\tencent-vpn'))
f = s.open_sftp()
f.put('www/station-manager.js', '/var/www/breezeradio/station-manager.js')
f.close()
s.close()
print('Uploaded')
