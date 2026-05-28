#!/usr/bin/env python3
"""
每日响度测量 — v3
通过 SSH 执行，避免引号嵌套问题。
"""
import sys
import time

sys.path.insert(0, "d:/Working/Claw/radio-pwa")
from scripts.ssh_client import get_ssh_client, run


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}")
    sys.stdout.flush()


def query_status(client):
    """通过临时脚本查询响度状态"""
    # 先写一个临时 Python 脚本到服务器
    script = (
        'echo "from db_config import get_conn; conn = get_conn(); cur = conn.cursor(); '
        'cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != \\'\\'\\\"); '
        'total = cur.fetchone()[0]; '
        'cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\\\"); '
        'measured = cur.fetchone()[0]; '
        'conn.close(); print(f\\\"TOTAL={total} MEASURED={measured} MISSING={total-measured}\\\")" '
        "> /tmp/check_loudness.py"
    )
    run(client, script, timeout=10)
    out, err = run(client, "python3 /tmp/check_loudness.py", timeout=15)
    return out, err


def main():
    log("=" * 60)
    log("📊 每日响度测量")
    log("=" * 60)

    # 1. 连接
    client = get_ssh_client()

    # 2. 查询执行前状态
    log("📋 查询当前响度状态...")
    out, err = query_status(client)
    log(f"  状态: {out}")
    if err:
        for line in err.split("\n"):
            if line.strip():
                log(f"  [E] {line}")

    # 3. 后台执行测量
    log("🚀 启动测量（后台运行）...")
    # 先确保日志文件存在
    run(client, "rm -f /tmp/loudness.log", timeout=5)
    bg_cmd = (
        "nohup python3 /home/ubuntu/measure_loudness.py "
        "--skip-measured --workers 5 --timeout 20 --limit 4500 "
        "> /tmp/loudness.log 2>&1 & echo PID=$!"
    )
    out_pid, err_pid = run(client, bg_cmd, timeout=10)
    pid = ""
    for line in out_pid.split("\n"):
        line = line.strip()
        if line.startswith("PID="):
            pid = line.split("=", 1)[1].strip()
            break
    log(f"  PID: {pid if pid else '未知'}")

    # 4. 轮询等待
    log("⏳ 等待完成（每 30 秒检查一次）...")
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
            check, _ = run(client, "pgrep -f 'measure_loudness' 2>/dev/null || echo DEAD", timeout=10)
            if "DEAD" in check.strip():
                finished = True
                break

        if waited % 120 == 0:
            tail, _ = run(client, "tail -5 /tmp/loudness.log 2>/dev/null || echo '(日志为空)'", timeout=10)
            log(f"  ⏳ 运行中 ({waited}s)...")
            for line in tail.split("\n"):
                if line.strip():
                    log(f"    {line.strip()}")

    if not finished:
        log(f"⚠️ 等待超时 ({waited}s)，进程可能仍在运行")

    # 5. 输出日志
    log("\n📄 完整日志:")
    log_out, log_err = run(client, "cat /tmp/loudness.log", timeout=15)
    if log_out:
        for line in log_out.split("\n"):
            print(f"  {line}")
    if log_err:
        log(f"  [E] {log_err}")
    sys.stdout.flush()

    # 6. 查询最终状态
    log("\n📋 最终响度状态:")
    out2, err2 = query_status(client)
    log(f"  状态: {out2}")
    if err2:
        for line in err2.split("\n"):
            if line.strip():
                log(f"  [E] {line}")

    # 7. 对比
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
    log(f"\n📈 本次新增: {new} 个电台")
    log(f"📊 总计: {a.get('TOTAL', 0)}  |  已测: {a.get('MEASURED', 0)}  |  待测: {a.get('MISSING', 0)}")

    # 清理
    run(client, "rm -f /tmp/loudness.log /tmp/check_loudness.py", timeout=5)
    client.close()
    log("\n🔚 完成")


if __name__ == "__main__":
    main()
