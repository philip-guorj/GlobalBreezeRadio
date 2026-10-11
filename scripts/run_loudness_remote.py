#!/usr/bin/env python3
"""在服务器上执行响度测量"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print


def main():
    client = get_ssh_client()

    print("=" * 60)
    print("  1. 确认依赖和待检测数量")
    print("=" * 60)
    out, err = run(client, "python3 -c 'import psycopg2; print(\"psycopg2 OK\")'")
    print(out or err)

    out, err = run(client,
        "cd /home/ubuntu && python3 -c "
        "'from db_config import get_conn; import psycopg2.extras; "
        "conn = get_conn(); cur = conn.cursor(); "
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NULL\"); "
        "print(f\"待检测(无响度数据): {cur.fetchone()[0]}\"); "
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\"); "
        "print(f\"已有响度数据: {cur.fetchone()[0]}\"); "
        "conn.close()'")
    print(out or err)

    print()
    print("=" * 60)
    print("  2. 开始执行响度检测")
    print("  并发: 10  超时: 25s  --skip-measured")
    print("  📡 共约 35,538 个待检测电台...")
    print("=" * 60)
    print()
    out, err = run(client,
        "cd /home/ubuntu && python3 measure_loudness.py --skip-measured --workers 10 --timeout 25",
        timeout=3600 * 12)
    print(out or err)

    print()
    print("=" * 60)
    print("  3. 检测完成，最终统计")
    print("=" * 60)
    out, err = run(client,
        "cd /home/ubuntu && python3 -c "
        "'from db_config import get_conn; "
        "conn = get_conn(); cur = conn.cursor(); "
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NULL\"); "
        "print(f\"仍缺失: {cur.fetchone()[0]}\"); "
        "cur.execute(\"SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL\"); "
        "print(f\"已有: {cur.fetchone()[0]}\"); "
        "conn.close()'")
    print(out or err)

    client.close()


if __name__ == "__main__":
    main()
