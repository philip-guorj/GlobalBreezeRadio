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
import time
from typing import Optional, Tuple

# Fix GBK console encoding on Windows
if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# 加载 .env（本地开发用）：按项目根目录定位，避免从不同 cwd 运行时读不到
try:
    from dotenv import load_dotenv

    load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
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


def get_db_password() -> str:
    """获取运维脚本使用的 DB 密码（显式 export 优先，其次本地 .env）。

    返回的是已做 shell 转义、可直接嵌入远端命令 ``PGPASSWORD={pw}`` 的值。
    未配置时直接报错，避免 psql 卡在密码提示。
    """
    import shlex

    pw = os.getenv("BR_DB_PASSWORD", "")
    if not pw:
        raise RuntimeError(
            "BR_DB_PASSWORD 未设置：请先 export BR_DB_PASSWORD=... 或在项目 .env 中配置"
        )
    return shlex.quote(pw)


def get_ssh_client(retries: int = 6, retry_delay: float = 3.0) -> "paramiko.SSHClient":
    """创建并返回已连接的 SSH 客户端（优先密钥登录，密码为空时走密钥）

    重试说明：到本服务器的 SSH 链路存在偶发的握手阶段阻断（表现为
    ``SSHException: No existing session``，TCP 与 HTTP 均正常），属瞬时故障。
    单次连接失败即中断整个发放流程代价过高（热更脚本会因此丢失已生成的包），
    故在此做有限次重试；重试耗尽后抛出最后一次异常，行为与原来一致。

    :param retries: 最大尝试次数（含首次），默认 6
    :param retry_delay: 失败后等待秒数，按尝试次数线性递增
    """
    import paramiko

    # 认证：优先密钥。
    #
    # 背景（2026-12-08）：服务器已关闭 PasswordAuthentication，仅允许 publickey。
    # 原逻辑 `key_filename = BR_SSH_KEY if not PASSWORD else None` 存在隐患：
    # 只要 .env 里还留着密码值，就会走密码认证而忽略密钥，关闭密码后全部脚本失效
    # （实测报 BadAuthenticationType: allowed types ['publickey']）。
    # 现改为：只要密钥文件存在就用密钥，与是否配置了密码无关。
    key_filename = os.getenv("BR_SSH_KEY") or os.path.expanduser("~/.ssh/rw-server")
    if not os.path.isfile(key_filename):
        key_filename = None
    # 有密钥时不再传密码：避免 paramiko 因密码认证被拒而多做一轮无谓尝试
    auth_password = None if key_filename else PASSWORD
    last_exc = None
    for attempt in range(1, max(1, retries) + 1):
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        print(f"🔌 连接 {USER}@{SERVER} ..." + (f"（第 {attempt}/{retries} 次尝试）" if attempt > 1 else ""))
        try:
            client.connect(
                SERVER,
                username=USER,
                password=auth_password,
                timeout=15,
                allow_agent=False,
                look_for_keys=False,
                key_filename=key_filename,
            )
            print("✅ SSH 连接成功")
            return client
        except Exception as e:
            last_exc = e
            try:
                client.close()
            except Exception:
                pass
            if attempt >= max(1, retries):
                break
            wait = retry_delay * attempt
            print(f"  ⚠️ SSH 连接失败（{type(e).__name__}: {e}），{wait:.0f}s 后重试")
            time.sleep(wait)
    raise last_exc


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
