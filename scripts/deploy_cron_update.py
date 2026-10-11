#!/usr/bin/env python3
"""部署更新后的 crontab 到服务器"""
import sys, os, getpass
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run_print, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

# 1. 读取本地 crontab
cron_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'deploy', 'crontab.txt')
with open(cron_path, 'r', encoding='utf-8') as f:
    content = f.read()
content = content.replace('\r\n', '\n').replace('\r', '\n')

# 2. 上传到临时文件
print("上传 crontab...")
stdin, stdout, stderr = client.exec_command(
    f"cat > /tmp/br-crontab.txt << 'CRONEOF'\n{content}\nCRONEOF"
)
result = (stdout.read() + stderr.read()).decode()
if result.strip():
    print(f"  {result.strip()}")

# 3. 安装
print("安装 crontab...")
out, err = run(client, "crontab /tmp/br-crontab.txt 2>&1")
if out.strip():
    print(f"  {out.strip()}")

# 4. 验证
print("验证...")
run_print(client, "crontab -l | grep -i dedup", "检查 dedup 定时任务")

client.close()
print("\n完成!")
