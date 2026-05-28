#!/usr/bin/env python3
"""
每日响度测量 — v2
在后台执行测量（避免长时间无输出被 kill），分步完成。
"""
import sys
import time
import os

sys.path.insert(0, "d:/Working/Claw/radio-pwa")
from scripts.ssh_client import get_ssh_client, run


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}")
    sys.stdout.flush()


def main():
    log("=" * 60)
    log("📊 每日响度测量启动")
    log("=" * 60)

    # 1. 连接
    client = get_ssh_client()

    # 2. 查询执行前状态
    log("📋 查询当前响度状态...")
    out, err = run(client,
        "cd /home/ubuntu && python3 -c \""
        "from db_config import get_conn; conn = get_conn(); cur = conn.cursor(); "
        "cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != ''\\\"); total = cur.fetchone()[0]; "
        "cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\\\"); measured = cur.fetchone()[0]; "
        "conn.close(); print(f'TOTAL={total} MEASURED={measured} MISSING={total-measured}')\"",
        timeout=15)
    log(f"  状态: {out}")
    if err:
        log(f"  [E] {err}")

    # 3. 在后台启动测量（输出到日志文件，避免长时间无响应）
    log("🚀 在服务器后台启动测量...")
    bg_cmd = (
        "nohup bash -c 'python3 /home/ubuntu/measure_loudness.py "
        "--skip-measured --workers 5 --timeout 20 --limit 4500 "
        "> /tmp/loudness_measurement.log 2>&1' & "
        "echo PID=$!"
    )
    out_pid, err_pid = run(client, bg_cmd, timeout=10)
    log(f"  {out_pid}")
    if err_pid:
        log(f"  [E] {err_pid}")

    # 提取 PID
    pid = ""
    for line in out_pid.split("\n"):
        line = line.strip()
        if line.startswith("PID="):
            pid = line.split("=", 1)[1].strip()
            break

    if not pid:
        log("❌ 无法获取进程 PID，尝试直接运行...")
    else:
        log(f"  后台进程 PID: {pid}")

    # 4. 轮询等待完成
    log("⏳ 等待测量完成（每 30 秒检查一次）...")
    max_wait = 7200  # 最多等 2 小时
    waited = 0
    while waited < max_wait:
        time.sleep(30)
        waited += 30

        if pid:
            check, _ = run(client, f"ps -p {pid} -o pid= 2>/dev/null || echo done", timeout=10)
            if "done" in check.strip() and not check.strip().isdigit():
                log(f"  进程已结束（等待 {waited}s）")
                break
        else:
            # 如果没 PID，检查是否还有 python 跑 measure
            check, _ = run(client, "pgrep -f 'measure_loudness' 2>/dev/null || echo none", timeout=10)
            if "none" in check.strip():
                break

        # 每 2 分钟输出一次日志摘要
        if waited % 120 == 0:
            tail, _ = run(client, "tail -5 /tmp/loudness_measurement.log 2>/dev/null || echo '(日志为空)'", timeout=10)
            log(f"  ⏳ 运行中 ({waited}s)... 最近输出:")
            for line in tail.split("\n"):
                log(f"    {line}")

    if waited >= max_wait:
        log("⚠️ 等待超时！检查进程状态...")
        if pid:
            run(client, f"kill {pid} 2>/dev/null", timeout=5)

    # 5. 输出完整日志
    log("\n📄 测量日志（完整）:")
    log_out, log_err = run(client, "cat /tmp/loudness_measurement.log", timeout=15)
    if log_out:
        for line in log_out.split("\n"):
            print(f"  {line}")
    if log_err:
        log(f"  [E] {log_err}")
    sys.stdout.flush()

    # 6. 查询执行后状态
    log("\n📋 最终响度状态:")
    out2, err2 = run(client,
        "cd /home/ubuntu && python3 -c \""
        "from db_config import get_conn; conn = get_conn(); cur = conn.cursor(); "
        "cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != ''\\\"); total = cur.fetchone()[0]; "
        "cur.execute(\\\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\\\"); measured = cur.fetchone()[0]; "
        "conn.close(); print(f'TOTAL={total} MEASURED={measured} MISSING={total-measured}')\"",
        timeout=15)
    log(f"  状态: {out2}")
    if err2:
        log(f"  [E] {err2}")

    # 解析比较
    if "TOTAL=" in out and "TOTAL=" in out2:
        def parse_status(s):
            parts = {}
            for kv in s.split():
                if "=" in kv:
                    k, v = kv.split("=")
                    parts[k] = int(v)
            return parts

        before = parse_status(out)
        after = parse_status(out2)
        newly = after.get("MEASURED", 0) - before.get("MEASURED", 0)
        log(f"\n📈 本次新增测量: {newly} 个电台")
        log(f"📊 总计: {after.get('TOTAL', 0)}  |  "
            f"已测量: {after.get('MEASURED', 0)}  |  "
            f"待测: {after.get('MISSING', 0)}")

    # 7. 清理日志文件
    run(client, "rm -f /tmp/loudness_measurement.log", timeout=5)

    client.close()
    log("\n🔚 每日响度测量完成")


if __name__ == "__main__":
    main()
