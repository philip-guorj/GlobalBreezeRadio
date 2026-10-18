#!/usr/bin/env python3
"""
服务器端每日报告脚本

部署到服务器后，通过 crontab 自动执行。
依赖: /home/ubuntu/daily_report.py (分析日志 + 数据库)
       /home/ubuntu/send_mail.py (统一邮件发送)
       /home/ubuntu/.env_br_report (SMTP 凭据)

用法: python3 /home/ubuntu/run_daily_report_server.py [log_path]
  默认 log_path: /var/log/nginx/access.log

crontab: 0 1 * * * /usr/bin/python3 /home/ubuntu/run_daily_report_server.py >> /var/log/br-daily-report.log 2>&1
"""
import os
import sys
import time
import subprocess
from datetime import datetime, timezone, timedelta

BJ = timezone(timedelta(hours=8))
REPORTS_DIR = "/home/ubuntu/reports"
ANALYSIS_SCRIPT = "/home/ubuntu/daily_report.py"
SEND_MAIL_SCRIPT = "/home/ubuntu/send_mail.py"
LOG_PATH = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"


def dedup_check(report_path: str) -> bool:
    """如果报告在 1 小时内已生成过，返回 True 表示跳过"""
    if os.path.exists(report_path):
        age = time.time() - os.path.getmtime(report_path)
        if age < 3600:
            print(f"⏭️ 跳过：报告 {os.path.basename(report_path)} 已在 {age/60:.0f} 分钟前生成")
            return True
    return False


def send_alert(subject: str, body: str) -> None:
    """异常告警邮件（正常日报不再发信，仅生成报告留档）"""
    if not os.path.exists(SEND_MAIL_SCRIPT):
        print(f"⚠️ send_mail.py 不存在: {SEND_MAIL_SCRIPT}，无法发送告警")
        return
    try:
        r = subprocess.run(
            [sys.executable, SEND_MAIL_SCRIPT, subject, body],
            capture_output=True, text=True, timeout=60,
        )
        print(r.stdout.strip())
        if r.returncode != 0:
            print(f"⚠️ 告警邮件发送失败: {r.stderr}")
    except Exception as e:
        print(f"❌ 告警邮件发送异常: {e}")


def main():
    global ANALYSIS_SCRIPT

    now_bj = datetime.now(BJ)
    today_str = now_bj.strftime("%Y-%m-%d")

    os.makedirs(REPORTS_DIR, exist_ok=True)
    report_path = os.path.join(REPORTS_DIR, f"visit_report_{today_str}.txt")

    if dedup_check(report_path):
        return

    # 检查分析脚本是否存在
    if not os.path.exists(ANALYSIS_SCRIPT):
        alt_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daily_report.py")
        if os.path.exists(alt_path):
            ANALYSIS_SCRIPT = alt_path
        else:
            print(f"❌ 分析脚本不存在: {ANALYSIS_SCRIPT}")
            send_alert(f"❌ 寰宇听风 · 访问日报生成异常 {now_bj.strftime('%Y-%m-%d')}",
                       f"分析脚本不存在: {ANALYSIS_SCRIPT}")
            sys.exit(1)

    # 执行 daily_report.py
    try:
        result = subprocess.run(
            [sys.executable, ANALYSIS_SCRIPT, LOG_PATH],
            capture_output=True, text=True, timeout=120,
        )
        report_body = result.stdout.strip()
        if result.stderr:
            print(f"⚠️ stderr: {result.stderr[:200]}")
    except subprocess.TimeoutExpired:
        print("❌ daily_report.py 执行超时 (120s)")
        send_alert(f"❌ 寰宇听风 · 访问日报生成异常 {today_str}",
                   "daily_report.py 执行超时 (120s)")
        sys.exit(1)
    except Exception as e:
        print(f"❌ 执行失败: {e}")
        send_alert(f"❌ 寰宇听风 · 访问日报生成异常 {today_str}",
                   f"执行失败: {e}")
        sys.exit(1)

    if not report_body:
        print("⚠️ 报告为空")
        send_alert(f"❌ 寰宇听风 · 访问日报生成异常 {today_str}",
                   "daily_report.py 输出为空")
        return

    # 保存报告
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(report_body)
    print(f"📝 报告已保存: {report_path}")

    # 同步到其他目录
    sync_dirs = [
        "/home/ubuntu/radio-pwa/reports",
        "/var/www/breezeradio/reports",
    ]
    for d in sync_dirs:
        if os.path.isdir(d):
            sync_path = os.path.join(d, f"visit_report_{today_str}.txt")
            with open(sync_path, "w", encoding="utf-8") as f:
                f.write(report_body)
            print(f"📋 同步到: {sync_path}")

    # 邮件：仅异常时发送（正常日报不再发信，2026-10-18 用户要求）
    print("⏭️ 日报生成正常，跳过邮件（仅异常时发送）")

    print("✅ 每日报告生成完成")


if __name__ == "__main__":
    main()