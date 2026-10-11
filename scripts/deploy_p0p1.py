"""
部署并运行 P0 (AI 标签补全) 和 P1 (FTS 全文索引)
用法: python scripts/deploy_p0p1.py
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print, run

BACKEND_DIR = "/home/ubuntu/radio/backend"
SRC_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server")


def upload_and_run():
    client = get_ssh_client()
    sftp = client.open_sftp()

    # 上传 P0 和 P1 脚本
    for fname in ["enrich_tags.py", "add_fts_index.py"]:
        local = os.path.join(SRC_DIR, fname)
        if os.path.exists(local):
            sftp.put(local, f"{BACKEND_DIR}/{fname}")
            print(f"📤 已上传 {fname}")
        else:
            print(f"⚠️  本地 {fname} 不存在")

    sftp.close()

    # 运行 P0: AI 标签补全
    print("\n" + "=" * 50)
    print("🔥 P0: 运行 AI 标签补全 (enrich_tags.py)")
    print("=" * 50)
    out, err = run(client, f"cd {BACKEND_DIR} && python3 enrich_tags.py 2>&1", timeout=300)
    print(out)
    if err:
        print(f"  [E] {err[:500]}")

    # 运行 P1: FTS 全文索引
    print("\n" + "=" * 50)
    print("🔥 P1: 运行 FTS 全文索引 (add_fts_index.py)")
    print("=" * 50)
    out, err = run(client, f"cd {BACKEND_DIR} && python3 add_fts_index.py 2>&1", timeout=60)
    print(out)
    if err:
        print(f"  [E] {err[:500]}")

    # 重启 API 服务
    print("\n" + "=" * 50)
    print("🔄 重启 API 服务...")
    print("=" * 50)
    run_print(client, "sudo systemctl restart br-api.service", "重启 br-api.service")
    time.sleep(2)
    run_print(client, "systemctl is-active br-api.service", "验证服务状态")
    run_print(client, "curl -s http://127.0.0.1:8100/health 2>&1 | python3 -m json.tool", "API 健康检查")

    client.close()
    print("\n✅ P0 + P1 部署完成")


if __name__ == "__main__":
    upload_and_run()
