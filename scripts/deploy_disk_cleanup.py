#!/usr/bin/env python3
"""
一键部署服务器定时任务：
1. 上传 disk_cleanup.py 到服务器
2. 安装 crontab 配置
3. 验证部署结果
"""
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run, run_print

os.environ.setdefault("BR_SSH_SERVER", "43.159.51.5")


def main():
    print("=" * 60)
    print("  部署服务器定时任务")
    print("=" * 60)

    client = get_ssh_client()

    # 1. 上传 disk_cleanup.py
    print("\n[1/3] 上传磁盘清理脚本...")
    local_script = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server", "disk_cleanup.py")
    if not os.path.exists(local_script):
        print(f"❌ 找不到脚本: {local_script}")
        return
    sftp = client.open_sftp()
    sftp.put(local_script, "/home/ubuntu/disk_cleanup.py")
    sftp.close()
    print("  ✅ disk_cleanup.py 已上传")

    # 2. 安装 crontab
    print("\n[2/3] 安装 crontab...")
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cron_path = os.path.join(project_root, "deploy", "crontab.txt")
    with open(cron_path, "r", encoding="utf-8") as f:
        cron_content = f.read()
    cron_content = cron_content.replace("\r\n", "\n").replace("\r", "\n")

    stdin, stdout, stderr = client.exec_command(
        f"cat > /tmp/br-crontab.txt << 'CRONEOF'\n{cron_content}\nCRONEOF"
    )
    result = (stdout.read() + stderr.read()).decode()
    if result.strip():
        print(f"  {result.strip()}")

    out, err = run(client, "crontab /tmp/br-crontab.txt 2>&1")
    if out.strip():
        print(f"  {out.strip()}")
    print("  ✅ crontab 已安装")

    # 3. 验证
    print("\n[3/3] 验证部署...")
    run_print(client, "crontab -l | grep disk_cleanup", "检查 disk_cleanup 定时任务")
    run_print(client, "crontab -l | grep measure_loudness", "检查 measure_loudness 定时任务")
    run_print(client, "crontab -l | grep daily_report", "检查 daily_report 定时任务")

    # 4. 检查服务器上的脚本是否存在
    print("\n  检查服务器脚本文件...")
    for script in ["/home/ubuntu/disk_cleanup.py", "/home/ubuntu/run_daily_report_server.py"]:
        out, err = run(client, f"ls -lh {script} 2>&1")
        if out and "No such" not in out:
            print(f"  ✅ {script}")
        else:
            print(f"  ⚠️  {script} 不存在")

    client.close()
    print("\n" + "=" * 60)
    print("  部署完成！")
    print("=" * 60)
    print("\n说明:")
    print("  - 磁盘清理: 每日 03:00 自动执行")
    print("  - 响度检测: 每日 04:00 自动执行")
    print("  - 日报报告: 每日 01:00 自动执行")
    print("  - 所有结果均通过邮件发送")
    print("\n如需手动执行测试:")
    print("  ssh ubuntu@43.159.51.5 'python3 /home/ubuntu/disk_cleanup.py'")


if __name__ == "__main__":
    main()
