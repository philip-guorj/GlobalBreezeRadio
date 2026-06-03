#!/usr/bin/env python3
"""
服务器端每日报告脚本

部署到服务器后，通过 crontab 自动执行。
依赖: /home/ubuntu/daily_report.py (分析日志 + 数据库)
       /home/ubuntu/.env_br_report (SMTP 凭据)

用法: python3 /home/ubuntu/run_daily_report_server.py [log_path]
  默认 log_path: /var/log/nginx/access.log

crontab: 0 1 * * * /usr/bin/python3 /home/ubuntu/run_daily_report_server.py >> /var/log/br-daily-report.log 2>&1
"""
import os, sys, time, json
import subprocess
import smtplib
from email.mime.text import MIMEText
from email.header import Header
from datetime import datetime, timezone, timedelta

BJ = timezone(timedelta(hours=8))
REPORTS_DIR = "/home/ubuntu/reports"
ANALYSIS_SCRIPT = "/home/ubuntu/daily_report.py"
ENV_FILE = "/home/ubuntu/.env_br_report"
LOG_PATH = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"


# ──────────────── 邮件配置 ────────────────
def load_email_config():
    config = {
        "SMTP_SERVER": "smtp.qq.com",
        "SMTP_PORT": 587,
        "SMTP_USER": "",
        "SMTP_PASSWORD": "",
        "MAIL_TO": "",
    }
    if os.path.exists(ENV_FILE):
        with open(ENV_FILE) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    config[k.strip()] = v.strip()
    for k in config:
        if os.environ.get(k):
            config[k] = os.environ[k]
    return config


def send_email(subject: str, body: str, config: dict) -> bool:
    if not config.get("SMTP_PASSWORD"):
        print("⚠️ 未配置 SMTP_PASSWORD，跳过邮件发送")
        return False
    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风报告", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{config['SMTP_USER']}>"
    msg["To"] = f"<{config['MAIL_TO']}>"
    msg["Subject"] = Header(subject, "utf-8")
    port = int(config.get("SMTP_PORT", 587))
    try:
        if port == 465:
            with smtplib.SMTP_SSL(config["SMTP_SERVER"], port, timeout=30) as server:
                server.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                server.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        else:
            with smtplib.SMTP(config["SMTP_SERVER"], port, timeout=30) as server:
                server.starttls()
                server.login(config["SMTP_USER"], config["SMTP_PASSWORD"])
                server.sendmail(config["SMTP_USER"], [config["MAIL_TO"]], msg.as_string())
        print(f"📧 邮件已发送至 {config['MAIL_TO']}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False


# ──────────────── 防重复检查 ────────────────
def dedup_check(report_path: str) -> bool:
    """如果报告在 1 小时内已生成过，返回 True 表示跳过"""
    if os.path.exists(report_path):
        age = time.time() - os.path.getmtime(report_path)
        if age < 3600:
            print(f"⏭️ 跳过：报告 {os.path.basename(report_path)} 已在 {age/60:.0f} 分钟前生成")
            return True
    return False


# ──────────────── 主流程 ────────────────
def main():
    global ANALYSIS_SCRIPT
    config = load_email_config()

    now_bj = datetime.now(BJ)
    today_str = now_bj.strftime("%Y-%m-%d")

    os.makedirs(REPORTS_DIR, exist_ok=True)
    report_path = os.path.join(REPORTS_DIR, f"visit_report_{today_str}.txt")

    if dedup_check(report_path):
        return

    # 检查分析脚本是否存在
    if not os.path.exists(ANALYSIS_SCRIPT):
        print(f"❌ 分析脚本不存在: {ANALYSIS_SCRIPT}")
        # 尝试用相对路径
        alt_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daily_report.py")
        if os.path.exists(alt_path):
            ANALYSIS_SCRIPT = alt_path
            print(f"  → 使用备用路径: {ANALYSIS_SCRIPT}")
        else:
            sys.exit(1)

    # 执行 daily_report.py
    try:
        result = subprocess.run(
            [sys.executable, ANALYSIS_SCRIPT, LOG_PATH],
            capture_output=True, text=True, timeout=120
        )
        report_body = result.stdout.strip()
        if result.stderr:
            print(f"⚠️ stderr: {result.stderr[:200]}")
    except subprocess.TimeoutExpired:
        print("❌ daily_report.py 执行超时 (120s)")
        sys.exit(1)
    except Exception as e:
        print(f"❌ 执行失败: {e}")
        sys.exit(1)

    if not report_body:
        print("⚠️ 报告为空")
        return

    # 保存报告
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(report_body)
    print(f"📝 报告已保存: {report_path}")

    # 发送邮件
    subject = f"寰宇听风 · 用户访问日报 {today_str}"
    send_email(subject, report_body, config)

    # 同步到本地 reports 目录（可选）
    # 如果 /home/ubuntu/radio-pwa/reports 存在，也保存一份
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

    print("✅ 每日报告生成完成")


if __name__ == "__main__":
    main()
