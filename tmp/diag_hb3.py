# -*- coding: utf-8 -*-
"""定位 heartbeat 405: 带不同 Host 头走本机 nginx 测试 + 查 admin/备份站点 conf"""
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


JSON = '{\\"session_id\\":\\"hb-test-z\\",\\"user_id\\":\\"\\",\\"device_id\\":\\"d\\",\\"page_url\\":\\"/\\",\\"browser\\":\\"Chrome\\",\\"ua\\":\\"t\\"}'

print("== A) 走本机 nginx + Host: globalbreezeradio.com ==")
print(run("curl -sk -o /tmp/a.txt -w 'HTTP:%{http_code}\\n' -X POST https://127.0.0.1/api/v2/usage/heartbeat "
          f"-H 'Host: globalbreezeradio.com' -H 'Content-Type: application/json' -d '{JSON}'; cat /tmp/a.txt"))

print("\n== B) 走本机 nginx + Host: admin.globalbreezeradio.com ==")
print(run("curl -sk -o /tmp/b.txt -w 'HTTP:%{http_code}\\n' -X POST https://127.0.0.1/api/v2/usage/heartbeat "
          f"-H 'Host: admin.globalbreezeradio.com' -H 'Content-Type: application/json' -d '{JSON}'; cat /tmp/b.txt"))

print("\n== C) 直连 br-api 8100 (对照, 预期 200) ==")
print(run("curl -s -o /tmp/c.txt -w 'HTTP:%{http_code}\\n' -X POST http://127.0.0.1:8100/api/v2/usage/heartbeat "
          f"-H 'Content-Type: application/json' -d '{JSON}'; cat /tmp/c.txt"))

print("\n== D) sites-enabled 链接指向 + 主站实际生效 conf ==")
print(run("ls -la /etc/nginx/sites-enabled/ | grep breezeradio"))
print(run("nginx -T 2>/dev/null | grep -n 'server_name globalbreezeradio.com' | head"))
print(run("nginx -T 2>/dev/null | grep -n -A4 'server_name globalbreezeradio.com' | head -40"))

ssh.close()
