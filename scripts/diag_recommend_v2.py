# -*- coding: utf-8 -*-
"""
远程诊断推荐/排行榜更新机制 v2
避免在 shell 中使用复杂的 python -c 嵌套，直接执行简单命令
"""
import paramiko
import sys
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SERVER = '43.159.51.5' # 修正 IP
USER = 'ubuntu'
KEY_PATH = r'C:\Users\phili\.ssh\tencent-vpn'

# 修正 IP 为 43.159.51.5
SERVER = '43.159.51.5'

CMDS = [
    ("ranking.json 文件状态", 'ls -la /var/www/breezeradio/server/static/ranking.json 2>/dev/null'),
    ("crontab 定时任务", 'crontab -l 2>/dev/null'),
    ("测试推荐接口", 'curl -s -m 10 "http://127.0.0.1:8100/api/v2/recommendations?limit=3"'),
    ("测试排行榜接口", 'curl -s -m 10 "http://127.0.0.1:8100/api/v2/ranking"'),
    ("Nginx 访问日志 (推荐/排行)", 'tail -100 /var/log/nginx/access.log 2>/dev/null | grep -E "ranking|recommend|hot" | tail -20'),
    ("generate_ranking.py 脚本内容", 'cat /var/www/breezeradio/server/generate_ranking.py 2>/dev/null | head -100'),
]

def run():
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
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
    except Exception as e:
        print(f"连接失败: {e}")

if __name__ == '__main__':
    run()
