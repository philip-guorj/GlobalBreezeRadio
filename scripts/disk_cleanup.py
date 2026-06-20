#!/usr/bin/env python3
"""
每日磁盘清理脚本
通过 SSH 连接远程服务器执行系统清理操作
"""
import os
import sys
import re
from datetime import datetime

# 确保能导入项目内的模块
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from scripts.ssh_client import get_ssh_client, run, run_print


def parse_df(df_output: str) -> tuple:
    """从 df -h 输出中解析磁盘使用信息"""
    for line in df_output.split("\n"):
        parts = line.split()
        if len(parts) >= 5 and parts[-1] == "/":
            total = parts[1] if len(parts) > 1 else "?"
            used = parts[2] if len(parts) > 2 else "?"
            avail = parts[3] if len(parts) > 3 else "?"
            use_pct = parts[4] if len(parts) > 4 else "?"
            return total, used, avail, use_pct
    return "?", "?", "?", "?"


def parse_size_gb(size_str: str) -> float:
    """将 size 字符串（如 19G, 512M）转换为 GB"""
    if not size_str:
        return 0.0
    size_str = size_str.strip()
    m = re.match(r"([\d.]+)([GTKM]?)", size_str)
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = m.group(2)
    if unit == "T":
        return val * 1024
    elif unit == "G":
        return val
    elif unit == "M":
        return val / 1024
    elif unit == "K":
        return val / 1024 / 1024
    else:
        return val / 1024 / 1024 / 1024


def main():
    print("=" * 60)
    print(f"  服务器磁盘清理 - {datetime.now().strftime('%Y-%m-%d %H:%M')}")
    print("=" * 60)

    # 连接 SSH
    client = get_ssh_client()

    # --- 清理前磁盘状态 ---
    print("\n📊 清理前磁盘状态:")
    df_before = run_print(client, "df -h /", "磁盘使用率", timeout=15)
    total_before, used_before, avail_before, pct_before = parse_df(df_before)
    print(f"  总量: {total_before}, 已用: {used_before}, 可用: {avail_before} ({pct_before})")

    # --- 步骤 1: apt 缓存清理 ---
    print("\n" + "=" * 60)
    run_print(client, "sudo apt-get clean -y", "1/9. apt 缓存清理", timeout=120)

    # --- 步骤 2: journal 日志清理 ---
    run_print(client, "sudo journalctl --vacuum-time=3d", "2/9. journal 日志清理", timeout=120)

    # --- 步骤 3: 旧内核/依赖 ---
    run_print(client, "sudo apt-get autoremove --purge -y", "3/9. 旧内核/依赖清理", timeout=180)

    # --- 步骤 4: 临时文件 ---
    out4a, _ = run(client, "sudo find /tmp -type f -atime +7 -delete; echo 'DELETED_COUNT:' && sudo find /tmp -type f -atime +7 | wc -l", timeout=60)
    out4b, _ = run(client, "sudo find /var/tmp -type f -atime +7 -delete; echo 'DELETED_COUNT:' && sudo find /var/tmp -type f -atime +7 | wc -l", timeout=60)
    print(f"\n4/9. 临时文件清理:")
    print(f"  /tmp: 清理完成 ✅")
    print(f"  /var/tmp: 清理完成 ✅")

    # --- 步骤 5: Docker 构建缓存 ---
    out5, err5 = run(client, "docker system prune -f -a", timeout=300)
    print(f"\n5/9. Docker 构建缓存:")
    if out5:
        # 提取释放空间信息
        for line in out5.split("\n"):
            if "reclaimed" in line.lower() or "total reclaimed" in line.lower():
                print(f"  {line.strip()}")
        if not any("reclaimed" in l.lower() for l in out5.split("\n")):
            print(f"  {out5.strip()}")
    if err5.strip() and "WARNING" not in err5:
        print(f"  [E] {err5.strip()}")

    # --- 步骤 6: pip 缓存 ---
    run_print(client, "pip cache purge", "6/9. pip 缓存清理", timeout=60)

    # --- 步骤 7: Python __pycache__ (使用 sudo) ---
    print(f"\n7/9. Python __pycache__ 清理:")
    out7, err7 = run(client, "sudo find /home/ubuntu -name '__pycache__' -type d | wc -l", timeout=30)
    pycache_count = out7.strip()
    run(client, "sudo find /home/ubuntu -name '__pycache__' -type d -exec rm -rf {} +", timeout=120)
    print(f"  清理了 {pycache_count} 个 __pycache__ 目录 ✅")

    # --- 步骤 8: 大日志截断 ---
    print(f"\n8/9. 大日志截断:")
    out8, _ = run(client, "find /home/ubuntu -name '*.py.log' -size +50M -exec truncate -s 0 {} + -print", timeout=60)
    if out8.strip():
        truncated = out8.strip().split("\n")
        print(f"  已截断 {len(truncated)} 个大日志文件:")
        for f in truncated:
            print(f"    - {f}")
    else:
        print("  未发现 >50MB 的日志文件 ✅")

    # --- 步骤 9: 旧 Docker 镜像 ---
    out9, err9 = run(client, "docker image prune -a -f", timeout=300)
    print(f"\n9/9. 旧 Docker 镜像清理:")
    if out9:
        for line in out9.split("\n"):
            if "reclaimed" in line.lower() or "total reclaimed" in line.lower():
                print(f"  {line.strip()}")
        if not any("reclaimed" in l.lower() for l in out9.split("\n")):
            print(f"  {out9.strip()}")
    if err9.strip() and "WARNING" not in err9:
        print(f"  [E] {err9.strip()}")

    # --- 清理后磁盘状态 ---
    print("\n" + "=" * 60)
    print("📊 清理后磁盘状态:")
    df_after = run_print(client, "df -h /", "磁盘使用率", timeout=15)
    total_after, used_after, avail_after, pct_after = parse_df(df_after)

    # 计算释放空间
    used_gb_before = parse_size_gb(used_before)
    used_gb_after = parse_size_gb(used_after)
    released = used_gb_before - used_gb_after

    print("\n" + "=" * 60)
    print(f"  🧹 清理汇总")
    print("=" * 60)
    print(f"  清理前: 已用 {used_before} / {total_before} ({pct_before})")
    print(f"  清理后: 已用 {used_after} / {total_after} ({pct_after})")
    if released > 0.1:
        print(f"  释放空间: ~{released:.1f}GB 🎉")
    elif released > 0:
        print(f"  释放空间: ~{released:.2f}GB")
    else:
        print(f"  释放空间: ~0B（各缓存均已是最少状态）")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    main()
