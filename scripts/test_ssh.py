#!/usr/bin/env python3
"""测试 SSH 连接"""
import sys, os, getpass
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

# 简单测试
with open('C:/Users/phili/AppData/Local/Temp/breez_result.txt', 'w', encoding='utf-8') as f:
    f.write("测试命令:\n")
    out, err = run(client, "echo 'Hello World'")
    f.write(f"out: {out}\n")
    f.write(f"err: {err}\n")
    
    f.write("\nls /tmp:\n")
    out2, err2 = run(client, "ls /tmp")
    f.write(f"out: {out2}\n")
    f.write(f"err: {err2}\n")

client.close()
print("done")
