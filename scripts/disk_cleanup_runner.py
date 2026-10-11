#!/usr/bin/env python3
"""远程磁盘清理脚本 - 通过 SSH 连接服务器执行日常清理"""

import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from scripts.ssh_client import get_ssh_client, run, run_print

CLEANUP_STEPS = [
    ("1. apt 缓存清理", "sudo apt-get clean -y"),
    ("2. journal 日志清理", "sudo journalctl --vacuum-time=3d"),
    ("3. 旧内核/依赖", "sudo apt-get autoremove --purge -y"),
    ("4. 临时文件清理", "sudo find /tmp -type f -atime +7 -delete; sudo find /var/tmp -type f -atime +7 -delete"),
    ("5. Docker 构建缓存", "docker system prune -f -a"),
    ("6. pip 缓存", "pip cache purge"),
    ("7. Python __pycache__", "sudo find /home/ubuntu -name '__pycache__' -type d -exec rm -rf {} +"),
    ("8. 大日志截断", "find /home/ubuntu -name '*.py.log' -size +50M -exec truncate -s 0 {} +"),
    ("9. 清理旧 Docker 镜像", "docker image prune -a -f"),
]

SUCCESS = "✅"
FAILURE = "❌"
WARNING = "⚠️"

def main():
    # 获取 SSH 客户端
    client = get_ssh_client()

    print("\n" + "=" * 60)
    print("  远程磁盘清理")
    print(f"  服务器: {os.getenv('BR_SSH_SERVER', '')}")
    print("=" * 60)

    # 清理前记录磁盘使用
    print("\n--- 清理前磁盘使用 ---")
    before_out = run_print(client, "df -h /", "df -h /")

    # 记录清理前 used 值（解析 Used%）
    before_pct = None
    for line in before_out.split("\n"):
        parts = line.split()
        if parts and parts[-1].endswith("%") and parts[-1] != "Use%":
            before_pct = parts[-1]
            break

    # 执行清理步骤
    results = []
    for desc, cmd in CLEANUP_STEPS:
        print(f"\n{'=' * 50}")
        print(f"  {desc}")
        print(f"{'=' * 50}")
        try:
            # 为不同步骤设置不同的超时
            timeout = 120
            out, err = run(client, cmd, timeout=timeout)
            # 检查命令是否成功执行
            if err and "error:" in err.lower() and "No such" not in err:
                print(f"  {FAILURE} 执行出错: {err[:200]}")
                results.append((desc, FAILURE, err[:100]))
            else:
                # 显示有意义的输出
                if out.strip():
                    # Try to capture key info
                    lines = out.strip().split("\n")
                    for line in lines[:10]:
                        print(f"  {line}")
                if err.strip():
                    for line in err.strip().split("\n")[:5]:
                        line_info = line.strip()
                        if line_info and "No such" not in line_info:
                            print(f"  [stderr] {line_info}")
                print(f"  {SUCCESS} 完成")
                results.append((desc, SUCCESS, out[:200] if out else ""))
        except Exception as e:
            print(f"  {FAILURE} 异常: {str(e)[:200]}")
            results.append((desc, FAILURE, str(e)[:100]))

    # 清理后记录磁盘使用
    print("\n--- 清理后磁盘使用 ---")
    after_out = run_print(client, "df -h /", "df -h /")

    after_pct = None
    for line in after_out.split("\n"):
        parts = line.split()
        if parts and parts[-1].endswith("%") and parts[-1] != "Use%":
            after_pct = parts[-1]
            break

    # 汇总
    print("\n" + "=" * 60)
    print("  清理汇总")
    print("=" * 60)
    for desc, status, info in results:
        print(f"  {status} {desc}")

    print(f"\n  清理前: {before_pct or 'N/A'}")
    print(f"  清理后: {after_pct or 'N/A'}")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    main()
