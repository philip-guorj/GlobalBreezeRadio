#!/usr/bin/env python3
"""每日响度测量 - 通过 SSH 在服务器执行 (单连接)"""
import sys, os, time, re, threading

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

LOG_FILE = "/home/ubuntu/loudness_measurement.log"
DATA_FILE = "/home/ubuntu/loudness_data.json"


def run_sh(client, cmd, timeout=60):
    """执行命令，超时则强杀 channel"""
    import paramiko
    transport = client.get_transport()
    chan = transport.open_session(timeout=timeout)
    chan.settimeout(timeout)
    chan.exec_command(cmd)

    out_bytes = bytearray()
    err_bytes = bytearray()

    # 非阻塞读取直到 channel 关闭或超时
    start = time.time()
    while True:
        if chan.closed and chan.recv_ready() is False and chan.recv_stderr_ready() is False:
            break
        if time.time() - start > timeout:
            chan.close()
            break
        if chan.recv_ready():
            out_bytes.extend(chan.recv(4096))
        if chan.recv_stderr_ready():
            err_bytes.extend(chan.recv_stderr(4096))
        time.sleep(0.1)

    chan.close()
    return out_bytes.decode("utf-8", errors="replace").strip(), err_bytes.decode("utf-8", errors="replace").strip()


def main():
    print("=" * 60)
    print("  每日响度测量 - 远程执行")
    print("=" * 60)

    # 单连接
    print("\n[1/4] 连接服务器...")
    client = get_ssh_client()

    # 初始状态
    print("\n  查询当前响度状态...")
    out, _ = run_sh(client, "python3 -c '"
        "import json;"
        "try:"
        "  d=json.load(open(\"" + DATA_FILE + "\"));"
        "  m=sum(1 for v in d.values() if isinstance(v,dict) and \"integrated\" in v);"
        "  print(f\"TOTAL={len(d)}\");"
        "  print(f\"MEASURED={m}\");"
        "  print(f\"MISSING={len(d)-m}\")"
        "except: print(\"ERROR=no_data\")"
        "'", timeout=15)

    measured_before = 0
    for line in out.split("\n"):
        if "TOTAL=" in line: print(f"   电台总数: {line.split('=')[1]}")
        elif "MEASURED=" in line:
            measured_before = int(line.split("=")[1])
            print(f"   已测量:   {measured_before}")
        elif "MISSING=" in line: print(f"   待测量:   {line.split('=')[1]}")
        elif "ERROR=no_data" in line: print("   无数据文件，全新开始")

    # 清理
    run_sh(client, "pkill -f 'measure_loudness.py' 2>/dev/null; rm -f " + LOG_FILE, timeout=5)

    # 启动后台测量
    print("\n[2/4] 启动后台测量...")

    # 写启动脚本到服务器
    sftp = client.open_sftp()
    with sftp.open("/tmp/_run_loudness.sh", "w") as f:
        f.write("cd /home/ubuntu\n")
        f.write("python3 measure_loudness.py --skip-measured --workers 5 --timeout 20 --limit 4500 > "
                + LOG_FILE + " 2>&1\n")
    sftp.close()

    # 用系统 ssh 后台执行（不走 paramiko channel）
    run_sh(client, "setsid bash /tmp/_run_loudness.sh </dev/null >/dev/null 2>&1 &", timeout=5)
    time.sleep(3)

    print("   开始轮询...")

    # 轮询
    print("\n[3/4] 等待完成 (每 15s 刷新)...")
    start = time.time()
    last_progress = ""
    stall_count = 0
    max_wait = 5400

    while True:
        elapsed = time.time() - start
        if elapsed > max_wait:
            print(f"   [超时 {max_wait}s]")
            run_sh(client, "pkill -f 'measure_loudness.py' 2>/dev/null", timeout=5)
            break

        # 检查进程
        out, _ = run_sh(client, "pgrep -c -f 'measure_loudness.py' 2>/dev/null || echo 0", timeout=5)
        running = out.strip().split("\n")[-1].strip().isdigit() and int(out.strip().split("\n")[-1].strip()) > 0

        # 检查日志
        out, _ = run_sh(client, "tail -5 " + LOG_FILE + " 2>/dev/null || echo ''", timeout=5)
        log = out.strip()

        if log:
            for kw in ["完成:", "OK=", "FAIL="]:
                idx = log.rfind(kw)
                if idx >= 0:
                    log = log[idx:]
                    break
            if log != last_progress:
                print(f"   [{elapsed:5.0f}s] {log[:120]}")
                last_progress = log
                stall_count = 0
            else:
                stall_count += 1
        else:
            stall_count += 1

        if not running:
            final_log, _ = run_sh(client, "tail -5 " + LOG_FILE + " 2>/dev/null || echo ''", timeout=5)
            if final_log.strip():
                print(f"   [{elapsed:5.0f}s] {final_log.strip()[:120]}")
            print("   进程已结束")
            break

        if stall_count >= 6:
            print(f"   [{elapsed:5.0f}s] 检查中...")
            stall_count = 0

        time.sleep(15)

    elapsed = time.time() - start
    print(f"\n   总耗时: {elapsed:.0f}s ({elapsed/60:.1f} min)")

    # 最终统计
    print("\n[4/4] 最终统计:")
    log_content, _ = run_sh(client, "cat " + LOG_FILE + " 2>/dev/null || echo ''", timeout=15)
    for line in log_content.split("\n"):
        ls = line.strip()
        if any(k in ls for k in ["完成:", "待检测:"]):
            print("   " + ls)

    ok_count = fail_count = 0
    for line in log_content.split("\n"):
        m = re.search(r'OK=\s*(\d+)', line)
        if m: ok_count = int(m.group(1))
        m = re.search(r'FAIL=\s*(\d+)', line)
        if m: fail_count = int(m.group(1))

    out, _ = run_sh(client, "python3 -c '"
        "import json;"
        "d=json.load(open(\"" + DATA_FILE + "\"));"
        "m=sum(1 for v in d.values() if isinstance(v,dict) and \"integrated\" in v);"
        "newly=m-" + str(measured_before) + ";"
        "v=[x[\"integrated\"] for x in d.values() if isinstance(x,dict) and \"integrated\" in x];"
        "print(f\"TOTAL={len(d)}\");"
        "print(f\"MEASURED={m}\");"
        "print(f\"NEWLY={newly}\");"
        "print(f\"MISSING={len(d)-m}\");"
        "print(f\"LUFS: {min(v):.1f}~{max(v):.1f} avg={sum(v)/len(v):.1f}\")"
        "'", timeout=15)

    for line in out.split("\n"):
        ls = line.strip()
        if ls:
            if "TOTAL=" in ls:
                print(f"   电台总数: {ls.split('=')[1]}")
            elif "MEASURED=" in ls:
                print(f"   已测量:   {ls.split('=')[1]}")
            elif "NEWLY=" in ls:
                print(f"   新增:     +{ls.split('=')[1]}")
            elif "MISSING=" in ls:
                print(f"   待测量:   {ls.split('=')[1]}")
            elif "LUFS:" in ls:
                print(f"   {ls}")
    if ok_count or fail_count:
        print(f"   本批次:   {ok_count} 成功, {fail_count} 失败")

    # 清理
    run_sh(client, "rm -f " + LOG_FILE + " /tmp/_run_loudness.sh", timeout=5)
    client.close()
    print("\n每日响度测量完成")


if __name__ == "__main__":
    main()
