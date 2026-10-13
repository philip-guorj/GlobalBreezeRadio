#!/usr/bin/env python3
"""部署 EPG 系统到服务器"""
import sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from scripts.ssh_client import get_ssh_client, run
from dotenv import load_dotenv
load_dotenv()

SERVER_FILES = [
    ("server/api_server.py", "/home/ubuntu/api_server.py"),
    ("server/epg_fetcher.py", "/home/ubuntu/epg_fetcher.py"),
    ("server/epg_update.py", "/home/ubuntu/epg_update.py"),
    ("server/epg_adapters.py", "/home/ubuntu/server/epg_adapters.py"),
]

def main():
    client = get_ssh_client()
    sftp = client.open_sftp()

    print("=" * 60)
    print("部署 EPG 系统到服务器")
    print("=" * 60)

    # 1) 确保目标目录存在
    try: sftp.stat("/home/ubuntu/server")
    except: sftp.mkdir("/home/ubuntu/server")

    # 2) 上传文件
    for local_rel, remote_abs in SERVER_FILES:
        local = os.path.join(ROOT, local_rel)
        if not os.path.exists(local):
            print(f"  [?] 跳过 {local_rel}（不存在）")
            continue
        sftp.put(local, remote_abs)
        ls = os.path.getsize(local)
        rs = sftp.stat(remote_abs).st_size
        if ls == rs:
            print(f"  [OK] {local_rel:35s} → {os.path.basename(remote_abs)} ({ls}b)")
        else:
            print(f"  [X]  {local_rel}: 大小不匹配 {ls} vs {rs}")
            sys.exit(1)

    # 3) 创建 DB 表（如果不存在）
    print("\n  创建/验证 station_schedules 表...")
    out, err = run(client, """psql -U br_admin -d radiobreeze -c "
        CREATE TABLE IF NOT EXISTS station_schedules (
            id SERIAL PRIMARY KEY,
            station_uuid UUID UNIQUE NOT NULL REFERENCES stations(station_uuid) ON DELETE CASCADE,
            description TEXT DEFAULT '',
            programs JSONB DEFAULT '[]'::jsonb,
            timezone VARCHAR(50) DEFAULT 'UTC',
            source VARCHAR(30) DEFAULT '',
            source_url TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        );
    " 2>&1""", timeout=10)
    print(out[:200] if out else "  [OK] 表已存在")

    # 4) 重启 br-api
    password = os.getenv("BR_SSH_PASSWORD", "")
    print("\n  重启 br-api...")
    stdin, stdout, stderr = client.exec_command("sudo -S systemctl restart br-api")
    stdin.write(password + "\n")
    stdin.flush()
    stdout.channel.recv_exit_status()
    print("  [OK] 服务已重启")

    import time; time.sleep(3)

    # 5) 检查健康
    out, err = run(client, 'curl -s --max-time 5 http://localhost:8100/health 2>/dev/null', timeout=10)
    if out:
        print(f"  [OK] 健康检查: {out[:80]}")
    else:
        print(f"  [?] 健康检查无响应（可能没有 /health 端点）")
        out2, err2 = run(client, 'curl -s --max-time 5 http://localhost:8100/ 2>/dev/null', timeout=10)
        if out2: print(f"  [OK] 根路由: {out2[:80]}")

    # 6) 测试 EPG 端点
    print("\n  测试 EPG 端点（从数据库找一个有 EPG 数据的电台）...")
    out, err = run(client, """psql -U br_admin -d radiobreeze -c "
        SELECT station_uuid FROM station_schedules LIMIT 1
    " -t -A 2>/dev/null""", timeout=10)
    if out and out.strip():
        uuid = out.strip()
        out2, err2 = run(client,
            f'curl -s --max-time 5 "http://localhost:8100/api/v1/station/{uuid}/epg-now" 2>/dev/null',
            timeout=10)
        print(f"  EPG now 响应: {out2[:200] if out2 else '空'}")
    else:
        print("  [--] 数据库中暂无 EPG 数据，跳过端点测试")

    sftp.close()
    client.close()
    print("\n[OK] 部署完成！")


if __name__ == "__main__":
    main()
