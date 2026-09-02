# -*- coding: utf-8 -*-
"""对比本地与 /var/www/breezeradio/server 下的 admin 文件"""
import os, paramiko

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
cmds = [
    "md5sum /var/www/breezeradio/server/admin_server.py /var/www/breezeradio/server/admin_templates/usage.html",
    "ls -la /var/www/breezeradio/server/ | grep -E 'admin|api'",
    "systemctl status br-admin --no-pager -l | head -12",
]
for cmd in cmds:
    _, o, e = ssh.exec_command(cmd, timeout=30)
    print("$", cmd)
    print(o.read().decode("utf-8", errors="replace"))
    err = e.read().decode("utf-8", errors="replace").strip()
    if err: print("ERR:", err)
ssh.close()
