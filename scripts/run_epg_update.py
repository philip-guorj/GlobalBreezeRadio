#!/usr/bin/env python3
"""在服务器上运行 EPG 更新并返回结果"""
import sys, os, json, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from scripts.ssh_client import get_ssh_client, run

def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--type", default="azuracast", choices=["azuracast", "qingting", "all"])
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    client = get_ssh_client()
    print("=" * 60)
    print(f"运行 EPG 更新: type={args.type}" + (" (DRY RUN)" if args.dry_run else ""))
    print("=" * 60)

    cmd_parts = ["python3 /home/ubuntu/epg_update.py"]
    if args.type != "all":
        cmd_parts.append(f"--type {args.type}")
    if args.dry_run:
        cmd_parts.append("--dry-run")
    cmd = " ".join(cmd_parts)

    print(f"  $ {cmd}")
    print()

    # 用 run() 执行，超时 120 秒
    start = time.time()
    out, err = run(client, cmd, timeout=120)
    elapsed = time.time() - start

    print(f"耗时: {elapsed:.1f}s")
    print()
    if out:
        print("STDOUT:")
        print(out[-3000:] if len(out) > 3000 else out)
    if err:
        print("STDERR:")
        print(err[-1000:] if len(err) > 1000 else err)

    client.close()
    print(f"\n[完成] 耗时 {elapsed:.1f}s")


if __name__ == "__main__":
    main()
