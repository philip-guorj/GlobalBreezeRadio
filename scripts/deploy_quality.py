#!/usr/bin/env python3
"""
部署电台质量管理工作流：
1. 上传 flag_slow_stations.py + 更新 api_server.py + station-manager.js
2. 执行标记不可用电台
3. 重启 API 服务
4. 验证结果

用法:
    python scripts/deploy_quality.py          # 完整部署
    python scripts/deploy_quality.py --flag   # 仅执行标记（已有脚本时）
    python scripts/deploy_quality.py --status # 查看不可用电台状态
"""
import os
import sys
import time
import argparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print, get_config

BACKEND_DIR = "/home/ubuntu/radio/backend"
API_HOME = "/home/ubuntu"
REMOTE_DIR = get_config()["remote_dir"]
WWW_DIR = REMOTE_DIR  # station-manager.js 直接在根目录


def upload_backend_file(client, local_name):
    """通过 SFTP 上传 backend 文件"""
    local_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        "server",
        local_name,
    )
    remote_path = f"{BACKEND_DIR}/{local_name}"
    sftp = client.open_sftp()
    print(f"📤 上传 {local_name} → {remote_path}")
    sftp.put(local_path, remote_path)
    sftp.chmod(remote_path, 0o755)
    sftp.close()
    print(f"✅ {local_name} 上传完成")


def upload_www_file(client, local_name):
    """通过 SFTP 上传 www 文件"""
    local_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        "www",
        local_name,
    )
    remote_path = f"{WWW_DIR}/{local_name}"
    sftp = client.open_sftp()
    print(f"📤 上传 {local_name} → {remote_path}")
    sftp.put(local_path, remote_path)
    sftp.chmod(remote_path, 0o644)
    sftp.close()
    print(f"✅ {local_name} 上传完成")


def full_deploy():
    """完整部署：上传文件 + 执行标记 + 重启 API"""
    client = get_ssh_client()

    # 1. 上传 flag_slow_stations.py
    upload_backend_file(client, "flag_slow_stations.py")

    # 2. 上传更新后的 api_server.py
    upload_backend_file(client, "api_server.py")

    # 3. 上传更新后的 station-manager.js
    upload_www_file(client, "station-manager.js")

    # 4. 同步到 API_HOME（systemd 服务运行路径）
    run_print(client, f"cp {BACKEND_DIR}/api_server.py {API_HOME}/", "同步 api_server.py 到 API_HOME")
    run_print(client, f"cp {BACKEND_DIR}/flag_slow_stations.py {API_HOME}/", "同步 flag_slow_stations.py 到 API_HOME")

    # 5. 执行标记脚本
    print("\n" + "=" * 50)
    print("🔍 执行电台质量标记...")
    print("=" * 50)
    run_print(
        client,
        f"cd {API_HOME} && python3 flag_slow_stations.py 2>&1",
        "标记不可用电台",
        timeout=120,
    )

    # 6. 重新生成 top100.json（过滤后的数据）
    print("\n" + "=" * 50)
    print("🔄 重新生成 top100.json...")
    print("=" * 50)
    run_print(client, f"cd {API_HOME} && python3 generate_top100.py 2>&1", "生成 top100.json")
    run_print(client, f"cp {BACKEND_DIR}/static/top100.json {API_HOME}/static/", "同步 top100.json 到 API_HOME")

    # 7. 重启 API 服务
    print("\n" + "=" * 50)
    print("🔄 重启 API 服务...")
    print("=" * 50)
    run_print(client, "sudo systemctl restart br-api.service", "重启 br-api.service")
    time.sleep(3)
    run_print(client, "systemctl is-active br-api.service", "验证服务状态")

    # 8. 验证 API
    print("\n" + "=" * 50)
    print("✅ 验证 API...")
    print("=" * 50)
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:8100/health 2>&1",
        "API health check",
    )
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:8100/api/v1/stats 2>&1",
        "API stats",
    )

    client.close()
    print("\n✅ 电台质量管理部署完成！")


def run_flag_only():
    """仅执行标记脚本（不重新部署文件）"""
    client = get_ssh_client()
    run_print(
        client,
        f"cd {API_HOME} && python3 flag_slow_stations.py 2>&1",
        "标记不可用电台",
        timeout=120,
    )
    # 重新生成 top100
    run_print(client, f"cd {API_HOME} && python3 generate_top100.py 2>&1", "生成 top100.json")
    run_print(client, f"cp {BACKEND_DIR}/static/top100.json {API_HOME}/static/", "同步 top100.json")
    # 重启 API（无需改代码, 但需要刷新 top100 缓存）
    run_print(client, "sudo systemctl restart br-api.service", "重启 API")
    client.close()


def check_status():
    """查看不可用电台状态"""
    client = get_ssh_client()
    run_print(
        client,
        "curl -s http://127.0.0.1:8100/api/v1/stats 2>&1 | python3 -m json.tool",
        "API 统计",
    )
    run_print(
        client,
        "psql -U postgres -d breezeradio -c "
        '"SELECT is_active, count(*) FROM stations GROUP BY is_active" 2>&1',
        "不可用电台统计",
    )
    run_print(
        client,
        "psql -U postgres -d breezeradio -c "
        '"SELECT id, name, delay_ms, is_active FROM stations WHERE is_active = false ORDER BY delay_ms DESC LIMIT 10" 2>&1',
        "延迟最高的不可用电台",
    )
    client.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="电台质量管理工作流")
    parser.add_argument("--flag", action="store_true", help="仅执行标记（不部署文件）")
    parser.add_argument("--status", action="store_true", help="查看不可用电台状态")
    args = parser.parse_args()

    if args.status:
        check_status()
    elif args.flag:
        run_flag_only()
    else:
        full_deploy()
