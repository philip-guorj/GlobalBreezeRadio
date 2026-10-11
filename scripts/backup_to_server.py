#!/usr/bin/env python3
"""
backup_to_server.py - 每日备份项目到远程服务器

将项目目录打包为 tar.gz，通过 SFTP 上传到服务器，
保留最近 14 天的备份，自动清理过期备份。
"""
import paramiko
import os
import sys
import tarfile
import io
import datetime
from pathlib import Path
import fnmatch

# 加载 .env
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

SERVER = os.getenv("BR_SSH_SERVER", "43.159.51.5")
USER = os.getenv("BR_SSH_USER", "ubuntu")
PASSWORD = os.getenv("BR_SSH_PASSWORD", "")
REMOTE_BACKUP_DIR = "/home/ubuntu/radio-pwa-backups"
PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEEP_DAYS = 14

# 要排除的目录/文件模式
EXCLUDE_PATTERNS = [
    "node_modules",
    ".git",
    "android/app/build",
    "android/.gradle",
    "android/captures",
    "releases",
    ".codebuddy",
    "www.bak",
    "__pycache__",
    "*.pyc",
    ".DS_Store",
    "Thumbs.db",
]


def should_exclude(rel_path: str) -> bool:
    """检查相对路径是否应排除"""
    parts = rel_path.replace("\\", "/").split("/")
    for p in parts:
        if p.startswith("."):
            return True
        for pattern in EXCLUDE_PATTERNS:
            if fnmatch.fnmatch(p, pattern):
                return True
    return False


def create_backup_tar() -> tuple:
    """使用 os.walk 创建项目 tar.gz（规避 rglob 在损坏链接上抛异常）"""
    buf = io.BytesIO()
    project_path = Path(PROJECT_DIR)
    date_str = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    arcname_prefix = f"radio-pwa-{date_str}"

    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for root, dirs, files in os.walk(str(project_path), topdown=True):
            # 原地修改 dirs 以跳过排除的目录
            dirs[:] = [d for d in dirs if not should_exclude(
                os.path.relpath(os.path.join(root, d), str(project_path)).replace("\\", "/")
            )]
            for fname in files:
                full_path = os.path.join(root, fname)
                rel = os.path.relpath(full_path, str(project_path)).replace("\\", "/")
                if should_exclude(rel):
                    continue
                tar.add(full_path, arcname=f"{arcname_prefix}/{rel}")
    buf.seek(0)
    return buf.getvalue(), date_str


def clean_old_backups(sftp):
    """删除服务器上超过 KEEP_DAYS 天的备份"""
    cutoff = datetime.datetime.now() - datetime.timedelta(days=KEEP_DAYS)
    try:
        files = sftp.listdir_attr(REMOTE_BACKUP_DIR)
        for f in files:
            # 解析文件名中的日期: radio-pwa-YYYYMMDD_HHMMSS.tar.gz
            if f.filename.startswith("radio-pwa-") and f.filename.endswith(".tar.gz"):
                try:
                    date_part = f.filename.split("-")[2].split("_")[0]
                    file_date = datetime.datetime.strptime(date_part, "%Y%m%d")
                    if file_date < cutoff:
                        remote_path = f"{REMOTE_BACKUP_DIR}/{f.filename}"
                        sftp.remove(remote_path)
                        print(f"  删除过期备份: {f.filename}")
                except (ValueError, IndexError):
                    pass
    except FileNotFoundError:
        pass  # 目录还不存在，不需要清理


def main():
    if not PASSWORD:
        print("错误: 未设置 BR_SSH_PASSWORD")
        sys.exit(1)

    print("创建项目备份包...")
    tar_data, date_str = create_backup_tar()
    backup_name = f"radio-pwa-{date_str}.tar.gz"
    print(f"大小: {len(tar_data) / 1024:.1f} KB")

    print(f"连接 {USER}@{SERVER} ...")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(SERVER, username=USER, password=PASSWORD,
                       timeout=15, allow_agent=False, look_for_keys=False)
    except Exception as e:
        print(f"SSH 连接失败: {e}")
        sys.exit(1)
    print("SSH 连接成功")

    sftp = client.open_sftp()

    # 确保远程备份目录存在
    try:
        sftp.stat(REMOTE_BACKUP_DIR)
    except FileNotFoundError:
        print(f"创建远程目录: {REMOTE_BACKUP_DIR}")
        sftp.mkdir(REMOTE_BACKUP_DIR)

    # 上传
    remote_path = f"{REMOTE_BACKUP_DIR}/{backup_name}"
    print(f"上传到 {remote_path} ...")
    with sftp.open(remote_path, "wb") as f:
        f.write(tar_data)
    print(f"上传完成: {backup_name}")

    # 清理旧备份
    print(f"清理 {KEEP_DAYS} 天前的旧备份...")
    clean_old_backups(sftp)

    sftp.close()
    client.close()
    print("备份完毕")


if __name__ == "__main__":
    main()
