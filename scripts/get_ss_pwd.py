#!/usr/bin/env python3
import sys, json
sys.path.insert(0, '.')
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
out, _ = run(client, 'cat /etc/shadowsocks-libev/config.json')
config = json.loads(out)
password = config.get('password', 'NOT FOUND')
print(f"Password: {password}")
client.close()