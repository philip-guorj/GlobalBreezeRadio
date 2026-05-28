#!/usr/bin/env python3
"""
每日响度测量 — v4
使用 SFTP 上传查询脚本 + SSH 执行，彻底避免引号问题。
"""
import sys
import time
import os

sys.path.insert(0, "d:/Working/Claw/radio-pwa")
from scripts.ssh_client import get_ssh_client, run


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}")
    sys.stdout.flush()


# 查询脚本内容（本地生成，避免引号转义）
QUERY_SCRIPT = r'''from db_config import get_conn
conn = get_conn()
cur = conn.cursor()
cur.execute("SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != ''")
total = cur.fetchone()[0]
cur.execute("SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL")
measured = cur.fetchone()[0]
conn.close()
print(f"TOTAL={total} MEASURED={measured} MISSING={total-measured}")
'''


def upload_query_script(client):
    """通过 SFTP 上传查询脚本到服务器"""
    sftp = client.open_sftp()
    with sftp.open("/tmp/check_loudness.py", "w") as f:
        f.write(QUERY_SCRIPT)
    sftp.close()
    log("  ✅ 查询脚本已上传")


def main():
    log("=" * 60)
    log("📊 每日响度测量")
    log("=" * 60)

    # 1. 连接
    client = get_ssh_client()

    # 2. 上传查询脚本
    upload_query_script(client)

    # 3. 查询执行前状态
    log("📋 当前响度状态...")
    out, err = run(client, "python3 /tmp/check_loudness.py", timeout=15)
    log(f"  {out}")
    if err:
        for line in err.split("\n"):
            if line.strip():
                log(f"  [E] {line}")

    # 4. 后台执行测量
    log("🚀 启动测量（后台运行）...")
    run(client, "rm -f /tmp/loudness.log", timeout=5)
    bg_cmd = (
        "nohup python3 /home/ubuntu/measure_loudness.py "
        "--skip-measured --workers 5 --timeout 20 --limit 4500 "
        "> /tmp/loudness.log 2>&1 & echo PID=$!"
    )
    out_pid, err_pid = run(client, bg_cmd, timeout=10)
    pid = ""
    for line in out_pid.split("\n"):
        if line.strip().startswith("PID="):
            pid = line.strip().split("=", 1)[1]
            break
    log(f"  PID: {pid if pid else '未知'}")

    # 5. 轮询等待
    log("⏳ 等待完成（每 30 秒检查一次，每 2 分钟查看日志摘要）...")
    max_wait = 7200
    waited = 0
    finished = False
    while waited < max_wait:
        time.sleep(30)
        waited += 30

        if pid:
            check, _ = run(client, f"ps -p {pid} -o pid= 2>/dev/null || echo DEAD", timeout=10)
            if "DEAD" in check.strip():
                finished = True
                log(f"  ✅ 进程已结束（等待 {waited}s）")
                break
        else:
            check, _ = run(client, "pgrep -f 'measure_loudness.py' 2>/dev/null || echo DEAD", timeout=10)
            if "DEAD" in check.strip():
                finished = True
                log(f"  ✅ 进程已结束（等待 {waited}s）")
                break

        if waited % 120 == 0:
            tail, _ = run(client, "tail -5 /tmp/loudness.log 2>/dev/null || echo '(日志为空)'", timeout=10)
            log(f"  ⏳ 运行中 ({waited}s)...")
            for line in tail.split("\n"):
                if line.strip():
                    log(f"    {line.strip()}")

    if not finished:
        log(f"⚠️ 等待超时 ({waited}s)，进程仍在运行或已退出")

    # 6. 输出完整日志
    log("\n📄 测量日志:")
    log_out, log_err = run(client, "cat /tmp/loudness.log", timeout=15)
    if log_out:
        for line in log_out.split("\n"):
            print(f"  {line}")
    if log_err:
        log(f"  [E] {log_err}")
    sys.stdout.flush()

    # 7. 查询最终状态
    log("\n📋 最终响度状态:")
    out2, err2 = run(client, "python3 /tmp/check_loudness.py", timeout=15)
    log(f"  {out2}")
    if err2:
        for line in err2.split("\n"):
            if line.strip():
                log(f"  [E] {line}")

    # 8. 对比
    def parse(s):
        kv = {}
        for pair in s.split():
            if "=" in pair:
                k, v = pair.split("=")
                try:
                    kv[k] = int(v)
                except ValueError:
                    kv[k] = v
        return kv

    b = parse(out)
    a = parse(out2)
    new = a.get("MEASURED", 0) - b.get("MEASURED", 0)
    log(f"\n📈 本次新增测量: {new} 个电台")
    log(f"📊 总电台: {a.get('TOTAL', 0)}  |  已测量: {a.get('MEASURED', 0)}  |  待测: {a.get('MISSING', 0)}")

    # 清理
    run(client, "rm -f /tmp/loudness.log /tmp/check_loudness.py", timeout=5)
    client.close()
    log("\n🔚 完成")
    sys.exit(0 if finished else 1)


if __name__ == "__main__":
    main()
