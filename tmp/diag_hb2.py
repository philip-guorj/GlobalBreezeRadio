# -*- coding: utf-8 -*-
"""查服务器实际 nginx 配置中 heartbeat/usage 相关规则与站点分发"""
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


print("== nginx conf 文件清单 ==")
print(run("ls /etc/nginx/sites-enabled/ && grep -rl 'server_name' /etc/nginx/ | head"))

print("\n== 全部 conf 中含 heartbeat 的行 ==")
print(run("grep -rn 'heartbeat' /etc/nginx/ || echo '(none)'"))

print("\n== conf 中含 usage 的行 ==")
print(run("grep -rn 'usage' /etc/nginx/ || echo '(none)'"))

print("\n== /api/ location 定义(上下文6行) ==")
print(run("grep -rn -A6 -B2 'location /api/' /etc/nginx/ | head -60"))

print("\n== 有无 return 405 / limit_except ==")
print(run("grep -rn '405\\|limit_except\\|if ($request_method' /etc/nginx/ | grep -v '# ' | head || echo '(none)'"))

print("\n== globalbreezeradio.com 分发到哪个 server conf ==")
print(run("grep -rln 'server_name.*globalbreezeradio.com' /etc/nginx/"))

ssh.close()
