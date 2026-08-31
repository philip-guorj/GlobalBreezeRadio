# -*- coding: utf-8 -*-
"""用前端真实 API 路径（/api/v1 前缀）复查外部可用性"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)).replace("tmp", ""))
from scripts.ssh_client import get_ssh_client

cmds = [
    ("外部 stations", "curl -s -w '\\nhttp=%{http_code}' 'https://breezeradio.com.cn/api/v1/stations?limit=1' | head -c 400"),
    ("外部 builtin", "curl -s -o /dev/null -w 'http=%{http_code}' 'https://breezeradio.com.cn/api/v1/stations/builtin'"),
    ("外部 register 端点", "curl -s -o /dev/null -w 'http=%{http_code}' -X POST 'https://breezeradio.com.cn/api/v1/stations/register' -H 'Content-Type: application/json' -d '{}'"),
    ("外部 health", "curl -s -w '\\nhttp=%{http_code}' 'https://breezeradio.com.cn/api/v1/ping' | head -c 300"),
]

client = get_ssh_client()
for title, cmd in cmds:
    print(f"\n{'='*50}\n▶ {title}\n{'='*50}")
    stdin, stdout, stderr = client.exec_command(cmd, timeout=30)
    out = (stdout.read() + stderr.read()).decode("utf-8", "replace")
    print(out[:1500])
client.close()
