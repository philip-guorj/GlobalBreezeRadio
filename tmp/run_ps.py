# -*- coding: utf-8 -*-
"""查询线上 br 服务运行路径与模板目录"""
import os, paramiko

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
cmds = [
    'ps aux | grep -E "admin_server|api_server|uvicorn|gunicorn" | grep -v grep',
    'systemctl list-units --type=service | grep -iE "br|radio|admin"',
]
for cmd in cmds:
    _, o, e = ssh.exec_command(cmd, timeout=30)
    print("$", cmd)
    print(o.read().decode("utf-8", errors="replace"))
    err = e.read().decode("utf-8", errors="replace").strip()
    if err: print("ERR:", err)
ssh.close()
