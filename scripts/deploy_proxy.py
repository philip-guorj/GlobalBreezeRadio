#!/usr/bin/env python3
"""
部署/重启代理服务器 (dev-server.js via PM2)
替代 scripts/fix_proxy*.py 系列

用法:
    python scripts/deploy_proxy.py deploy     # 上传 dev-server.js + 重启 PM2
    python scripts/deploy_proxy.py restart    # 仅重启 PM2
    python scripts/deploy_proxy.py status     # 查看代理状态
    python scripts/deploy_proxy.py logs       # 查看 PM2 日志
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print, get_config

LOCAL_DEV_SERVER = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dev-server.js"
)
REMOTE_DIR = get_config()["remote_dir"]
PM2_CMD = f"cd {REMOTE_DIR} && npx pm2"


def deploy():
    """上传 dev-server.js 并重启 PM2 控制台"""
    if not os.path.exists(LOCAL_DEV_SERVER):
        print(f"❌ 找不到本地 dev-server.js")
        print(f"   期待路径: {LOCAL_DEV_SERVER}")
        sys.exit(1)

    client = get_ssh_client()
    sftp = client.open_sftp()

    # 1. 上传 dev-server.js
    remote_path = f"{REMOTE_DIR}/dev-server.js"
    print(f"📤 上传 dev-server.js ({os.path.getsize(LOCAL_DEV_SERVER)} bytes)")
    print(f"    → {remote_path}")
    sftp.put(LOCAL_DEV_SERVER, remote_path)
    sftp.chmod(remote_path, 0o755)
    sftp.close()
    print("✅ 上传完成")

    # 2. 重启 PM2
    print("\n🔄 重启 PM2 ...")
    run_print(
        client,
        f"{PM2_CMD} restart dev-server 2>&1 || {PM2_CMD} start dev-server.js --name dev-server 2>&1",
        "PM2 重启",
    )
    time.sleep(3)

    # 3. 验证
    run_print(client, f"{PM2_CMD} list 2>&1", "PM2 进程列表")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '[FAIL] 无响应'",
        "验证代理 (port 3000)",
    )

    # 4. 公网验证
    test_url = "https%3A%2F%2Fstream-113.zeno.fm%2F7c6y1pb6u0hvv%3Fzs%3D1"
    run_print(
        client,
        f"curl -sI --connect-timeout 10 'http://localhost:3000/proxy/audio?url={test_url}' 2>&1 | head -10",
        "代理功能测试",
    )

    client.close()
    print("\n✅ 代理部署完成")


def restart():
    """仅重启 PM2 代理"""
    client = get_ssh_client()
    run_print(client, f"{PM2_CMD} restart dev-server 2>&1", "重启 PM2")
    time.sleep(3)
    run_print(client, f"{PM2_CMD} list 2>&1", "PM2 状态")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '[FAIL] 无响应'",
        "验证代理",
    )
    client.close()
    print("\n✅ 代理重启完成")


def status():
    """查看代理状态"""
    client = get_ssh_client()
    run_print(client, f"{PM2_CMD} list 2>&1", "PM2 进程列表")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '无响应'",
        "代理健康检查",
    )
    run_print(client, "ss -tlnp | grep 3000 || echo '3000 端口未监听'", "端口监听")
    client.close()


def logs():
    """查看代理日志"""
    client = get_ssh_client()
    run_print(client, f"{PM2_CMD} logs dev-server --lines 50 --nostream 2>&1", "PM2 日志")
    client.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法:")
        print("  python scripts/deploy_proxy.py deploy     # 上传 + 重启")
        print("  python scripts/deploy_proxy.py restart    # 仅重启")
        print("  python scripts/deploy_proxy.py status     # 查看状态")
        print("  python scripts/deploy_proxy.py logs       # 查看日志")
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
