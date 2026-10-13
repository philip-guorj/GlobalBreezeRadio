# -*- coding: utf-8 -*-
"""
诊断推荐/排行榜更新机制：
1. ranking.json 是否存在，更新时间
2. 推荐接口返回的数据是否在变化
3. 前端请求了什么接口
"""
import paramiko, sys, io, json

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SERVER = '43.159.51.5'
USER = 'ubuntu'
KEY_PATH = r'C:\Users\phili\.ssh\tencent-vpn'

CMDS = [
    ("ranking.json 文件信息", 'ls -la /var/www/breezeradio/server/static/ranking.json 2>/dev/null; cat /var/www/breezeradio/server/static/ranking.json 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print(f\"条目数: {d.get(\"count\",0)}\"); print(f\"首条: {d[\"data\"][0][\"name\"] if d.get(\"data\") else \"空\"}\"); print(f\"末条: {d[\"data\"][-1][\"name\"] if d.get(\"data\") and len(d[\"data\"])>1 else \"空\"}\")" 2>&1 || echo "ranking.json 不存在或解析失败"'),
    ("ranking.json 生成脚本", 'ls -la /home/ubuntu/scripts/update_ranking.py 2>/dev/null; crontab -l 2>/dev/null | grep -i ranking; ls /home/ubuntu/*cron* 2>/dev/null'),
    ("测试推荐接口（本机）", 'curl -s -m 10 "http://127.0.0.1:8100/api/v2/recommendations?limit=5" 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print(f\"推荐条目: {d.get(\"count\",0)}, source: {d.get(\"source\",\"?\")}\"); [print(f\"  - {s[\"name\"]}\") for s in d.get(\"data\",[])[:3]]" 2>&1 || echo "推荐接口失败"'),
    ("测试排行榜接口（本机）", 'curl -s -m 10 "http://127.0.0.1:8100/api/v2/ranking" 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print(f\"排行条目: {d.get(\"count\",0)}\"); [print(f\"  - {s[\"name\"]}\") for s in d.get(\"data\",[])[:3]]" 2>&1 || echo "排行接口失败"'),
    ("前端请求的接口（nginx日志）", 'tail -50 /var/log/nginx/access.log 2>/dev/null | grep -E "ranking|recommend" | tail -10 || echo "无匹配日志"'),
]

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
print(f"连接 {SERVER} ...")
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY_PATH), timeout=15)

for title, cmd in CMDS:
    print("\n" + "=" * 60)
    print(f"[{title}]")
    print("-" * 60)
    stdin, stdout, stderr = ssh.exec_command(cmd, timeout=30)
    out = stdout.read().decode('utf-8', errors='replace')
    err = stderr.read().decode('utf-8', errors='replace')
    if out.strip(): print(out.strip())
    if err.strip(): print("STDERR:", err.strip())
    if not out.strip() and not err.strip(): print("(无输出)")

ssh.close()
print("\n诊断完成")