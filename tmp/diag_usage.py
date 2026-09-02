#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断 /admin/usage 页面数据链路：服务进程、路由存在性、模板、库表数据、本机 HTTP"""
import os
import sys
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

REMOTE_SCRIPT = r'''
import sys, subprocess
sys.path.insert(0, "/var/www/breezeradio/server")
try:
    from db_config import get_conn
except Exception:
    sys.path.insert(0, "/home/ubuntu")
    from db_config import get_conn

def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=30)
        return (r.stdout or "").strip() + (("\n[ERR] " + r.stderr.strip()) if r.stderr.strip() else "")
    except Exception as e:
        return "EXC: %s" % e

print("=== 1. br-admin 服务定义 ===")
print(run("systemctl cat br-admin 2>/dev/null | sed -n '1,25p'"))

print("\n=== 2. 运行中的 admin_server 进程 ===")
print(run("ps aux | grep -E 'admin_server|uvicorn' | grep -v grep"))

print("\n=== 3. usage 路由 / 模板存在性 ===")
for p in ["/var/www/breezeradio/server/admin_server.py", "/home/ubuntu/admin_server.py"]:
    n = run("grep -c 'admin/usage' %s 2>/dev/null" % p)
    print("%s -> admin/usage 出现 %s 次" % (p, n))
print("usage.html 位置:")
print(run("ls -la /var/www/breezeradio/server/admin_templates/usage.html 2>/dev/null; ls -la /home/ubuntu/admin_templates/usage.html 2>/dev/null; echo done"))
print("usage.html 是否新版(含用户行为统计):")
print(run("grep -c '用户行为统计' /var/www/breezeradio/server/admin_templates/usage.html 2>/dev/null || echo 0"))
print("admin_templates 目录内容:")
print(run("ls /var/www/breezeradio/server/admin_templates/ 2>/dev/null || ls /home/ubuntu/admin_templates/ 2>/dev/null || echo NOT FOUND"))

print("\n=== 4. 数据库两张埋点表状态 ===")
conn = get_conn()
cur = conn.cursor()
for t in ["user_page_views", "user_feature_events"]:
    cur.execute("SELECT to_regclass(%s)", ("public." + t,))
    print("%s 表存在: %s" % (t, cur.fetchone()[0]))
    try:
        cur.execute(
            "SELECT COUNT(*)::int total, "
            "COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int last7d, "
            "COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')::int last1d, "
            "MAX(created_at) latest FROM %s" % t
        )
        row = cur.fetchone()
        print("  total=%s | 近7天=%s | 近1天=%s | 最新=%s" % (row[0], row[1], row[2], row[3]))
    except Exception as e:
        print("  查询错误: %s" % e)
conn.close()

print("\n=== 5. 本机 curl /admin/usage (未带cookie, 观察路由是否命中) ===")
print(run("curl -s -o /dev/null -w 'HTTP %{http_code}  redirect=%{redirect_url}\\n' http://127.0.0.1:8300/admin/usage"))
print(run("curl -s http://127.0.0.1:8300/admin/usage | head -c 300"))
'''

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sftp = ssh.open_sftp()
remote_path = "/tmp/diag_usage_remote.py"
with sftp.open(remote_path, "w") as f:
    f.write(REMOTE_SCRIPT)
sftp.close()

stdin, stdout, stderr = ssh.exec_command("python3 " + remote_path, timeout=90)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("[STDERR]", err[:2000])
ssh.close()
