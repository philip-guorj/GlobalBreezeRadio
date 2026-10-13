# -*- coding: utf-8 -*-
"""
远程诊断短链接功能 v2（新 IP）
1. nginx 是否配置了 s.breezeradio.com.cn 子域名
2. 8100 API 服务器是否运行
3. /api/shorten 接口是否正常工作（本机直连）
4. short_urls.db 数据库内容
5. api_server 日志中 500 错误的详情
6. 服务器 api_server.py 版本
"""
import paramiko
import sys
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SERVER = '43.159.51.5'
USER = 'ubuntu'
KEY_PATH = r'C:\Users\phili\.ssh\tencent-vpn'

CMDS = [
    ("nginx server_name 配置", 'grep -rn "server_name" /etc/nginx/sites-enabled/ 2>/dev/null; echo ---; ls /etc/nginx/sites-enabled/ 2>/dev/null'),
    ("s.breezeradio 配置", 'grep -rn "s.breezeradio" /etc/nginx/ 2>/dev/null || echo "未找到 s.breezeradio 配置"'),
    ("端口监听", 'ss -tlnp 2>/dev/null | grep -E "8100|18889|8200|8080" || echo "相关端口未监听"'),
    ("测试 /api/shorten（本机8100）", 'curl -s -m 10 -X POST http://127.0.0.1:8100/api/shorten -H "Content-Type: application/json" -d \'{"url":"https://breezeradio.com.cn/live/test-uuid-12345"}\' || echo "CURL失败"'),
    ("short_urls.db 内容", 'ls -la /var/www/breezeradio/server/short_urls.db 2>/dev/null; ls -la /home/ubuntu/short_urls.db 2>/dev/null; echo ---; sqlite3 /var/www/breezeradio/server/short_urls.db "SELECT short_code, substr(url,1,50), created_at FROM short_urls ORDER BY created_at DESC LIMIT 15;" 2>&1 || echo "查询失败"'),
    ("测试解析 /s/dR", 'curl -s -m 10 http://127.0.0.1:8100/s/dR | head -c 300'),
    ("api_server 进程", 'ps aux | grep -E "api_server|short_url" | grep -v grep'),
    ("api_server 日志 - 最近错误", 'tail -100 /home/ubuntu/api_server.log 2>/dev/null | grep -A 30 -i "shorten\\|short_url\\|error\\|traceback" | tail -60 || echo "无日志文件"; ls -la /home/ubuntu/*.log 2>/dev/null'),
]

def run():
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
        if out.strip():
            print(out.strip())
        if err.strip():
            print("STDERR:", err.strip())
        if not out.strip() and not err.strip():
            print("(无输出)")

    ssh.close()
    print("\n" + "=" * 60)
    print("诊断完成")

if __name__ == '__main__':
    run()
