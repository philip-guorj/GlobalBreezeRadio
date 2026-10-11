#!/usr/bin/env python3
"""
install_pull_task.py - 在 Windows 任务计划中注册每日数据库备份拉取任务

每天 08:00 运行 pull_db_backup.py，从服务器拉取最新 db-*.sql.gz 到 F:\radio-backups\
"""
import subprocess
import sys
import os

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PULL_SCRIPT = os.path.join(SCRIPT_DIR, "pull_db_backup.py")
TASK_NAME = "RadioPWA-PullDBBackup"

# 构建 schtasks 命令
cmd = [
    "schtasks",
    "/Create",
    "/SC", "DAILY",
    "/TN", TASK_NAME,
    "/TR", f'python "{PULL_SCRIPT}"',
    "/ST", "08:00",
    "/F",  # 强制覆盖已存在的同名任务
]

print(f"创建计划任务: {TASK_NAME}")
print(f"命令: {' '.join(cmd)}")
result = subprocess.run(cmd, capture_output=True, text=True)
print(result.stdout)
if result.returncode != 0:
    print(f"错误: {result.stderr}")
    sys.exit(1)

print(f"\n任务已创建。验证:")
subprocess.run(["schtasks", "/Query", "/TN", TASK_NAME], capture_output=False)