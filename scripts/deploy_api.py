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
from scripts.ssh_client import get_ssh_client, run, run_print

BACKEND_DIR = "/home/ubuntu/radio/backend"
API_HOME = "/home/ubuntu"

# 从本地 .env 读取指定前缀的环境变量
def _load_env_keys(prefix="BR_AI_"):
    """读取 .env 中所有以 prefix 开头的键值对"""
    env_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env")
    if not os.path.exists(env_path):
        print("⚠️ 未找到 .env 文件，跳过 API Key 注入")
        return {}
    keys = {}
    with open(env_path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" in line and line.startswith(prefix):
                k, v = line.split("=", 1)
                keys[k.strip()] = v.strip()
    return keys


def _inject_env_keys(client, keys):
    """在 systemd service 中注入多个环境变量（跳过已存在的）"""
    if not keys:
        return
    # 检查哪些 key 已存在
    existing = set()
    for k in keys:
        out, _ = run(client, fr"grep -q '^{k}=' /etc/systemd/system/br-api.service 2>/dev/null && echo 'EXISTS' || echo 'MISSING'")
        if out and "EXISTS" in out:
            existing.add(k)
    if len(existing) == len(keys):
        print(f"  → 所有 BR_AI_* 环境变量已在 service 中，跳过")
        return
    # 逐个注入缺失的 key
    for k, v in keys.items():
        if k in existing:
            print(f"  → {k} 已在 service 中，跳过")
            continue
        cmd = (
            f"sudo sed -i '/^\[Service\]/a\\Environment={k}={v}' "
            "/etc/systemd/system/br-api.service"
        )
        run_print(client, cmd, f"注入 {k} 到 service")
    run_print(client, "sudo systemctl daemon-reload", "重载 systemd 配置")


def deploy():
    """复制最新代码并重新生成 top100.json，重启服务"""
    client = get_ssh_client()

    # 1. 上传本地 server/ 文件到服务器的 backend 目录
    local_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server")
    sftp = client.open_sftp()
    for fname in ["api_server.py", "ai_service.py", "db_config.py"]:
        local_path = os.path.join(local_dir, fname)
        if os.path.exists(local_path):
            sftp.put(local_path, f"{BACKEND_DIR}/{fname}")
            print(f"📤 已上传 {fname}")
        else:
            print(f"⚠️ 本地 {fname} 不存在")
    sftp.close()

    # 2. 复制所有 backend 文件到 /home/ubuntu/
    run_print(client, f"cp {BACKEND_DIR}/api_server.py {API_HOME}/", "复制 api_server.py")
    run_print(client, f"cp {BACKEND_DIR}/ai_service.py {API_HOME}/", "复制 ai_service.py")
    run_print(client, f"cp {BACKEND_DIR}/generate_top100.py {API_HOME}/", "复制 generate_top100.py")
    run_print(client, f"cp {BACKEND_DIR}/db_config.py {API_HOME}/", "复制 db_config.py")
    run_print(client, f"rm -rf {API_HOME}/static", "清除旧 static")
    run_print(client, f"cp -r {BACKEND_DIR}/static {API_HOME}/", "复制 static 目录")

    # 2. 安装 openai 包（AI 服务依赖）
    run_print(client, "pip3 install openai 2>&1 | tail -3", "安装 openai 包")

    # 3. 注入所有 BR_AI_* 环境变量到 systemd service
    ai_keys = _load_env_keys("BR_AI_")
    _inject_env_keys(client, ai_keys)

    # 4. 重新生成 top100.json
    run_print(client, f"cd {API_HOME} && python3 generate_top100.py 2>&1", "重新生成 top100.json")

    # 5. 重启 systemd 服务
    run_print(client, "sudo systemctl restart br-api.service", "重启 br-api.service")
    time.sleep(2)
    status = run_print(client, "systemctl is-active br-api.service", "验证服务状态")
    run_print(client, "ps aux | grep api_server.py | grep -v grep", "API 进程")

    # 6. 验证 API 可用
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
    out = run_print(client, f"tail -50 {API_HOME}/api_server.log", "API 日志（最近50行）")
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
