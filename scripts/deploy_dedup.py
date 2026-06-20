#!/usr/bin/env python3
"""
部署去重脚本到服务器并执行
"""
import argparse
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run


def main():
    parser = argparse.ArgumentParser(description='部署并执行去重脚本')
    parser.add_argument('--force', action='store_true', help='自动执行去重')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不执行')
    parser.add_argument('--name', help='只处理指定名称的电台')
    args = parser.parse_args()
    
    # 服务器地址
    server = os.environ.get("BR_SSH_SERVER", "43.159.51.5")
    os.environ["BR_SSH_SERVER"] = server
    if not os.getenv("BR_SSH_PASSWORD"):
        import getpass
        os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")
    
    print(f"连接服务器 {server}...")
    client = get_ssh_client()
    
    try:
        # 构建命令
        cmd_parts = ["cd /home/ubuntu/radio/backend && python3 dedup_stations.py"]
        if args.force:
            cmd_parts.append("--force")
        if args.dry_run:
            cmd_parts.append("--dry-run")
        if args.name:
            cmd_parts.append(f'--name "{args.name}"')
        
        cmd = " ".join(cmd_parts)
        
        # 上传脚本
        local_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dedup_stations.py")
        remote_path = "/home/ubuntu/radio/backend/dedup_stations.py"
        
        print(f"上传 {local_path} → {remote_path}...")
        sftp = client.open_sftp()
        sftp.put(local_path, remote_path)
        sftp.close()
        
        print(f"上传完成，执行: {cmd}")
        out, err = run(client, cmd)
        
        if out.strip():
            print("\n--- 输出 ---")
            print(out)
        if err.strip():
            print("\n--- 错误 ---")
            print(err)
        
        print("\n执行完成")
        
    finally:
        client.close()


if __name__ == '__main__':
    main()
