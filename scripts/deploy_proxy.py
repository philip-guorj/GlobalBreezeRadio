#!/usr/bin/env python3
"""
部署/重启代理服务器 (dev-server.js via systemd)
替代老的 PM2 方案

用法:
    python scripts/deploy_proxy.py deploy     # 上传 dev-server.js + 重启 systemd
    python scripts/deploy_proxy.py restart    # 仅重启 systemd
    python scripts/deploy_proxy.py status     # 查看代理状态
    python scripts/deploy_proxy.py logs       # 查看日志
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


def deploy():
    """上传 dev-server.js 并重启 systemd 服务"""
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

    # 2. npm install（确保依赖最新）
    print("\n📦 更新依赖 ...")
    run_print(client, f"cd {REMOTE_DIR} && npm install 2>&1 | tail -3", "npm install")

    # 3. 重启 systemd 服务
    print("\n🔄 重启 br-dev-server 服务 ...")
    run_print(client, "sudo systemctl restart br-dev-server.service 2>&1", "systemd 重启")
    time.sleep(3)

    # 4. 验证
    run_print(client, "sudo systemctl status br-dev-server.service 2>&1 | head -10", "服务状态")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '[FAIL] 无响应'",
        "健康检查 (port 3000)",
    )

    # 5. 代理功能测试
    run_print(
        client,
        "curl -s --connect-timeout 10 'http://127.0.0.1:3000/proxy/page?url=http%3A%2F%2Fwww.cnr.cn%2F' 2>/dev/null | head -c 200",
        "CNR 页面代理测试",
    )

    client.close()
    print("\n✅ 代理部署完成")


def restart():
    """仅重启 systemd 服务"""
    client = get_ssh_client()
    run_print(client, "sudo systemctl restart br-dev-server.service 2>&1", "重启 systemd")
    time.sleep(3)
    run_print(client, "sudo systemctl status br-dev-server.service 2>&1 | head -10", "服务状态")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '[FAIL] 无响应'",
        "健康检查",
    )
    client.close()
    print("\n✅ 代理重启完成")


def status():
    """查看代理状态"""
    client = get_ssh_client()
    run_print(client, "sudo systemctl status br-dev-server.service 2>&1 | head -15", "代理服务状态")
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '无响应'",
        "健康检查",
    )
    run_print(client, "ss -tlnp | grep 3000 || echo '3000 端口未监听'", "端口监听")
    client.close()


def logs():
    """查看代理日志"""
    client = get_ssh_client()
    run_print(client, "tail -50 /var/log/br-dev-server.log 2>/dev/null || echo '日志文件不存在'", "dev-server 日志")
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
