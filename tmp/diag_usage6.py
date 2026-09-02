#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断6：端到端上报验证(修复格式bug)"""
import os
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import subprocess, sys, json
sys.path.insert(0, "/var/www/breezeradio/server")
from db_config import get_conn

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=40)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

print("=== 1. 模拟真实浏览器上报 page-view + event (走完整 https 链路) ===")
ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36"
pv = json.dumps({"device_id": "e2e-test-device", "page_url": "/e2e-check", "page_title": "E2E", "duration_seconds": 42, "browser": "Chrome", "ua": ua})
ev = json.dumps({"device_id": "e2e-test-device", "feature": "e2e_check", "target_id": "test", "meta": "{}", "browser": "Chrome", "ua": ua})

pv_file = "/tmp/pv.json"; ev_file = "/tmp/ev.json"
import io
with open(pv_file, "w") as f: f.write(pv)
with open(ev_file, "w") as f: f.write(ev)
print(run("curl -sk -X POST https://breezeradio.com.cn/api/v2/usage/page-view -H 'Content-Type: application/json' --data-binary @%s" % pv_file))
print(run("curl -sk -X POST https://breezeradio.com.cn/api/v2/usage/event -H 'Content-Type: application/json' --data-binary @%s" % ev_file))

conn = get_conn()
cur = conn.cursor()
cur.execute("SELECT id, page_url, duration_seconds, browser, created_at FROM user_page_views WHERE device_id='e2e-test-device'")
print("page_view 入库:", cur.fetchall())
cur.execute("SELECT id, feature, target_id, created_at FROM user_feature_events WHERE device_id='e2e-test-device'")
print("feature_event 入库:", cur.fetchall())
cur.execute("DELETE FROM user_page_views WHERE device_id='e2e-test-device'")
cur.execute("DELETE FROM user_feature_events WHERE device_id='e2e-test-device'")
conn.commit()
print("测试数据已清理")
conn.close()

print("\n=== 2. 现存全部埋点行 ===")
conn = get_conn()
cur = conn.cursor()
cur.execute("SELECT id, page_url, page_title, duration_seconds, browser, created_at FROM user_page_views ORDER BY id")
for r in cur.fetchall():
    print(r)
conn.close()
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote6.py"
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
