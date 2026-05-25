#!/usr/bin/env python3
"""
部署/重启 API 服务器 (api_server.py)
替代根目录 _fix_server*.py 系列脚本

用法:
    python scripts/deploy_api.py deploy     # 复制最新代码 + 重启
    python scripts/deploy_api.py restart    # 仅重启服务
    python scripts/deploy_api.py status     # 查看服务状态
    python scripts/deploy_api.py logs       # 查看日志
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

BACKEND_DIR = "/home/ubuntu/radio/backend"
API_HOME = "/home/ubuntu"


def deploy():
    """复制最新代码并重新生成 top100.json，重启服务"""
    client = get_ssh_client()

    # 1. 复制所有 backend 文件到 /home/ubuntu/
    run_print(client, f"cp {BACKEND_DIR}/api_server.py {API_HOME}/", "复制 api_server.py")
    run_print(client, f"cp {BACKEND_DIR}/generate_top100.py {API_HOME}/", "复制 generate_top100.py")
    run_print(client, f"cp {BACKEND_DIR}/db_config.py {API_HOME}/", "复制 db_config.py")
    run_print(client, f"rm -rf {API_HOME}/static", "清除旧 static")
    run_print(client, f"cp -r {BACKEND_DIR}/static {API_HOME}/", "复制 static 目录")

    # 2. 重新生成 top100.json
    run_print(client, f"cd {API_HOME} && python3 generate_top100.py 2>&1", "重新生成 top100.json")

    # 3. 重启 systemd 服务
    run_print(client, "sudo systemctl restart br-api.service", "重启 br-api.service")
    time.sleep(2)
    status = run_print(client, "systemctl is-active br-api.service", "验证服务状态")
    run_print(client, "ps aux | grep api_server.py | grep -v grep", "API 进程")

    # 4. 验证 API 可用
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:8100/api/v1/stations/top100 2>&1 | "
        'python3 -c "import sys,json; d=json.load(sys.stdin); '
        'print(f\'OK: {d.get(\\"count\\",0)} stations, delay_stats: {\\"delay_stats\\" in d}\')" 2>&1 || echo "验证失败"',
        "验证 API 返回",
    )

    client.close()
    print("\n✅ API 部署完成")


def restart():
    """仅重启 API 服务"""
    client = get_ssh_client()
    run_print(client, "sudo systemctl restart br-api.service", "重启 br-api.service")
    time.sleep(2)
    status = run_print(client, "systemctl status br-api.service --no-pager | head -15", "服务状态")
    client.close()
    if "active (running)" in status:
        print("\n✅ API 重启成功")
    else:
        print("\n⚠️  API 状态异常，请检查")
        sys.exit(1)


def status():
    """查看 API 服务状态"""
    client = get_ssh_client()
    print("=" * 50)
    print("API 服务状态报告")
    print("=" * 50)
    run_print(client, "systemctl status br-api.service --no-pager | head -20", "br-api 状态")
    run_print(client, "curl -s --connect-timeout 5 http://127.0.0.1:8100/health 2>&1 || echo 'NO RESPONSE'", "API 端口 (8100)")
    run_print(client, "tail -5 /home/ubuntu/api_server.log 2>&1 || echo '无日志'", "最新日志")
    client.close()


def logs():
    """查看 API 日志"""
    client = get_ssh_client()
    out, _ = run_print(client, f"tail -50 {API_HOME}/api_server.log", "API 日志（最近50行）")
    if not out:
        run_print(client, "sudo journalctl -u br-api.service --no-pager -n 50", "systemd 日志")
    client.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法:")
        print("  python scripts/deploy_api.py deploy     # 完整部署")
        print("  python scripts/deploy_api.py restart    # 仅重启")
        print("  python scripts/deploy_api.py status     # 查看状态")
        print("  python scripts/deploy_api.py logs       # 查看日志")
        sys.exit(1)
    action = sys.argv[1]
    actions = {
        "deploy": deploy,
        "restart": restart,
        "status": status,
        "logs": logs,
    }
    if action in actions:
        actions[action]()
    else:
        print(f"未知操作: {action}")
        sys.exit(1)
