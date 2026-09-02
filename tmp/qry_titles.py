# -*- coding: utf-8 -*-
"""查 user_page_views 中 page_url/page_title 实际样本, 佐证能否显示页面名称"""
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


print("== user_page_views 最近 20 条 (page_url | page_title) ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT page_url, COALESCE(NULLIF(page_title,''),'(empty)') FROM user_page_views ORDER BY id DESC LIMIT 20\"") or "(empty)")

print("\n== 按 page_url 分组的常见 title (最新一条) ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT DISTINCT ON (page_url) page_url, page_title FROM user_page_views ORDER BY page_url, id DESC LIMIT 15\"") or "(empty)")

print("\n== 各 page_url 计数 ==")
print(run("sudo -u postgres psql -d radiobreeze -Atc "
          "\"SELECT page_url, COUNT(*) FROM user_page_views GROUP BY page_url ORDER BY COUNT(*) DESC LIMIT 10\"") or "(empty)")

ssh.close()
