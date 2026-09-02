# -*- coding: utf-8 -*-
"""查 user_feature_events 已有 feature 分布与 page_view 路径分布, 佐证埋点现状"""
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
    so = o.read().decode("utf-8", errors="replace")
    return so.strip()


print("== user_feature_events 按 feature 计数 ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT COALESCE(feature,'(null)'), COUNT(*) FROM user_feature_events GROUP BY feature ORDER BY COUNT(*) DESC\"") or "(empty)")

print("\n== 最近 15 条 feature 事件 (feature|target_id|created_at) ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT feature, COALESCE(target_id,'-'), created_at FROM user_feature_events ORDER BY id DESC LIMIT 15\"") or "(empty)")

print("\n== user_page_views 按 page_url 计数 ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT page_url, COUNT(*), COALESCE(NULLIF(MAX(page_title),''),'-') FROM user_page_views GROUP BY page_url ORDER BY COUNT(*) DESC\"") or "(empty)")

ssh.close()
