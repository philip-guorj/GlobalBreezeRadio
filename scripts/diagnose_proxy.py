#!/usr/bin/env python3
"""
诊断服务器代理 502 问题
"""
import paramiko
import os
import json

SERVER = "43.156.131.60"
USER = "ubuntu"
PASSWORD = "gRj!0@0711"

def run_cmd(client, cmd, desc=""):
    print(f"\n--- {desc or cmd} ---")
    stdin, stdout, stderr = client.exec_command(cmd, timeout=15)
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    if out.strip():
        print(out.strip()[:3000])
    if err.strip():
        print("STDERR:", err.strip()[:1000])
    return out.strip()

def main():
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print("[DIAG] 连接服务器...")
    client.connect(SERVER, username=USER, password=PASSWORD, timeout=15)
    print("[OK] 连接成功")

    # 1. 检查 nginx 配置
    run_cmd(client, "nginx -t 2>&1; echo '==='; ls /etc/nginx/sites-enabled/ 2>/dev/null; echo '==='; for f in /etc/nginx/sites-enabled/*; do echo '---'; echo \"FILE: $f\"; cat \"$f\"; done")
    
    # 2. 检查端口监听
    run_cmd(client, "ss -tlnp | grep -E '8080|8100|80|443'", "端口监听状态")
    
    # 3. 检查进程
    run_cmd(client, "ps aux | grep -E 'node|uvicorn|pm2' | grep -v grep", "运行进程")
    
    # 4. 检查项目文件
    run_cmd(client, "ls -la /var/www/breezeradio/ 2>/dev/null; echo '==='; find /var/www -name 'dev-server.js' -o -name 'proxy-server.js' 2>/dev/null", "检查项目文件")
    
    # 5. 检查 PM2 状态
    run_cmd(client, "which pm2 2>/dev/null && pm2 list 2>/dev/null || echo 'PM2 not found'", "PM2 进程管理")
    
    # 6. 检查 systemd
    run_cmd(client, "systemctl list-units --type=service --state=running | grep -iE 'radio|proxy|node' || echo 'no matching systemd services'", "Systemd 服务")
    
    # 7. curl 测试代理
    test_url = "https://stream-113.zeno.fm/7c6y1pb6u0hvv?zs=1"
    run_cmd(client, "curl -sI --connect-timeout 5 'http://localhost:8080/' 2>&1 | head -10", "本地 curl 测试根路径")
    run_cmd(client, f"curl -sI --connect-timeout 5 'http://localhost:8080/proxy/audio?url={test_url}' 2>&1 | head -20", "本地 curl 测试代理")
    
    # 8. curl 测试能否直接访问流
    run_cmd(client, f"curl -sI --connect-timeout 5 '{test_url}' 2>&1 | head -15", "直接访问流媒体 URL")
    
    # 9. DNS 配置
    run_cmd(client, "cat /etc/resolv.conf 2>/dev/null", "DNS 配置")
    
    # 10. 防火墙
    run_cmd(client, "sudo iptables -L -n 2>/dev/null | head -30 || echo 'no iptables'", "防火墙规则")
    
    # 11. Node 版本
    run_cmd(client, "node --version; npm --version", "Node 版本")
    
    client.close()
    print("\n[DONE] 诊断完成")

if __name__ == "__main__":
    main()
