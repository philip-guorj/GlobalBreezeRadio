#!/usr/bin/env python3
"""上传更新后的 daily_report.py 到服务器，在服务器端生成报告并发送邮件"""
import os, sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def upload_file(sftp, local_path, remote_path):
    print(f"  ↑ {local_path} → {remote_path}")
    sftp.put(local_path, remote_path)
    print(f"  ✅ {os.path.basename(local_path)} 上传完成")


def main():
    client = get_ssh_client()
    sftp = client.open_sftp()

    try:
        # 1. 上传 daily_report.py 到服务器
        print(f"\n{'='*60}")
        print("  上传 daily_report.py → /home/ubuntu/daily_report.py")
        print(f"{'='*60}")
        local_daily = os.path.join(LOCAL_DIR, "scripts", "daily_report.py")
        upload_file(sftp, local_daily, "/home/ubuntu/daily_report.py")

        # 2. 上传 run_daily_report_server.py（已更新）到 /home/ubuntu/
        print(f"\n{'='*60}")
        print("  上传 run_daily_report_server.py → /home/ubuntu/run_daily_report_server.py")
        print(f"{'='*60}")

        # 3. 在服务器上运行报告生成（强制，跳过防重复检查）
        print(f"\n{'='*60}")
        print("  执行服务器端报告生成 + 邮件发送")
        print(f"{'='*60}")
        out, err = run_print(
            client,
            "cd /home/ubuntu && python3 run_daily_report_server.py --force 2>&1",
            "生成报告 + 发送邮件",
        )

        print(f"\n{'='*60}")
        print("✅ 完成！")
        print(f"{'='*60}")

    finally:
        sftp.close()
        client.close()


if __name__ == "__main__":
    main()
