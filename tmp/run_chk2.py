# -*- coding: utf-8 -*-
"""确认顶层站点版本、P0 埋点是否在线"""
import os, paramiko

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
cmds = [
    "cat /var/www/breezeradio/app-version.json",
    "grep -c 'trackPlay' /var/www/breezeradio/modules/player-core.js; grep -c 'enter_cat_' /var/www/breezeradio/station-manager.js; grep -c 'enter_' /var/www/breezeradio/page-router.js",
    "grep -c 'getOrCreateDeviceId' /var/www/breezeradio/user-auth.js",
    "grep -rn 'web-692' /var/www/breezeradio/app-version.json /var/www/breezeradio/js/settings.js 2>/dev/null | head -3",
]
for cmd in cmds:
    _, o, e = ssh.exec_command(cmd, timeout=30)
    print("$", cmd)
    print(o.read().decode("utf-8", errors="replace"))
    err = e.read().decode("utf-8", errors="replace").strip()
    if err: print("ERR:", err)
ssh.close()
