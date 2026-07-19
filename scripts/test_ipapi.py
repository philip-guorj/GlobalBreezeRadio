import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
cmd = """
python3 -c "
import requests, json
# 测试几个北京的 IP（查看返回内容）
for ip in ['111.199.106.99', '111.181.60.98', '114.114.114.114', '61.135.169.121', '8.8.8.8', '50.225.8.2']:
    try:
        r = requests.get(f'http://ip-api.com/json/{ip}?fields=country,regionName,region,countryCode', timeout=3)
        print(ip, r.json())
    except Exception as e:
        print(ip, e)
" 2>&1
"""
out, _ = run(client, cmd)
print(out)
client.close()
