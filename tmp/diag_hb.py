# -*- coding: utf-8 -*-
"""诊断 heartbeat 405：1) 服务器文件是否含端点 2) 绕过 nginx 直连 br-api 行为"""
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


print("== 1) br-api 运行文件与端点存在性 ==")
print(run("cat /etc/systemd/system/br-api.service | grep -E 'ExecStart|Environment=BR_DB|WorkingDirectory' "))
print("grep heartbeat in /home/ubuntu/api_server.py:")
print(run("grep -n 'usage/heartbeat' /home/ubuntu/api_server.py"))

print("\n== 2) 绕过 nginx 直连 127.0.0.1:8100 ==")
print(run("curl -s -o /tmp/hb_out.txt -w 'HTTP:%{http_code}' -X POST http://127.0.0.1:8100/api/v2/usage/heartbeat "
          "-H 'Content-Type: application/json' -d '{\"session_id\":\"hb-test-x\",\"user_id\":\"\",\"device_id\":\"d\","
          "\"page_url\":\"/\",\"browser\":\"Chrome\",\"ua\":\"t\"}' && echo && cat /tmp/hb_out.txt"))

print("\n== 3) 对照: page-view 端点(已知工作) 直连 ==")
print(run("curl -s -o /tmp/pv_out.txt -w 'HTTP:%{http_code}' -X POST http://127.0.0.1:8100/api/v2/usage/page-view "
          "-H 'Content-Type: application/json' -d '{\"session_id\":\"x\",\"user_id\":\"\",\"device_id\":\"d\","
          "\"page_url\":\"/\",\"browser\":\"Chrome\",\"ua\":\"t\",\"duration_s\":1}' && echo && cat /tmp/pv_out.txt | head -c 300"))

ssh.close()
