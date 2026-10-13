#!/usr/bin/env python3
"""查询过去一周播放量前10的电台"""
import paramiko, os, json

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

key = paramiko.RSAKey.from_private_key_file(KEY)
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=key, timeout=15)

sql = """
SELECT 
  s.name,
  s.country,
  s.language,
  COUNT(*) AS play_count,
  ROUND(SUM(uh.duration) / 60.0, 1) AS total_minutes,
  ROUND(AVG(uh.duration), 0) AS avg_sec_per_play
FROM user_history uh
JOIN stations s ON s.id = uh.station_id
WHERE uh.played_at >= NOW() - INTERVAL '7 days'
  AND uh.duration > 0
GROUP BY s.id, s.name, s.country, s.language
ORDER BY play_count DESC
LIMIT 10;
"""

import shlex
actual_cmd = [
    "psql", "-h", "127.0.0.1", "-U", "br_admin", "-d", "radiobreeze",
    "-A", "-F", "|", "-t", "-c", sql
]

stdin, stdout, stderr = ssh.exec_command(" ".join(shlex.quote(a) for a in actual_cmd), timeout=30)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")

# Also get total listener count
sql2 = """
SELECT COUNT(*), ROUND(SUM(duration) / 3600.0, 1) FROM user_history
WHERE played_at >= NOW() - INTERVAL '7 days' AND duration > 0;
"""
stdin2, stdout2, stderr2 = ssh.exec_command(
    " ".join(shlex.quote(a) for a in ["psql", "-h", "127.0.0.1", "-U", "br_admin", "-d", "radiobreeze", "-A", "-F", "|", "-t", "-c", sql2]),
    timeout=30
)
out2 = stdout2.read().decode("utf-8", errors="replace")

ssh.close()

print("=== 过去7天总收听 ===")
if out2.strip():
    parts = out2.strip().split("|")
    print(f"  总播放次数: {parts[0]}")
    print(f"  总收听时长: {parts[1]} 小时")

print("\n=== 播放量 TOP 10 ===")
print(f"{'#':>2} {'电台名称':<40} {'国家':<15} {'语言':<10} {'播放次数':>8} {'总时长(min)':>10} {'均长(秒)':>8}")
print("=" * 100)
if out.strip():
    for i, line in enumerate(out.strip().split("\n"), 1):
        parts = line.split("|")
        if len(parts) >= 6:
            name = parts[0][:38]
            country = parts[1][:13]
            lang = parts[2][:8]
            count = parts[3]
            mins = parts[4]
            avg = parts[5]
            print(f"{i:>2} {name:<40} {country:<15} {lang:<10} {count:>8} {mins:>10} {avg:>8}")
