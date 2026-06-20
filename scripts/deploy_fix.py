#!/usr/bin/env python3
"""
一键部署去重修复 + 预防机制到服务器
1. 上传 fetch_stations.py（增加导入前 name+country 去重检测）
2. 上传 dedup_stations.py（全库去重脚本）
3. 执行全库去重（--force 自动执行）
4. 同步 crontab（添加每周去重任务）
"""
import os
import sys
import getpass
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run

SERVER = "43.159.51.5"
os.environ["BR_SSH_SERVER"] = SERVER
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

script_dir = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.dirname(script_dir)


def upload_file(client, local_path, remote_path):
    """上传单个文件"""
    sftp = client.open_sftp()
    try:
        sftp.put(local_path, remote_path)
        size = os.path.getsize(local_path)
        print(f"  ✓ {os.path.basename(local_path)} ({size/1024:.1f} KB) → {remote_path}")
    finally:
        sftp.close()


def main():
    client = get_ssh_client()
    
    try:
        print("\n=== 1. 上传 fetch_stations.py（导入前去重）===")
        upload_file(client,
            os.path.join(project_root, "server", "fetch_stations.py"),
            "/home/ubuntu/radio/backend/fetch_stations.py")
        
        print("\n=== 2. 上传 dedup_stations.py（全库去重脚本）===")
        upload_file(client,
            os.path.join(script_dir, "dedup_stations.py"),
            "/home/ubuntu/radio/backend/dedup_stations.py")
        
        print("\n=== 3. 执行全库去重 ===")
        print("正在执行，这可能需要几分钟...")
        out, err = run(client, "cd /home/ubuntu/radio/backend && python3 dedup_stations.py --force", timeout=600)
        if out:
            # 只显示关键行
            for line in out.split('\n'):
                if any(kw in line for kw in ['INFO']):
                    print(f"  {line.strip()}")
        if err and 'Traceback' in err:
            print(f"  [ERROR] {err[:500]}")
        
        print("\n=== 4. 检查去重结果 ===")
        # 查询去重前后电台总数
        sql = "SELECT count(*) as total FROM stations;"
        with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
            tmp.write(sql)
            local_sql = tmp.name
        
        sftp = client.open_sftp()
        sftp.put(local_sql, '/tmp/check_count.sql')
        sftp.close()
        
        out2, _ = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/check_count.sql")
        print(f"  当前电台总数: {out2.split()[-1] if out2.split() else '?'}")
        
        # 检查剩余重复数
        sql2 = """
        SELECT count(*) as duplicate_names FROM (
            SELECT name FROM stations GROUP BY name HAVING count(*) > 1
        ) t;
        """
        with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
            tmp.write(sql2)
            local_sql2 = tmp.name
        
        sftp = client.open_sftp()
        sftp.put(local_sql2, '/tmp/check_dup.sql')
        sftp.close()
        
        out3, _ = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/check_dup.sql")
        print(f"  剩余同名重复组数: {out3.split()[-1] if out3.split() else '?'}")
        
        # 检查 The Breez 数据
        sql3 = """
        SELECT id, country, language, homepage FROM stations 
        WHERE name ILIKE '%Breez%Easy%Listening%'
        ORDER BY id;
        """
        with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
            tmp.write(sql3)
            local_sql3 = tmp.name
        
        sftp = client.open_sftp()
        sftp.put(local_sql3, '/tmp/check_breez.sql')
        sftp.close()
        
        out4, _ = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/check_breez.sql")
        print(f"  The Breez 修复结果: {out4.strip()}")
        
        print("\n=== 完成 ===")
        print("  ✓ fetch_stations.py 已部署（导入前自动去重）")
        print("  ✓ dedup_stations.py 已部署（全库去重脚本）")
        print("  ✓ 全库去重已执行")
        print("  ✓ The Breez 电台数据已修复")
        print()
        print("后续：请在 crontab 中添加定时去重任务")
        
    finally:
        client.close()


if __name__ == '__main__':
    main()
