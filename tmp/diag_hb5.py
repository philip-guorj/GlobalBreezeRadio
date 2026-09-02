# -*- coding: utf-8 -*-
"""读处理 globalbreezeradio.com 的 conf, 找 301 规则; 本地无跟随探测 301 Location"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)


def run(cmd):
    _, o, e = ssh.exec_command(cmd, timeout=60)
    return (o.read().decode("utf-8", errors="replace") + e.read().decode("utf-8", errors="replace")).strip()


print("== 各 enabled conf 的 server_name 总览 ==")
print(run("for f in /etc/nginx/sites-enabled/*; do echo \"-- $f\"; grep -n 'server_name\\|listen' \"$f\" | head -6; done"))

print("\n== breezeradio.bak 中 globalbreezeradio.com 相关块 ==")
print(run("grep -n 'server_name\\|listen\\|return\\|proxy_pass http://127.0.0.1:8100\\|location /api/' /etc/nginx/sites-enabled/breezeradio.bak | head -50"))

print("\n== default(未命名 server) 或 http->https 301 规则 ==")
print(run("grep -rn 'return 301' /etc/nginx/sites-enabled/ | grep -v '#' | head -20"))

ssh.close()
