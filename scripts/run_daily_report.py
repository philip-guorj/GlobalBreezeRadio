#!/usr/bin/env python3
"""
每日用户访问报告 - 本地调度入口
上传分析脚本到服务器，执行并保存报告
结果保存到 releases/reports/ 目录
"""
import os, sys
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

BJ = timezone(timedelta(hours=8))

def main():
    local_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daily_report.py")
    remote_script = "/tmp/daily_report.py"

    client = get_ssh_client()

    # 上传
    sftp = client.open_sftp()
    sftp.put(local_script, remote_script)
    sftp.close()

    # 执行
    out, err = run(client, f"python3 {remote_script} /var/log/nginx/access.log 2>&1")
    if err:
        print(f"[E] {err}")

    # 清理
    run(client, f"rm {remote_script}")

    # 保存报告
    today_str = datetime.now(BJ).strftime('%Y-%m-%d')
    reports_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "reports")
    os.makedirs(reports_dir, exist_ok=True)
    report_path = os.path.join(reports_dir, f"visit_report_{today_str}.txt")
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(out)
    print(f"📝 报告已保存: {report_path}")
    print(out)

    client.close()

if __name__ == '__main__':
    main()
