#!/usr/bin/env python3
"""快速上传 user-auth.js 和 station-manager.js 到服务器"""
import paramiko, os, sys

HOST = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")
LOCAL_DIR = r"d:\Working\Claw\radio-pwa\www"
REMOTE_DIR = "/var/www/breezeradio"
FILES = ["user-auth.js", "station-manager.js"]

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username=USER, key_filename=KEY)

sftp = client.open_sftp()
for fname in FILES:
    local = os.path.join(LOCAL_DIR, fname)
    remote = "%s/%s" % (REMOTE_DIR, fname)
    local_size = os.path.getsize(local)
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    if local_size != remote_size:
        sys.exit("size mismatch: %s local %d != remote %d" % (fname, local_size, remote_size))
    print("[OK] %s (%d bytes)" % (fname, local_size))

sftp.close()
print("Done")
client.close()
