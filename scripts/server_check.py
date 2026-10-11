#!/usr/bin/env python3
"""服务器全面自查脚本 - 检查关键服务、资源、配置"""

import paramiko
import subprocess
import json
from datetime import datetime, timedelta

# 服务器连接配置
SERVER = "43.159.51.5"
PORT = 22
USER = "ubuntu"
PASSWORD = "gRj!0@0711"

def run_ssh_command(command, timeout=30):
    """在服务器上执行命令并返回结果"""
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        ssh.connect(SERVER, port=PORT, username=USER, password=PASSWORD, timeout=10)
        stdin, stdout, stderr = ssh.exec_command(command, timeout=timeout)
        output = stdout.read().decode('utf-8', errors='replace')
        error = stderr.read().decode('utf-8', errors='replace')
        status = stdout.channel.recv_exit_status()
        return status, output.strip(), error.strip()
    except Exception as e:
        return -1, "", str(e)
    finally:
        ssh.close()

def check_service(name):
    """检查单个服务状态"""
    status, out, err = run_ssh_command(f"systemctl is-active {name} 2>/dev/null || echo 'inactive'")
    if status == 0 and 'active' in out.lower():
        return {"status": "运行中", "detail": out}
    else:
        # 尝试获取更多信息
        status2, out2, _ = run_ssh_command(f"systemctl status {name} --no-pager 2>/dev/null | head -20")
        return {"status": "未运行或异常", "detail": out2[:200] if out2 else "未知"}

def main():
    print("=" * 60)
    print("🔍 服务器全面自查报告 - " + datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    print("=" * 60)

    results = {}

    # 1. 系统基本信息
    print("\n🖥️ 系统信息")
    status, out, _ = run_ssh_command("uname -a && hostname")
    results["system"] = out
    print(out)

    status, out, _ = run_ssh_command("free -h")
    results["memory"] = out
    print("\n💾 内存使用情况:")
    print(out)

    status, out, _ = run_ssh_command("df -h /")
    results["disk"] = out
    print("\disk 磁盘使用情况:")
    print(out)

    # 2. 关键服务检查
    print("\n🚀 关键服务状态")
    services = ["br-api", "br-auth", "nginx", "postgresql"]
    for svc in services:
        result = check_service(svc)
        results[svc] = result
        print(f"  [{svc}] {result['status']}")
        if result['status'] == '未运行或异常':
            print(f"    {result['detail']}")

    # 3. 端口监听检查
    print("\n🔌 关键端口监听")
    ports = ["80", "443", "8000", "8200", "5432"]
    for port in ports:
        status, out, _ = run_ssh_command(f"ss -tlnp | grep :{port}")
        if status == 0 and out:
            print(f"  Port {port}: 🟢 监听中 - {out[:100]}")
        else:
            print(f"  Port {port}: 🔴 未监听")

    # 4. AI 服务检查
    print("\n🤖 AI 服务状态")
    status, out, _ = run_ssh_command("cat /home/ubuntu/.env 2>/dev/null | grep BR_AI_" | head -10")
    results["ai_config"] = out
    print(out or "AI 配置未找到")

    # 5. 定时任务检查
    print("\n⏰ 定时任务")
    status, out, _ = run_ssh_command("crontab -l 2>/dev/null")
    results["cron"] = out
    print(out or "无 crontab 配置")

    # 6. 最近日志检查
    print("\n📝 最近错误日志")
    for log_file in ["/var/log/nginx/error.log", "/var/log/syslog", "/home/ubuntu/logs/*.log"]:
        status, out, _ = run_ssh_command(f"tail -5 {log_file} 2>/dev/null || echo 'File not found'")
        if "error" in out.lower() or "fail" in out.lower():
            print(f"  ⚠️  {log_file}:")
            print(f"     {out}")

    # 7. SSL 证书检查
    print("\n🔒 SSL 证书状态")
    status, out, _ = run_ssh_command("openssl s_client -connect breezeradio.com.cn:443 -servername breezeradio.com.cn 2>/dev/null | openssl x509 -noout -dates")
    results["ssl"] = out
    print(out)

    # 8. 数据库连接检查
    print("\n🗄️ 数据库连接")
    status, out, _ = run_ssh_command("pg_isready -h localhost -U br_admin -d radiobreeze 2>&1 || echo 'Connection failed'")
    results["db"] = out
    print(out)

    print("\n" + "=" * 60)
    print("✅ 自查完成")
    print("=" * 60)

if __name__ == "__main__":
    main()