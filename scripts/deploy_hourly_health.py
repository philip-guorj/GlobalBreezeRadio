#!/usr/bin/env python3
"""
部署 hourly_health.py 到服务器，配置 crontab 每小时执行

用法:
    python scripts/deploy_hourly_health.py deploy    # 上传 + 配置 crontab + 首次验证
    python scripts/deploy_hourly_health.py status    # 查看 crontab + 日志
    python scripts/deploy_hourly_health.py logs      # 查看日志
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print, get_config

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CRONTAB_LINE = ("55 * * * * /usr/bin/python3 /home/ubuntu/hourly_health.py "
                ">> /var/log/br-hourly-health.log 2>&1")


def upload_file(sftp, local_path, remote_path, mode=0o755):
    print(f"  ↑ {local_path} → {remote_path}")
    sftp.put(local_path, remote_path)
    sftp.chmod(remote_path, mode)
    print(f"  ✅ {os.path.basename(local_path)} ({os.path.getsize(local_path)} bytes)")


def deploy():
    client = get_ssh_client()
    sftp = client.open_sftp()

    try:
        # 1. 上传 hourly_health.py → /home/ubuntu/
        print(f"\n{'='*60}")
        print("  上传 hourly_health.py → /home/ubuntu/hourly_health.py")
        print(f"{'='*60}")
        local_hourly = os.path.join(LOCAL_DIR, "server", "hourly_health.py")
        upload_file(sftp, local_hourly, "/home/ubuntu/hourly_health.py")

        # 2. 上传 send_mail.py（确保最新版本在服务器上）
        print(f"\n{'='*60}")
        print("  上传 send_mail.py → /home/ubuntu/send_mail.py")
        print(f"{'='*60}")
        local_mail = os.path.join(LOCAL_DIR, "scripts", "send_mail.py")
        upload_file(sftp, local_mail, "/home/ubuntu/send_mail.py")

        # 3. 配置 crontab
        print(f"\n{'='*60}")
        print("  配置 crontab (每小时执行)")
        print(f"{'='*60}")
        # 检查是否已存在，避免重复添加
        chk = run_print(client, "crontab -l 2>/dev/null | grep hourly_health || echo 'NOT_FOUND'", "检查现有 crontab")
        if "NOT_FOUND" in chk:
            # 添加 crontab 条目
            run_print(
                client,
                f'(crontab -l 2>/dev/null; echo "{CRONTAB_LINE}") | crontab -',
                "添加 crontab 条目",
            )
            print("✅ crontab 已添加")
        else:
            print("ℹ️ crontab 条目已存在，跳过")

        # 确认 crontab
        run_print(client, "crontab -l | grep hourly", "当前 crontab 配置")

        # 5. 预创建日志文件（crontab 以 ubuntu 用户运行，/var/log/ 需要 root 写权限）
        print(f"\n{'='*60}")
        print("  预创建日志文件")
        print(f"{'='*60}")
        run_print(
            client,
            "sudo touch /var/log/br-hourly-health.log && sudo chmod 666 /var/log/br-hourly-health.log && ls -la /var/log/br-hourly-health.log",
            "创建日志文件 (666)",
        )

        sftp.close()

        # 4. 首次执行验证
        print(f"\n{'='*60}")
        print("  首次执行验证")
        print(f"{'='*60}")
        from scripts.ssh_client import run
        out, err = run(
            client,
            "cd /home/ubuntu && python3 hourly_health.py 2>&1 | cat",
            timeout=120,
        )
        print(out[-1500:] if len(out) > 1500 else out)
        if err:
            print(f"[E] {err[:500]}")

        print(f"\n{'='*60}")
        print("✅ 部署完成！每小时整点自动执行")
        print(f"   日志: /var/log/br-hourly-health.log")
        print(f"{'='*60}")

    finally:
        sftp.close()
        client.close()


def status():
    """查看 crontab 配置和最近日志"""
    client = get_ssh_client()
    try:
        run_print(client, "crontab -l | grep hourly", "crontab 配置")
        run_print(client, "ls -la /tmp/br-hourly-state.json 2>/dev/null && cat /tmp/br-hourly-state.json || echo '状态文件不存在'", "状态文件")
        run_print(client, "tail -30 /var/log/br-hourly-health.log 2>/dev/null || echo '日志文件不存在'", "最近日志")
    finally:
        client.close()


def logs():
    """查看全部日志"""
    client = get_ssh_client()
    try:
        run_print(client, "cat /var/log/br-hourly-health.log 2>/dev/null || echo '日志文件不存在'", "全部日志", max_lines=200)
    finally:
        client.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法:")
        print("  python scripts/deploy_hourly_health.py deploy    # 上传 + 配置 + 验证")
        print("  python scripts/deploy_hourly_health.py status    # 查看状态")
        print("  python scripts/deploy_hourly_health.py logs      # 查看日志")
        sys.exit(1)
    action = sys.argv[1]
    actions = {
        "deploy": deploy,
        "status": status,
        "logs": logs,
    }
    if action in actions:
        actions[action]()
    else:
        print(f"未知操作: {action}")
        sys.exit(1)
