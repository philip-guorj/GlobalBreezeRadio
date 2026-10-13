#!/usr/bin/env python3
"""上传更新后的诊断脚本到服务器并执行"""
import sys, os

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client
from dotenv import load_dotenv
load_dotenv()


def main():
    client = get_ssh_client()
    sftp = client.open_sftp()

    local_script = os.path.join(PROJECT_ROOT, "scripts", "debug_azuracast_db.py")
    remote_script = "/home/ubuntu/debug_azuracast_db.py"
    sftp.put(local_script, remote_script)
    print("[OK] 已上传诊断脚本")

    print("\n" + "=" * 60)
    print("  在服务器上执行诊断 (Python DB-API)...")
    print("=" * 60)
    stdin, stdout, stderr = client.exec_command(
        "cd /home/ubuntu && python3 debug_azuracast_db.py 2>&1",
        timeout=120
    )
    exit_status = stdout.channel.recv_exit_status()
    output = stdout.read().decode("utf-8", errors="replace")
    err_output = stderr.read().decode("utf-8", errors="replace")

    print(output)
    if err_output.strip():
        print(f"\n[STDERR]:\n{err_output}")

    print(f"\n[OK] 诊断完成 (exit code: {exit_status})")

    sftp.remove(remote_script)
    sftp.close()
    client.close()


if __name__ == "__main__":
    main()
