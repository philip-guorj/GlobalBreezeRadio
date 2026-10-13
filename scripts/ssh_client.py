#!/usr/bin/env python3
"""
SSH 连接公共模块
从 .env 读取服务器配置，提供统一的 SSH/SFTP 连接和执行命令功能

用法:
    from scripts.ssh_client import get_ssh_client, run, run_print, get_config
    client = get_ssh_client()
    output, errors = run(client, "ls -la")
    run_print(client, "systemctl status br-api", "API 状态")
"""
import os
import sys
from typing import Optional, Tuple

# Fix GBK console encoding on Windows
if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# 加载 .env（本地开发用）
try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

SERVER = os.getenv("BR_SSH_SERVER", "43.159.51.5")
USER = os.getenv("BR_SSH_USER", "ubuntu")
PASSWORD = os.getenv("BR_SSH_PASSWORD", "")
REMOTE_DIR = os.getenv("BR_SSH_REMOTE_DIR", "/var/www/breezeradio")


def get_config() -> dict:
    """返回 SSH 配置字典"""
    return {
        "server": SERVER,
        "user": USER,
        "password": PASSWORD,
        "remote_dir": REMOTE_DIR,
    }


def get_ssh_client() -> "paramiko.SSHClient":
    """创建并返回已连接的 SSH 客户端"""
    import paramiko

    if not PASSWORD:
        print("❌ 错误: 未设置 BR_SSH_PASSWORD 环境变量。请配置 .env 文件。")
        sys.exit(1)
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print(f"🔌 连接 {USER}@{SERVER} ...")
    client.connect(
        SERVER,
        username=USER,
        password=PASSWORD,
        timeout=15,
        allow_agent=False,
        look_for_keys=False,
    )
    print("✅ SSH 连接成功")
    return client


def run(client, cmd: str, timeout: int = 60) -> Tuple[str, str]:
    """在远程服务器执行命令，返回 (stdout, stderr)"""
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    return out.strip(), err.strip()


def run_print(
    client, cmd: str, desc: str = "", timeout: int = 60, max_lines: int = 30
) -> str:
    """执行命令并打印结果，返回 stdout"""
    out, err = run(client, cmd, timeout)
    if desc:
        print(f"\n--- {desc} ---")
    if out:
        lines = out.split("\n")
        print("\n".join(lines[:max_lines]))
        if len(lines) > max_lines:
            print(f"  ... (剩余 {len(lines) - max_lines} 行已截断)")
    if err:
        err_lines = err.split("\n")[:20]
        for line in err_lines:
            if line.strip():
                print(f"  [E] {line}")
    return out.strip()
