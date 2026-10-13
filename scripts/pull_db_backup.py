#!/usr/bin/env python3
"""
pull_db_backup.py - 从服务器拉取最新数据库备份到本地 F 盘

每天运行一次，通过 SFTP 从服务器 /home/ubuntu/backups/ 拉取最新的 db-*.sql.gz
到本地 F:\radio-backups\，保留最近 7 天的本地备份。

用法:
    python scripts/pull_db_backup.py
"""
import paramiko
import os
import sys
import time
import glob
import datetime

# ========== 配置 ==========
SERVER = "43.159.51.5"
USER = "ubuntu"
KEY_FILE = "C:/Users/phili/.ssh/tencent-vpn"
REMOTE_BACKUP_DIR = "/home/ubuntu/backups"
LOCAL_BACKUP_DIR = r"F:\radio-backups"
KEEP_DAYS = 7
# ==========================


def main():
    # 确保本地目录存在
    os.makedirs(LOCAL_BACKUP_DIR, exist_ok=True)

    # 连接服务器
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

    sftp = client.open_sftp()

    # 列出远程备份文件
    try:
        files = sftp.listdir_attr(REMOTE_BACKUP_DIR)
    except FileNotFoundError:
        print(f"远程目录 {REMOTE_BACKUP_DIR} 不存在，请先在服务器配置 pg_dump 备份")
        sftp.close()
        client.close()
        sys.exit(1)

    # 筛选 db-*.sql.gz 文件，按修改时间排序取最新
    db_files = [f for f in files if f.filename.startswith("db-") and f.filename.endswith(".sql.gz")]
    if not db_files:
        print("远程没有找到 db-*.sql.gz 备份文件")
        sftp.close()
        client.close()
        sys.exit(0)

    db_files.sort(key=lambda f: f.st_mtime, reverse=True)
    latest = db_files[0]
    remote_path = f"{REMOTE_BACKUP_DIR}/{latest.filename}"
    local_path = os.path.join(LOCAL_BACKUP_DIR, latest.filename)

    # 检查本地是否已有同名文件（避免重复下载）
    if os.path.exists(local_path):
        local_size = os.path.getsize(local_path)
        if local_size == latest.st_size:
            print(f"本地已有最新备份 {latest.filename}（{local_size / 1024:.1f} KB），跳过")
            sftp.close()
            client.close()
            return
        else:
            print(f"本地文件大小不一致（本地 {local_size} vs 远程 {latest.st_size}），重新下载")

    # 下载
    print(f"下载 {latest.filename}（{latest.st_size / 1024:.1f} KB）...")
    sftp.get(remote_path, local_path)

    # 校验大小
    local_size = os.path.getsize(local_path)
    if local_size != latest.st_size:
        print(f"下载不完整！本地 {local_size} vs 远程 {latest.st_size}，请重试")
        os.remove(local_path)
        sftp.close()
        client.close()
        sys.exit(1)

    print(f"下载完成: {latest.filename}（{local_size / 1024:.1f} KB）")

    # 清理本地过期备份
    cutoff = time.time() - KEEP_DAYS * 86400
    for f in glob.glob(os.path.join(LOCAL_BACKUP_DIR, "db-*.sql.gz")):
        if os.path.getmtime(f) < cutoff:
            os.remove(f)
            print(f"  删除过期本地备份: {os.path.basename(f)}")

    sftp.close()
    client.close()
    print("完成")


if __name__ == "__main__":
    main()