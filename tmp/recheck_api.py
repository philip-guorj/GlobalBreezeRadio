# -*- coding: utf-8 -*-
"""复查 API 可用性：本地 /health + 外部 HTTPS API"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)).replace("tmp", ""))
from scripts.ssh_client import get_ssh_client

cmds = [
    ("本地 /health", "curl -s -w '\\nhttp=%{http_code}' http://127.0.0.1:8100/health"),
    ("本地 API stations", "curl -s -w '\\nhttp=%{http_code}' 'http://127.0.0.1:8100/api/stations?limit=1' | head -c 600"),
    ("本地 API 全部端点探测", "for p in /stations /api/stations /stations/builtin /api/stations/builtin /healthz; do echo -n \"$p -> \"; curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8100$p; echo; done"),
    ("外部 HTTPS API", "curl -s -o /dev/null -w 'https_api=%{http_code}' 'https://breezeradio.com.cn/api/stations?limit=1'"),
    ("外部 HTTPS 首页", "curl -s -o /dev/null -w 'https_home=%{http_code}' 'https://breezeradio.com.cn/'"),
]

client = get_ssh_client()
for title, cmd in cmds:
    print(f"\n{'='*50}\n▶ {title}\n{'='*50}")
    stdin, stdout, stderr = client.exec_command(cmd, timeout=30)
    out = (stdout.read() + stderr.read()).decode("utf-8", "replace")
    print(out[:2000])
client.close()
