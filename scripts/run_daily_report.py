#!/usr/bin/env python3
"""
每日用户访问报告 - 本地调度入口
上传分析脚本到服务器，执行分析，保存报告，发送邮件
"""
import os
import sys
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

BJ = timezone(timedelta(hours=8))


def main():
    local_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daily_report.py")
    remote_script = "/tmp/daily_report.py"

    client = get_ssh_client()

    # 上传分析脚本
    sftp = client.open_sftp()
    sftp.put(local_script, remote_script)
    sftp.close()

    # 执行分析
    out, err = run(client, f"python3 {remote_script} /var/log/nginx/access.log 2>&1")
    if err:
        print(f"[E] {err}")

    # 清理
    run(client, f"rm {remote_script}")

    # 保存报告到本地
    now = datetime.now(BJ)
    start_date = (now - timedelta(hours=24)).strftime("%Y-%m-%d")
    end_date = now.strftime("%Y-%m-%d")
    reports_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "reports")
    os.makedirs(reports_dir, exist_ok=True)
    report_path = os.path.join(reports_dir, f"visit_report_{start_date}_to_{end_date}.txt")
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(out)
    print(f"📝 报告已保存: {report_path}")
    print(out)

    # 通过服务器端的 send_mail.py 发送邮件
    if out.strip():
        # 上传 send_mail.py 到服务器
        local_send_mail = os.path.join(os.path.dirname(os.path.abspath(__file__)), "send_mail.py")
        remote_send_mail = "/tmp/send_mail.py"
        sftp = client.open_sftp()
        sftp.put(local_send_mail, remote_send_mail)
        sftp.close()

        # 在服务器上发送邮件
        subject = f"寰宇听风 · 用户访问日报 {start_date}"
        # 将报告正文写入临时文件，避免命令行转义问题
        run(client, f"cat > /tmp/report_body.txt << 'REPORT_EOF'\n{out}\nREPORT_EOF")
        mail_out, mail_err = run(client, f"python3 {remote_send_mail} '{subject}' /tmp/report_body.txt", timeout=60)
        print(mail_out)
        if mail_err:
            print(f"[E] 邮件: {mail_err}")

        # 清理
        run(client, f"rm {remote_send_mail} /tmp/report_body.txt")

    client.close()


if __name__ == "__main__":
    main()