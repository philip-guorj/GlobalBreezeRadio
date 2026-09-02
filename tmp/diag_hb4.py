# -*- coding: utf-8 -*-
"""读生效 nginx conf + 访问日志, 定位 heartbeat 请求分发"""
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


print("== 1) sites-enabled/breezeradio 的 server 块与 return 301 ==")
print(run("grep -n 'listen\\|server_name\\|return\\|location /api/\\|proxy_pass http://127.0.0.1:8100' /etc/nginx/sites-enabled/breezeradio | head -40"))

print("\n== 2) sites-enabled/admin 的 server 块 ==")
print(run("grep -n 'listen\\|server_name\\|location /api/\\|proxy_pass' /etc/nginx/sites-enabled/admin | head -30"))

print("\n== 3) 最近 heartbeat 请求的 access 日志(任意日志文件最后200行里搜) ==")
print(run("for f in /var/log/nginx/*.log /var/log/nginx/*/*.log; do [ -f \"$f\" ] && echo \"-- $f\" && grep -h 'usage/heartbeat' \"$f\" | tail -3; done 2>/dev/null | tail -30"))

print("\n== 4) br-api 最近心跳相关日志 (journald) ==")
print(run("sudo journalctl -u br-api -n 300 --no-pager | grep -i 'heartbeat\\|405' | tail -10 || echo '(no match)'"))

ssh.close()
