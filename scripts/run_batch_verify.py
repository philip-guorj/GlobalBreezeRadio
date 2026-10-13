#!/usr/bin/env python3
"""上传批量验证脚本(用curl)到服务器并执行"""
import sys, os, json

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.ssh_client import get_ssh_client
from dotenv import load_dotenv
load_dotenv()


def main():
    client = get_ssh_client()
    sftp = client.open_sftp()

    local_script = os.path.join(PROJECT_ROOT, "scripts", "azuracast_batch_verify.py")
    remote_script = "/home/ubuntu/azuracast_batch_verify.py"
    sftp.put(local_script, remote_script)
    ls = os.path.getsize(local_script)
    rs = sftp.stat(remote_script).st_size
    assert ls == rs, f"size mismatch {ls} vs {rs}"
    print(f"[OK] 已上传 ({ls} bytes)")

    print("\n" + "=" * 60)
    print("  执行批量验证 (curl版, 可能较慢)...")
    print("=" * 60)

    stdin, stdout, stderr = client.exec_command(
        "cd /home/ubuntu && python3 azuracast_batch_verify.py 2>&1",
        timeout=3600
    )
    exit_status = stdout.channel.recv_exit_status()
    output = stdout.read().decode("utf-8", errors="replace")
    err_output = stderr.read().decode("utf-8", errors="replace")

    print(output)
    if err_output.strip():
        print(f"\n[STDERR]:\n{err_output}")

    print(f"\n[OK] exit code: {exit_status}")

    # 下载结果
    for remote_f in ["/home/ubuntu/azuracast_batch_results.json", "/home/ubuntu/azuracast_hosts_cache.json"]:
        try:
            sftp.stat(remote_f)
            with sftp.open(remote_f, "r") as f:
                data = json.load(f)
            local_f = os.path.join(PROJECT_ROOT, "scripts", os.path.basename(remote_f))
            with open(local_f, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            print(f"[OK] 下载: {local_f}")
        except: pass

    sftp.remove(remote_script)
    sftp.close()
    client.close()


if __name__ == "__main__":
    main()
