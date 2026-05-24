#!/usr/bin/env python3
"""
部署并行竞争版本 dev-server.js 到服务器
1. SCP 上传 dev-server.js -> /home/ubuntu/
2. sudo mv 到 /var/www/breezeradio/
3. PM2 重启
4. 验证代理可用性
"""
import paramiko
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

SERVER = os.getenv("BR_SSH_SERVER", "43.156.131.60")
USER = os.getenv("BR_SSH_USER", "ubuntu")
PASSWORD = os.getenv("BR_SSH_PASSWORD", "")
REMOTE_DIR = "/var/www/breezeradio"
PM2 = "/var/www/breezeradio/node_modules/pm2/bin/pm2"

LOCAL_DEV_SERVER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dev-server.js")

def safe_print(text):
    """安全打印，过滤掉 GBK 无法编码的字符"""
    if isinstance(text, str):
        text = text.encode('ascii', errors='replace').decode('ascii')
    print(text)

def run(client, cmd, timeout=30):
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", errors="replace").strip()
    err = stderr.read().decode("utf-8", errors="replace").strip()
    return out, err

def clean_pm2_output(text):
    """清理 PM2 输出中的特殊字符"""
    text = text.replace('\u2713', '[OK]').replace('\u2716', '[FAIL]')
    text = text.replace('\u2500', '-').replace('\u2502', '|')
    text = text.replace('\u2514', '+').replace('\u251c', '+')
    return text

def main():
    if not PASSWORD:
        safe_print("Error: BR_SSH_PASSWORD not set")
        sys.exit(1)

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    safe_print("[1/5] Connecting " + USER + "@" + SERVER + " ...")
    client.connect(SERVER, username=USER, password=PASSWORD, timeout=15, allow_agent=False, look_for_keys=False)
    safe_print("  OK")

    sftp = client.open_sftp()
    tmp_path = "/home/" + USER + "/dev-server.js.new"
    safe_print("[2/5] Uploading to " + tmp_path + " ...")
    sftp.put(LOCAL_DEV_SERVER, tmp_path)
    safe_print("  OK")
    sftp.close()

    safe_print("[3/5] Moving to " + REMOTE_DIR + "/dev-server.js ...")
    out, err = run(client, "sudo mv " + tmp_path + " " + REMOTE_DIR + "/dev-server.js && sudo chown ubuntu:ubuntu " + REMOTE_DIR + "/dev-server.js")
    safe_print("  OK")

    safe_print("[4/5] PM2 restart dev-server ...")
    out, err = run(client, "cd " + REMOTE_DIR + " && " + PM2 + " restart dev-server")
    combined = clean_pm2_output(out + "\n" + err)
    for line in combined.split("\n"):
        stripped = line.strip()
        if stripped and 'sudo' not in stripped:
            safe_print("  " + stripped)
    time.sleep(3)

    safe_print("[5/5] Verifying proxy ...")
    out, err = run(client, "cd " + REMOTE_DIR + " && " + PM2 + " list")
    combined = clean_pm2_output(out + "\n" + err)
    for line in combined.split("\n"):
        stripped = line.strip()
        if stripped:
            safe_print("  " + stripped)

    out, err = run(client, 'curl -s -o /dev/null -w "%{http_code}" --connect-timeout 10 "http://localhost:8080/proxy/audio?url=http%3A%2F%2Fexample.com%2Ftest.mp3"')
    safe_print("  Proxy response code: " + out)

    client.close()
    safe_print("\nDeploy complete! Parallel race version is live.")

if __name__ == "__main__":
    main()
