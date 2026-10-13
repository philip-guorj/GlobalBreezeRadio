#!/usr/bin/env python3
"""在服务器上测试 EPG 端点"""
import sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()
sftp = client.open_sftp()

# 上传 epg_update.py
sftp.put(os.path.join(ROOT, "server", "epg_update.py"), "/home/ubuntu/epg_update.py")
print("[upload] epg_update.py")

# 运行 AzuraCast EPG 更新（先试少量）
print("\n=== 运行 AzuraCast EPG 更新 ===")
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 epg_update.py --type azuracast 2>&1",
    timeout=600
)
exit_status = stdout.channel.recv_exit_status()
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip(): print(f"[STDERR]\n{err}")
print(f"exit: {exit_status}")

# 测试 EPG 端点
print("\n=== 测试 EPG 端点 ===")
stdin, stdout, stderr = client.exec_command(
    "cd /home/ubuntu && python3 -c \"\n"
    "import sys, json, subprocess\n"
    "sys.path.insert(0, '/home/ubuntu')\n"
    "from db_config import get_conn\n"
    "conn = get_conn()\n"
    "cur = conn.cursor()\n"
    "cur.execute('SELECT station_uuid, name, source FROM station_schedules s JOIN stations st USING(station_uuid) LIMIT 5')\n"
    "rows = cur.fetchall()\n"
    "print(f'Found {len(rows)} schedules')\n"
    "for r in rows:\n"
    "    print(f'  {r[0]} | {r[1][:30]} | {r[2]}')\n"
    "    if r[0]:\n"
    "        import subprocess\n"
    "        result = subprocess.run(['curl', '-s', '--max-time', '5', f'http://localhost:8100/api/v1/station/{r[0]}/epg-now', '-k'], capture_output=True, text=True, timeout=10)\n"
    "        if result.stdout:\n"
    "            data = json.loads(result.stdout)\n"
    "            print(f'    current={data.get(\"current\",{}).get(\"title\",\"-\")[:40]}')\n"
    "            print(f'    upcoming={len(data.get(\"upcoming\",[]))}')\n"
    "conn.close()\n"
    "\" 2>&1",
    timeout=30
)
out2 = stdout.read().decode("utf-8", errors="replace")
err2 = stderr.read().decode("utf-8", errors="replace")
print(out2)
if err2.strip(): print(f"[ERR]\n{err2}")

sftp.close()
client.close()
print("\n测试完成")
