#!/usr/bin/env python3
"""
setup_db_backup.py - 在服务器上配置 PostgreSQL 数据库每日备份

1. 创建 /home/ubuntu/backups/ 目录
2. 添加 pg_dump crontab 任务（每日 03:30）
3. 自动清理 7 天前的备份
"""
import paramiko
import os
import sys

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY_FILE = "C:/Users/phili/.ssh/tencent-vpn"

# 从服务器 .env 读取 DB 配置
DB_NAME = "radiobreeze"
DB_USER = "br_admin"

CRON_JOB = (
    f"30 3 * * * sudo -u postgres pg_dump {DB_NAME} | gzip > "
    f"/home/ubuntu/backups/db-$(date +\\%Y\\%m\\%d).sql.gz && "
    f"find /home/ubuntu/backups -name 'db-*.sql.gz' -mtime +7 -delete"
)


def main():
    print(f"连接 {USER}@{SERVER} ...")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(SERVER, username=USER, key_filename=KEY_FILE,
                       timeout=15, allow_agent=False, look_for_keys=False)
    except Exception as e:
        print(f"SSH 连接失败: {e}")
        sys.exit(1)
    print("SSH 连接成功")

    # 1. 创建备份目录
    print("\n[1/3] 创建备份目录 /home/ubuntu/backups/ ...")
    stdin, stdout, stderr = client.exec_command("mkdir -p /home/ubuntu/backups")
    err = stderr.read().decode().strip()
    if err:
        print(f"  错误: {err}")
    else:
        print("  目录已创建")

    # 2. 检查 pg_dump 可用
    print("\n[2/3] 检查 pg_dump ...")
    stdin, stdout, stderr = client.exec_command("which pg_dump && pg_dump --version")
    out = stdout.read().decode().strip()
    err = stderr.read().decode().strip()
    if out:
        print(f"  {out}")
    if err:
        print(f"  {err}")

    # 3. 添加 crontab
    print("\n[3/3] 添加 crontab 任务 ...")
    # 先读取现有 crontab
    stdin, stdout, stderr = client.exec_command("crontab -l 2>/dev/null")
    existing = stdout.read().decode().strip()

    if "pg_dump" in existing:
        print("  crontab 中已有 pg_dump 任务，跳过")
    else:
        new_cron = existing + "\n" + CRON_JOB + "\n" if existing else CRON_JOB + "\n"
        # 通过 stdin 写入
        stdin, stdout, stderr = client.exec_command("crontab -")
        stdin.write(new_cron)
        stdin.channel.shutdown_write()
        err = stderr.read().decode().strip()
        if err:
            print(f"  错误: {err}")
        else:
            print("  crontab 已添加")

    # 验证
    print("\n验证 crontab:")
    stdin, stdout, stderr = client.exec_command("crontab -l | grep pg_dump")
    out = stdout.read().decode().strip()
    print(f"  {out}")

    client.close()
    print("\n完成！每日 03:30 自动备份数据库到 /home/ubuntu/backups/")


if __name__ == "__main__":
    main()