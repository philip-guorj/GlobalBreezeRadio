#!/usr/bin/env python3
"""
部署音频特征分析模块 — 三步走：
  1. 运行 SQL 迁移（ALTER TABLE + CREATE TABLE）
  2. 上传 Python 脚本到服务器
  3. 重启 API 服务
  4. 更新 crontab（由 install_crontab.py 独立完成）

用法:
  python deploy/deploy_audio_analysis.py
"""
import os, sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print

SERVER_BACKEND = "/home/ubuntu/radio/backend"
SQL_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server", "migrate_audio_features.sql")
FILES_TO_UPLOAD = [
    "server/analyze_audio_content.py",
    "server/compute_user_preferences.py",
    "server/migrate_audio_features.sql",
    "api_server_v2.py",
]


def upload_file(sftp, local_path, remote_dir):
    """上传单个文件到服务器"""
    basename = os.path.basename(local_path)
    remote_path = f"{remote_dir}/{basename}"
    print(f"  ↑ {basename}")
    sftp.put(local_path, remote_path)


def main():
    client = get_ssh_client()

    # Step 1: 运行 SQL 迁移
    print("\n=== Step 1: SQL 迁移 ===")
    if not os.path.exists(SQL_FILE):
        print(f"❌ 找不到 SQL 迁移文件: {SQL_FILE}")
        sys.exit(1)

    with open(SQL_FILE, "r", encoding="utf-8") as f:
        sql_content = f.read()

    print(f"  迁移文件: {SQL_FILE}")
    print(f"  SQL: {len(sql_content)} 字节")

    # 通过 psql 超级用户执行
    cmd = f"sudo -u postgres psql -d radiobreeze << 'SQLEOF'\n{sql_content}\nSQLEOF"
    stdin, stdout, stderr = client.exec_command(cmd, timeout=30)
    out = (stdout.read() + stderr.read()).decode("utf-8", errors="replace")
    if out.strip():
        for line in out.strip().split("\n"):
            print(f"  {line}")
    print("  ✅ SQL 迁移完成")

    # Step 2: 验证字段已添加
    print("\n=== Step 2: 验证字段 ===")
    run_print(client,
        "sudo -u postgres psql -d radiobreeze -c "
        "\"SELECT column_name FROM information_schema.columns "
        "WHERE table_name='stations' AND column_name LIKE 'audio_%'\"",
        "stations 音频字段")

    run_print(client,
        "sudo -u postgres psql -d radiobreeze -c "
        "\"SELECT count(*) FROM information_schema.tables "
        "WHERE table_name='user_preferences'\"",
        "user_preferences 表")

    # Step 3: 上传 Python 脚本到 /home/ubuntu/radio/backend/
    print("\n=== Step 3: 上传 Python 脚本 ===")
    sftp = client.open_sftp()

    for rel_path in FILES_TO_UPLOAD:
        local = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), rel_path)
        if os.path.exists(local):
            if rel_path == "api_server_v2.py":
                upload_file(sftp, local, SERVER_BACKEND)
            else:
                upload_file(sftp, local, SERVER_BACKEND)
        else:
            print(f"  ⚠️  找不到本地文件: {local}")

    sftp.close()
    print("  ✅ 文件上传完成")

    # Step 4: 设置执行权限
    print("\n=== Step 4: 设置执行权限 ===")
    run_print(client,
        f"chmod +x {SERVER_BACKEND}/analyze_audio_content.py "
        f"{SERVER_BACKEND}/compute_user_preferences.py",
        "设置执行权限")

    # Step 5: 重启 API 服务
    print("\n=== Step 5: 重启 API 服务 ===")
    run_print(client, "sudo systemctl restart br-api", "重启 br-api")
    run_print(client, "sudo systemctl status br-api --no-pager | head -10", "br-api 状态")

    # Step 6: 验证新端点
    print("\n=== Step 6: 验证 API ===")
    run_print(client,
        "curl -s http://localhost:8100/health | python3 -m json.tool",
        "健康检查")

    client.close()

    print("\n" + "=" * 50)
    print("  ✅ 音频特征分析模块部署完成！")
    print("")
    print("  接下来请运行:")
    print("    python deploy/install_crontab.py   # 安装定时任务")
    print("")
    print("  首次运行（批量分析所有电台，约需1-2小时）:")
    print("    ssh ubuntu@43.159.51.5")
    print("    cd /home/ubuntu/radio/backend")
    print("    python3 analyze_audio_content.py --workers 10 --limit 500")
    print("=" * 50)


if __name__ == "__main__":
    main()
