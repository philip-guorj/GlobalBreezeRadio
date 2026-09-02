# -*- coding: utf-8 -*-
"""查 diag_curl 事件是否入库 + feature_events 总数"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)


def run(cmd):
    _, o, e = ssh.exec_command(cmd, timeout=40)
    return o.read().decode("utf-8", errors="replace").strip()


print("== feature 总数与最近 5 条 ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT COUNT(*) FROM user_feature_events\"") or "(empty)")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT feature, device_id, created_at FROM user_feature_events ORDER BY id DESC LIMIT 5\"") or "(empty)")
print("\n== page_view 最近 5 条 ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT page_url, device_id, created_at FROM user_page_views ORDER BY id DESC LIMIT 5\"") or "(empty)")
ssh.close()
