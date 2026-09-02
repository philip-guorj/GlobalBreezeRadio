#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断5：端到端验证上报链路 + 真实用户是否已加载埋点"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import subprocess, sys, json, datetime
sys.path.insert(0, "/var/www/breezeradio/server")
from db_config import get_conn

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=40)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

print("=== 1. 真实用户是否已 GET 新版 user-behavior.js (最近日志) ===")
print(run("grep -h 'user-behavior' /var/log/nginx/access.log /var/log/nginx/access.log.1 2>/dev/null | tail -8 | awk '{print $1, $4, $7, $9}'"))

print("\n=== 2. 今天 22:52 后访问首页 / 的去重 IP 数 ===")
print(run("grep -h '22:5[2-9]:\\|23:' /var/log/nginx/access.log 2>/dev/null | grep 'GET / HTTP' | awk '{print $1}' | sort -u | wc -l"))
print(run("grep -h '22:5[2-9]:\\|23:' /var/log/nginx/access.log 2>/dev/null | grep 'GET / HTTP' | tail -5 | awk '{print $1, $4, $7}'"))

print("\n=== 3. nginx /api/ 转发配置 ===")
print(run("sed -n '117,128p' /etc/nginx/sites-enabled/breezeradio"))

print("\n=== 4. 端到端: 模拟一次页面停留上报 + 一次功能事件 ===")
# 用服务器本机 https 走完整 nginx 链路 (与真实浏览器一致)
ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
pv = json.dumps({"device_id": "e2e-test-device", "page_url": "/e2e-check", "page_title": "E2E", "duration_seconds": 42, "browser": "Chrome", "ua": ua})
ev = json.dumps({"device_id": "e2e-test-device", "feature": "e2e_check", "target_id": "test", "meta": "{}", "browser": "Chrome", "ua": ua})
cmd1 = "curl -sk -o /dev/null -w 'page-view HTTP %{http_code}\\n' -X POST https://breezeradio.com.cn/api/v2/usage/page-view -H 'Content-Type: application/json' -d %s" % ("'" + pv.replace("'", "\\'") + "'")
cmd2 = "curl -sk -o /dev/null -w 'event HTTP %{http_code}\\n' -X POST https://breezeradio.com.cn/api/v2/usage/event -H 'Content-Type: application/json' -d %s" % ("'" + ev.replace("'", "\\'") + "'")
print(run(cmd1))
print(run(cmd2))

conn = get_conn()
cur = conn.cursor()
cur.execute("SELECT id, page_url, duration_seconds, browser, created_at FROM user_page_views WHERE device_id='e2e-test-device'")
rows = cur.fetchall()
print("入库 page_view 行:", rows)
cur.execute("SELECT id, feature, target_id, created_at FROM user_feature_events WHERE device_id='e2e-test-device'")
rows = cur.fetchall()
print("入库 feature_event 行:", rows)
# 清理测试数据，避免污染统计
cur.execute("DELETE FROM user_page_views WHERE device_id='e2e-test-device'")
cur.execute("DELETE FROM user_feature_events WHERE device_id='e2e-test-device'")
conn.commit()
print("测试数据已清理")
conn.close()

print("\n=== 5. 现存全部真实埋点行(应仅剩之前2条测试) ===")
conn = get_conn()
cur = conn.cursor()
cur.execute("SELECT id, page_url, duration_seconds, browser, created_at FROM user_page_views ORDER BY id")
for r in cur.fetchall():
    print(r)
conn.close()
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote5.py"
with sftp.open(remote_path, "w") as f:
    f.write(REMOTE_SCRIPT)
sftp.close()

stdin, stdout, stderr = ssh.exec_command("python3 " + remote_path, timeout=120)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("[STDERR]", err[:2000])
ssh.close()
