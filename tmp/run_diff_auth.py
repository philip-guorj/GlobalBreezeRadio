# -*- coding: utf-8 -*-
"""下载线上 user-auth.js 与本地 diff;并查看其 getOrCreateDeviceId 相关行"""
import os, paramiko, difflib, io, sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
LOCAL = r"d:\Working\Claw\radio-pwa\www\user-auth.js"
REMOTE = "/var/www/breezeradio/user-auth.js"
TMP = r"d:\Working\Claw\radio-pwa\tmp\_remote_user_auth.js"

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
sftp = ssh.open_sftp()
sftp.get(REMOTE, TMP)
_, o, _ = ssh.exec_command(f"grep -n 'getOrCreateDeviceId\\|window.getDeviceId' /var/www/breezeradio/user-auth.js | head -10")
print("线上 getOrCreateDeviceId 出现行:")
print(o.read().decode("utf-8", errors="replace"))
sftp.close()
ssh.close()

a = open(LOCAL, encoding="utf-8").read().splitlines()
b = open(TMP, encoding="utf-8").read().splitlines()
print(f"本地 {len(a)} 行 vs 线上 {len(b)} 行")
sm = difflib.SequenceMatcher(None, a, b)
ops = [x for x in sm.get_opcodes() if x[0] != "equal"]
print(f"差异块 {len(ops)} 处")
for tag, i1, i2, j1, j2 in ops[:30]:
    print(f"--- [{tag}] 本地{i1}:{i2} vs 线上{j1}:{j2}")
    for line in a[i1:i2][:5]: print("  本地- | " + line[:140])
    for line in b[j1:j2][:5]: print("  线上+ | " + line[:140])
