#!/usr/bin/env python3
"""
每日响度测量自动化脚本
通过 SSH 在服务器执行 measure_loudness.py，记录处理结果。
"""
import sys
import time

# 确保能找到 scripts 模块
sys.path.insert(0, "d:/Working/Claw/radio-pwa")

from scripts.ssh_client import get_ssh_client, run, run_print


def query_status(client):
    """查询电台响度测量状态（已有/缺失数量）"""
    out, err = run(
        client,
        "cd /home/ubuntu && python3 -c \""
        "from db_config import get_conn;"
        "conn = get_conn();"
        "cur = conn.cursor();"
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != ''\");"
        "total = cur.fetchone()[0];"
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\");"
        "measured = cur.fetchone()[0];"
        "conn.close();"
        "print(f'TOTAL={total} MEASURED={measured} MISSING={total - measured}')"
        "\"",
        timeout=15,
    )
    return out


def query_final_status(client):
    """执行后查询最终响度测量状态"""
    out, err = run(
        client,
        "cd /home/ubuntu && python3 -c \""
        "from db_config import get_conn;"
        "conn = get_conn();"
        "cur = conn.cursor();"
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE url IS NOT NULL AND url != ''\");"
        "total = cur.fetchone()[0];"
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\");"
        "measured = cur.fetchone()[0];"
        "conn.close();"
        "print(f'TOTAL={total} MEASURED={measured} MISSING={total - measured}')"
        "\"",
        timeout=15,
    )
    return out


def main():
    print("=" * 60)
    print(f"📊 每日响度测量 — {time.strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 60)

    # 1. 连接 SSH
    client = get_ssh_client()

    # 2. 查询当前状态
    print("\n📋 当前响度状态：")
    status_before = query_status(client)
    print(f"  {status_before}")
    if "TOTAL=" in status_before:
        # 解析数值
        parts = {}
        for kv in status_before.split():
            if "=" in kv:
                k, v = kv.split("=")
                parts[k] = int(v)
        total = parts.get("TOTAL", 0)
        missing = parts.get("MISSING", 0)
        print(f"  总计 {total} 个电台，已测量 {parts.get('MEASURED', 0)}，待测 {missing}")
    else:
        print("  ⚠️ 无法解析状态")
        missing = 0

    # 3. 执行测量命令（带重试）
    print("\n🚀 开始响度测量...")
    cmd = (
        "cd /home/ubuntu && python3 measure_loudness.py "
        "--skip-measured --workers 5 --timeout 20 --limit 4500"
    )

    max_attempts = 2
    success = False
    for attempt in range(1, max_attempts + 1):
        print(f"\n▶ 第 {attempt}/{max_attempts} 次尝试...")
        try:
            # 用较长的超时：4500 * 20 / 5 = ~18000s 理论最大，设 6000s
            out = run_print(client, cmd, desc="measure_loudness 输出", timeout=6000)
            # 检查是否包含 "完成" 或错误
            success = True
            break
        except Exception as e:
            error_msg = str(e)
            print(f"  ❌ 尝试 {attempt} 失败: {error_msg}")
            if attempt < max_attempts:
                print("  🔄 等待 5 秒后重试...")
                time.sleep(5)

    # 4. 查询最终状态
    if success:
        print("\n✅ 测量命令执行成功")
    else:
        print(f"\n⚠️ 测量命令执行失败（已重试 {max_attempts} 次）")

    print("\n📋 最终响度状态：")
    status_after = query_final_status(client)
    print(f"  {status_after}")

    if "TOTAL=" in status_after:
        parts = {}
        for kv in status_after.split():
            if "=" in kv:
                k, v = kv.split("=")
                parts[k] = int(v)
        newly_measured = parts.get("MEASURED", 0) - (
            int(
                dict(
                    kv.split("=")
                    for kv in status_before.split()
                    if "=" in kv
                ).get("MEASURED", 0)
            )
            if "TOTAL=" in status_before
            else 0
        )
        print(f"\n📈 本次新增测量: {newly_measured} 个电台")
        print(f"📊 总计: {parts.get('TOTAL', 0)}  |  "
              f"已测量: {parts.get('MEASURED', 0)}  |  "
              f"待测: {parts.get('MISSING', 0)}")

    # 5. 关闭连接
    client.close()
    print("\n🔚 每日响度测量完成")

    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
