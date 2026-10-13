#!/usr/bin/env python3
"""
在服务器上执行快速响度测量（并行化）

用法:
  python3 scripts/run_quick_loudness.py
  
功能:
  1. 检查服务器状态
  2. 确认待测量数量
  3. 部署高并发脚本
  4. 执行测量（25并发）
  5. 显示最终统计
"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from scripts.ssh_client import get_ssh_client, run

def main():
    print("=" * 60)
    print("  快速响度测量（高并发版）")
    print("=" * 60)
    
    client = get_ssh_client()
    
    # 1. 检查ffmpeg
    print("\n[1/5] 检查ffmpeg...")
    out, err = run(client, "which ffmpeg && ffmpeg -version | head -1")
    print(out or err)
    
    # 2. 确认待测量数量
    print("\n[2/5] 确认待测量数量...")
    out, err = run(client, """
        sudo -u postgres psql -d radiobreeze -t -A -c 
        "SELECT COUNT(*) FROM stations WHERE loudness_db IS NULL AND is_active = TRUE;"
    """)
    pending = int(out.strip()) if out and out.strip().isdigit() else 0
    print(f"  待测量电台数: {pending:,}")
    
    # 3. 部署脚本
    print("\n[3/5] 部署脚本...")
    
    # 读取本地脚本
    script_path = os.path.join(os.path.dirname(__file__), '..', 'server', 'quick_loudness.py')
    with open(script_path, 'r', encoding='utf-8') as f:
        script_content = f.read()
    
    # 上传到服务器
    out, err = run(client, "cat > /home/ubuntu/quick_loudness.py << 'PYEOF'\n" + script_content + "\nPYEOF")
    if out or err:
        print(f"  上传完成")
    
    # 4. 执行测量
    print("\n[4/5] 开始执行响度测量...")
    print("  并发: 25  超时: 15s  采样: 8s")
    print("  预计耗时: 根据待测量数量计算")
    print("-" * 60)
    
    out, err = run(client, 
        "cd /home/ubuntu && python3 quick_loudness.py --workers 25 --timeout 15",
        timeout=3600 * 2)  # 最多2小时
    
    print(out or err)
    
    # 5. 最终统计
    print("\n[5/5] 最终统计...")
    out_rem, err_rem = run(client, """
        sudo -u postgres psql -d radiobreeze -t -A -c 
        "SELECT COUNT(*) FROM stations WHERE loudness_db IS NULL AND is_active = TRUE;"
    """)
    remaining = int(out_rem.strip()) if out_rem and out_rem.strip().isdigit() else 0
    
    out_done, err_done = run(client, """
        sudo -u postgres psql -d radiobreeze -t -A -c 
        "SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL;"
    """)
    done = int(out_done.strip()) if out_done and out_done.strip().isdigit() else 0
    
    print(f"\n  已完成: {done:,}")
    print(f"  剩余待测: {remaining:,}")
    
    client.close()
    
    print("\n" + "=" * 60)
    print("  完成！")
    print("=" * 60)


if __name__ == "__main__":
    main()
