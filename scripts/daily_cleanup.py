#!/usr/bin/env python3
"""每日磁盘清理：通过 SSH 连接远程服务器并执行清理操作"""

import sys
import os

# 确保项目根目录在 sys.path 中
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from scripts.ssh_client import get_ssh_client, run, run_print


def main():
    print("=" * 60)
    print("🚀 开始每日磁盘清理")
    print("=" * 60)

    client = get_ssh_client()

    # ---- 清理前磁盘用量 ----
    print("\n📊 清理前磁盘使用情况：")
    before = run_print(client, "df -h /", "df -h /")

    # 解析清理前用量（用于对比报告）
    before_usage = ""
    for line in before.split("\n"):
        if line.startswith("/dev/") or "/dev/" in line:
            parts = line.split()
            if len(parts) >= 5:
                before_usage = f"{parts[2]} / {parts[1]} ({parts[4]})"

    # ---- 步骤 1: apt 缓存清理 ----
    print("\n" + "=" * 60)
    print("步骤 1/9: apt 缓存清理")
    print("=" * 60)
    run_print(client, "sudo apt-get clean -y", "sudo apt-get clean -y")

    # ---- 步骤 2: journal 日志清理 ----
    print("\n" + "=" * 60)
    print("步骤 2/9: journal 日志清理（保留3天）")
    print("=" * 60)
    run_print(client, "sudo journalctl --vacuum-time=3d", "journalctl --vacuum-time=3d", timeout=120)

    # ---- 步骤 3: 旧内核/依赖清理 ----
    print("\n" + "=" * 60)
    print("步骤 3/9: 旧内核/依赖清理")
    print("=" * 60)
    run_print(client, "sudo apt-get autoremove --purge -y", "sudo apt-get autoremove --purge -y")

    # ---- 步骤 4: 临时文件清理 ----
    print("\n" + "=" * 60)
    print("步骤 4/9: 临时文件清理（7天以上）")
    print("=" * 60)
    run_print(client, "sudo find /tmp -type f -atime +7 -delete; sudo find /var/tmp -type f -atime +7 -delete", "清理临时文件")

    # ---- 步骤 5: Docker 构建缓存 ----
    print("\n" + "=" * 60)
    print("步骤 5/9: Docker 构建缓存清理")
    print("=" * 60)
    run_print(client, "docker system prune -f -a", "docker system prune -f -a", timeout=120)

    # ---- 步骤 6: pip 缓存 ----
    print("\n" + "=" * 60)
    print("步骤 6/9: pip 缓存清理")
    print("=" * 60)
    run_print(client, "pip cache purge", "pip cache purge")

    # ---- 步骤 7: Python __pycache__ ----
    print("\n" + "=" * 60)
    print("步骤 7/9: Python __pycache__ 清理（sudo）")
    print("=" * 60)
    run_print(client, "sudo find /home/ubuntu -name '__pycache__' -type d -exec rm -rf {} + 2>&1", "sudo 清理 __pycache__")

    # ---- 步骤 8: 大日志截断 ----
    print("\n" + "=" * 60)
    print("步骤 8/9: 大日志文件截断（>50MB）")
    print("=" * 60)
    run_print(client, "find /home/ubuntu -name '*.py.log' -size +50M -exec truncate -s 0 {} + 2>&1", "截断大日志文件")

    # ---- 步骤 9: 旧 Docker 镜像 ----
    print("\n" + "=" * 60)
    print("步骤 9/9: 清理旧 Docker 镜像")
    print("=" * 60)
    run_print(client, "docker image prune -a -f", "docker image prune -a -f", timeout=120)

    # ---- 清理后磁盘用量 ----
    print("\n" + "=" * 60)
    print("📊 清理后磁盘使用情况：")
    print("=" * 60)
    after = run_print(client, "df -h /", "df -h /")

    # 解析清理后用量
    after_usage = ""
    for line in after.split("\n"):
        if line.startswith("/dev/") or "/dev/" in line:
            parts = line.split()
            if len(parts) >= 5:
                after_usage = f"{parts[2]} / {parts[1]} ({parts[4]})"

    # ---- 总结 ----
    print("\n" + "=" * 60)
    print("✅ 磁盘清理完成")
    print("=" * 60)
    print(f"  清理前: {before_usage}")
    print(f"  清理后: {after_usage}")

    # 尝试计算释放空间
    try:
        before_total = None
        before_used = None
        after_used = None
        for line in before.split("\n"):
            if "/dev/" in line or line.startswith("/dev/"):
                parts = [p for p in line.split() if p]
                before_used = parts[2]
                before_total = parts[1]
        for line in after.split("\n"):
            if "/dev/" in line or line.startswith("/dev/"):
                parts = [p for p in line.split() if p]
                after_used = parts[2]

        if before_used and after_used and "G" in before_used and "G" in after_used:
            b = float(before_used.replace("G", ""))
            a = float(after_used.replace("G", ""))
            freed = b - a
            print(f"  释放空间: {freed:.1f}G" if freed > 0 else "  释放空间: ~0B（缓存已是最少状态）")
        else:
            print("  释放空间: 无法精确计算（请参考上方用量数据）")
    except Exception:
        print("  释放空间: 无法精确计算（请参考上方用量数据）")

    client.close()
    print("\n🎉 清理完毕\n")


if __name__ == "__main__":
    main()
