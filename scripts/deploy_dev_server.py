# 快速部署 dev-server.js 代理服务

import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print
import time
import tempfile

LOCAL_DEV_SERVER = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dev-server.js"
)
REMOTE_DIR = "/var/www/breezeradio"


def deploy():
    """上传 dev-server.js 并重启 systemd 服务"""
    if not os.path.exists(LOCAL_DEV_SERVER):
        print(f"找不到本地 dev-server.js: {LOCAL_DEV_SERVER}")
        return False
    
    client = get_ssh_client()
    sftp = client.open_sftp()
    
    # 1. 上传 dev-server.js
    remote_path = f"{REMOTE_DIR}/dev-server.js"
    print(f"上传 dev-server.js ({os.path.getsize(LOCAL_DEV_SERVER)} bytes)")
    sftp.put(LOCAL_DEV_SERVER, remote_path)
    sftp.chmod(remote_path, 0o755)
    sftp.close()
    print("上传完成")
    
    # 2. 跳过 npm install（依赖应该已经安装）
    print("跳过 npm install（假设依赖已安装）")
    
    # 3. 重启 systemd 服务
    print("重启 br-dev-server 服务 ...")
    run_print(client, "sudo systemctl restart br-dev-server.service 2>&1", "systemd 重启", timeout=60)
    time.sleep(5)
    
    # 4. 验证
    run_print(client, "sudo systemctl status br-dev-server.service 2>&1 | head -10", "服务状态", timeout=30)
    run_print(
        client,
        "curl -s --connect-timeout 5 http://127.0.0.1:3000/health 2>&1 || echo '[FAIL] 无响应'",
        "健康检查 (port 3000)",
        timeout=20,
    )
    
    # 5. 代理功能测试
    run_print(
        client,
        f"curl -s --connect-timeout 10 'http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3' -o /dev/null -w 'HTTP_CODE:%{{http_code}} CONTENT_TYPE:%{{content_type}} SIZE:%{{size_download}}' 2>&1",
        "代理功能测试",
        timeout=20,
    )
    
    client.close()
    print("\n代理部署完成")
    return True


if __name__ == "__main__":
    deploy()
