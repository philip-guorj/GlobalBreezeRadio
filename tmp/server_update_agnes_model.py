#!/usr/bin/env python3
"""同步服务器：上传 ai_service.py/hourly_health.py，更新 .env 模型配置，重启 br-api"""
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
from ssh_client import get_ssh_client, run, run_print

client = get_ssh_client()

# 1) 查看服务器当前 .env 中的模型配置
print("===== 服务器当前 AI 模型配置 =====")
run_print(client, "grep -E 'BR_AI_MODEL|BR_AI_AGNES_MODEL' /home/ubuntu/.env", ".env 模型配置")

# 2) 上传修改后的文件
print("\n===== 上传文件 =====")
sftp = client.open_sftp()
for f in ["ai_service.py", "hourly_health.py"]:
    local = os.path.join(os.path.dirname(__file__), "..", "server", f)
    remote = f"/home/ubuntu/{f}"
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    local_size = os.path.getsize(local)
    ok = "✅" if remote_size == local_size else "❌"
    print(f"{ok} {f}: {local_size} -> {remote_size}")
sftp.close()

# 3) 更新 .env：BR_AI_MODEL 和 BR_AI_AGNES_MODEL 都设为 agnes-2.5-flash
print("\n===== 更新 .env 模型配置 =====")
# 幂等更新：有则替换，无则追加
run(client, "sed -i 's|^BR_AI_MODEL=.*|BR_AI_MODEL=agnes-2.5-flash|' /home/ubuntu/.env")
run(client, "sed -i 's|^BR_AI_AGNES_MODEL=.*|BR_AI_AGNES_MODEL=agnes-2.5-flash|' /home/ubuntu/.env")
# 检查是否已有行（无则追加）
out, _ = run(client, "grep -c '^BR_AI_MODEL=' /home/ubuntu/.env || true")
if out.strip() == "0" or not out.strip():
    run(client, "echo 'BR_AI_MODEL=agnes-2.5-flash' >> /home/ubuntu/.env")
out, _ = run(client, "grep -c '^BR_AI_AGNES_MODEL=' /home/ubuntu/.env || true")
if out.strip() == "0" or not out.strip():
    run(client, "echo 'BR_AI_AGNES_MODEL=agnes-2.5-flash' >> /home/ubuntu/.env")
run_print(client, "grep -E 'BR_AI_MODEL|BR_AI_AGNES_MODEL' /home/ubuntu/.env", "更新后的模型配置")

# 4) 重启 br-api
print("\n===== 重启 br-api =====")
out, err = run(client, "sudo systemctl restart br-api && sleep 3 && systemctl is-active br-api", timeout=60)
print(f"br-api 状态: {out.strip()} {err}")

# 5) 验证 AI 接口
print("\n===== 验证 AI search 接口 =====")
run_print(client, "curl -s 'http://127.0.0.1:8100/api/v1/ai/search?q=%E9%9F%B3%E4%B9%90&limit=2' --max-time 60 | head -c 300", "search 接口")

client.close()
print("\n✅ 完成")
