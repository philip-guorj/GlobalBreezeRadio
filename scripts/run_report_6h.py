#!/usr/bin/env python3
"""
每6小时用户访问报告 - 本地调度入口
上传分析脚本到服务器，执行并邮件发送报告到指定邮箱
结果同时保存到 reports/ 目录
"""
import os, sys, time
import smtplib
from email.mime.text import MIMEText
from email.header import Header

from datetime import datetime, timezone, timedelta
from dotenv import load_dotenv

load_dotenv()

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

BJ = timezone(timedelta(hours=8))

# SMTP 配置
SMTP_SERVER = os.getenv("BR_SMTP_SERVER", "smtp.qq.com")
SMTP_PORT = int(os.getenv("BR_SMTP_PORT", "587"))
SMTP_USER = os.getenv("BR_SMTP_USER", "philip.guo@foxmail.com")
SMTP_PASSWORD = os.getenv("BR_SMTP_PASSWORD", "")
MAIL_TO = os.getenv("BR_MAIL_TO", "philip.guo@foxmail.com")

def send_email(subject: str, body: str):
    """通过 SMTP 发送邮件"""
    if not SMTP_PASSWORD:
        print("⚠️ 未配置 BR_SMTP_PASSWORD，跳过邮件发送。请在 .env 中设置 QQ邮箱 SMTP 授权码。")
        return False

    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风报告", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{SMTP_USER}>"
    msg["To"] = f"<{MAIL_TO}>"
    msg["Subject"] = Header(subject, "utf-8")

    try:
        if SMTP_PORT == 465:
            with smtplib.SMTP_SSL(SMTP_SERVER, SMTP_PORT, timeout=30) as server:
                server.login(SMTP_USER, SMTP_PASSWORD)
                server.sendmail(SMTP_USER, [MAIL_TO], msg.as_string())
        else:
            with smtplib.SMTP(SMTP_SERVER, SMTP_PORT, timeout=30) as server:
                server.starttls()
                server.login(SMTP_USER, SMTP_PASSWORD)
                server.sendmail(SMTP_USER, [MAIL_TO], msg.as_string())
        print(f"📧 邮件已发送至 {MAIL_TO}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False

def main():
    hours = int(sys.argv[1]) if len(sys.argv) > 1 else 6
    if len(sys.argv) > 2:
        mail_to = sys.argv[2]
    else:
        mail_to = MAIL_TO

    now_bj = datetime.now(BJ)
    period_key = now_bj.strftime('%Y-%m-%d_%H')
    today_str = now_bj.strftime('%Y-%m-%d')

    # === 防重复检查：当前小时窗口内已生成过报告则跳过 ===
    reports_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "reports")
    os.makedirs(reports_dir, exist_ok=True)
    report_path = os.path.join(reports_dir, f"visit_report_{period_key}.txt")
    if os.path.exists(report_path):
        file_age = time.time() - os.path.getmtime(report_path)
        if file_age < 3600:  # 1小时内已生成
            print(f"⏭️ 跳过：报告 visit_report_{period_key}.txt 已在 {file_age/60:.0f} 分钟前生成")
            return
    # ================================

    # 上传远程分析脚本
    local_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "report_6h.py")
    remote_script = "/tmp/report_6h.py"

    client = get_ssh_client()

    sftp = client.open_sftp()
    sftp.put(local_script, remote_script)
    sftp.close()

    # 执行远程分析
    log_path = "/var/log/nginx/access.log"
    out, err = run(client, f"python3 {remote_script} {log_path} {hours} 2>&1")
    if err:
        print(f"[E] {err}")

    # 清理
    run(client, f"rm {remote_script}")
    client.close()

    if not out.strip():
        print("⚠️ 报告内容为空")
        return

    # 保存本地（reports_dir/report_path 已在防重复检查中初始化）
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(out)
    print(f"📝 报告已保存: {report_path}")

    # 打印摘要
    summary_lines = []
    for line in out.split("\n"):
        if any(line.strip().startswith(p) for p in ["  📊", "    独立", "    总会", "    总请", "=", "  寰宇", "  时间窗口", "  生成时间"]):
            summary_lines.append(line.strip())
    print("\n".join(summary_lines))

    # 发送邮件
    # 构造简洁的邮件正文（去除过多冗余行，每个IP显示一行摘要）
    email_body_lines = []
    for line in out.split("\n"):
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#") or stripped.startswith("📊") or stripped.startswith("─") or stripped.startswith("=") or stripped.startswith("时间:") or stripped.startswith("请求:") or stripped.startswith("UA:") or stripped.startswith("📱") or stripped.startswith("💻") or stripped.startswith("🍎") or stripped.startswith("🌐") or stripped.startswith("🤖") or stripped.startswith("  寰宇") or stripped.startswith("  时间窗口") or stripped.startswith("  生成时间") or stripped.startswith("    独立") or stripped.startswith("    总会") or stripped.startswith("    总请"):
            email_body_lines.append(stripped)

    email_body = "\n".join(email_body_lines)
    subject = f"寰宇听风 {today_str} 访问报告 ({hours}小时窗口)"
    send_email(subject, out)

if __name__ == '__main__':
    main()
