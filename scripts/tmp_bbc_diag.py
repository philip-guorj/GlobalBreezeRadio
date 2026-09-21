#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断：BBC 图标在服务器和 APP 界面的差异"""
import sys, os, time
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
import paramiko

LOCAL = r'd:/Working/Claw/radio-pwa'
try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(LOCAL, '.env'))
except Exception:
    pass

server = os.getenv("BR_SSH_SERVER", "43.159.51.5")
user = os.getenv("BR_SSH_USER", "ubuntu")
password = os.getenv("BR_SSH_PASSWORD", "")

client = None
for attempt in range(8):
    try:
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        client.connect(server, username=user, password=password, timeout=30,
                       banner_timeout=30, auth_timeout=30)
        break
    except Exception as exc:
        print("SSH %d: %s" % (attempt + 1, exc))
        time.sleep(2)
if not client: raise SystemExit("SSH 失败")

def run(cmd, timeout=60):
    try:
        _, out, err = client.exec_command(cmd, timeout=timeout)
        return out.read().decode('utf-8', 'replace').strip(), err.read().decode('utf-8', 'replace').strip()
    except Exception as exc:
        return "", type(exc).__name__

# 1. 查 BBC 电台的 favicon 和 icon 台账
诊断脚本 = r'''
import sys
sys.path.insert(0, "/home/ubuntu")
from db_config import get_conn
cur = get_conn().cursor()

# 查 BBC 电台
cur.execute("""
    SELECT s.id, s.name, s.favicon, i.state, i.icon_hash, i.http_status
    FROM stations s LEFT JOIN station_icons i ON i.favicon_url = s.favicon
    WHERE s.favicon LIKE '%%bbci%%' OR s.favicon LIKE '%%bbc.co%%'
      AND s.is_active = true
    ORDER BY s.id
    LIMIT 20
""")
rows = cur.fetchall()
print("=== BBC 电台图标台账（前20条）===")
for r in rows:
    sid, name, favicon, state, icon_hash, http = r
    print(f"id={sid} name={name}")
    print(f"  favicon: {favicon[:80] if favicon else 'None'}")
    print(f"  state={state} hash={icon_hash} http={http}")
    if icon_hash:
        # 检查文件是否存在
        icon_path = f"/var/www/breezeradio/icons/{icon_hash[:2]}/{icon_hash}.png"
        print(f"  文件路径: {icon_path}")
    print()

cur.close()
'''

print("=== 1. 查 BBC 电台图标台账 ===")
with open('/tmp/_diag1.py', 'w', encoding='utf-8') as f:
    f.write(诊断脚本)
client.exec_command("cat > /tmp/_diag1.py << 'PYEOF'\n" + 诊断脚本.replace('\n', '\n') + "\nPYEOF")
out, err = run("python3 /tmp/_diag1.py", timeout=30)
print(out or err)

# 2. 检查服务器上实际的 BBC 图标文件
print("\n=== 2. 检查 /var/www/breezeradio/icons/ 下的 BBC 图标 ===")
icon_dirs = run("find /var/www/breezeradio/icons -name '*.png' | head -20 2>/dev/null || echo '无图标目录'", timeout=10)
print(icon_dirs[0])

# 3. 检查某个 BBC 图标是否可访问
print("\n=== 3. 测试 HTTP 访问图标 ===")
# 先取一个已知的 icon_hash
验证脚本 = r'''
import sys
sys.path.insert(0, "/home/ubuntu")
from db_config import get_conn
cur = get_conn().cursor()
cur.execute("SELECT icon_hash, favicon_url FROM station_icons WHERE state='ok' AND favicon_url LIKE '%%bbci%%' LIMIT 5")
rows = cur.fetchall()
for h, url in rows:
    print(f"HASH={h} URL={url[:60]}")
cur.close()
'''
with open('/tmp/_diag2.py', 'w', encoding='utf-8') as f:
    f.write(验证脚本)
client.exec_command("cat > /tmp/_diag2.py << 'PYEOF'\n" + 验证脚本 + "\nPYEOF")
out, err = run("python3 /tmp/_diag2.py", timeout=10)
print(out or err)

client.close()
print("\nDONE")
