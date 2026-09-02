# -*- coding: utf-8 -*-
"""查看线上 app-version.json 与 www 是否含 P0 埋点"""
import os, paramiko

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
cmds = [
    "ls /var/www/breezeradio/web-updates/ 2>/dev/null | tail -8",
    "cat /var/www/breezeradio/web-updates/app-version.json 2>/dev/null",
    "grep -c 'trackBehavior' /var/www/breezeradio/www/js/user-behavior.js 2>/dev/null",
    "grep -c 'enter_cat_\\|trackPlay' /var/www/breezeradio/www/station-manager.js /var/www/breezeradio/www/modules/player-core.js 2>/dev/null",
    "ls /var/www/breezeradio/ 2>/dev/null",
]
for cmd in cmds:
    _, o, e = ssh.exec_command(cmd, timeout=30)
    print("$", cmd)
    print(o.read().decode("utf-8", errors="replace"))
    err = e.read().decode("utf-8", errors="replace").strip()
    if err: print("ERR:", err)
ssh.close()
