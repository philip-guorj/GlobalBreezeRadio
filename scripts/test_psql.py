#!/usr/bin/env python3
"""查询数据库"""
import sys, os, getpass
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

with open('C:/Users/phili/AppData/Local/Temp/breez_result.txt', 'w', encoding='utf-8') as f:
    # 检查 psql 是否可用
    f.write("测试 psql:\n")
    out, err = run(client, "which psql")
    f.write(f"which psql: out={out}, err={err}\n")
    
    # 尝试用 ubuntu 用户连接
    f.write("\npsql 测试:\n")
    out2, err2 = run(client, "sudo -u postgres psql -d radiobreeze -c 'SELECT count(*) FROM stations;'")
    f.write(f"out: {out2}\n")
    f.write(f"err: {err2}\n")
    
    # 尝试直接用 psql
    f.write("\n直接 psql:\n")
    out3, err3 = run(client, "psql -U br_admin -d radiobreeze -c 'SELECT count(*) FROM stations;' 2>&1")
    f.write(f"out: {out3}\n")
    f.write(f"err: {err3}\n")

client.close()
print("done")
