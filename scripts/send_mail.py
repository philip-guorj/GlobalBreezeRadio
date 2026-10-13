#!/usr/bin/env python3
"""
统一邮件发送脚本 - 供所有模块调用

配置来源（优先级从高到低）：
  1. 环境变量: SMTP_SERVER, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_TO
  2. 配置文件: /home/ubuntu/.env_br_report（仅服务器端）
  3. 默认值: smtp.qq.com:587

用法:
  # 发送纯文本邮件
  python scripts/send_mail.py "主题" "邮件正文"
  python scripts/send_mail.py "主题" /path/to/body.txt

  # 从 stdin 读取正文
  echo "正文内容" | python scripts/send_mail.py "主题" -

  # 发送带附件的邮件
  python scripts/send_mail.py "主题" "正文" --attach /path/to/file.pdf

  # 指定收件人
  python scripts/send_mail.py "主题" "正文" --to other@example.com

  # 作为模块导入
  from scripts.send_mail import send_email, load_config
  config = load_config()
  send_email("主题", "正文", config)
"""

import os
import sys
import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from email.mime.base import MIMEBase
from email.header import Header
from email import encoders
from typing import Optional, Dict


# ──────────────── 配置加载 ────────────────
CONFIG_FILE = "/home/ubuntu/.env_br_report"

DEFAULTS = {
    "SMTP_SERVER": "smtp.qq.com",
    "SMTP_PORT": "587",
    "SMTP_USER": "",
    "SMTP_PASSWORD": "",
    "MAIL_TO": "",
}


def load_config(config_file: str = CONFIG_FILE) -> Dict[str, str]:
    """加载 SMTP 配置：文件 → 环境变量覆盖 → 默认值"""
    config = dict(DEFAULTS)

    # 1. 从配置文件加载
    if os.path.exists(config_file):
        with open(config_file, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    config[k.strip()] = v.strip()

    # 2. 环境变量覆盖
    for k in config:
        env_val = os.environ.get(k)
        if env_val:
            config[k] = env_val

    return config


def send_email(
    subject: str,
    body: str,
    config: Optional[Dict[str, str]] = None,
    to: Optional[str] = None,
    cc: Optional[str] = None,
    attachments: Optional[list] = None,
    sender_name: str = "寰宇听风报告",
) -> bool:
    """
    发送邮件

    Args:
        subject:     邮件主题
        body:        邮件正文（纯文本）
        config:      SMTP 配置字典，为 None 时自动加载
        to:          收件人，为 None 时使用 config['MAIL_TO']
        cc:          抄送人
        attachments: 附件路径列表
        sender_name: 发件人显示名称

    Returns:
        True 发送成功，False 失败
    """
    if config is None:
        config = load_config()

    smtp_user = config.get("SMTP_USER", "")
    smtp_password = config.get("SMTP_PASSWORD", "")
    mail_to = to or config.get("MAIL_TO", "")
    mail_cc = cc or ""

    if not smtp_password:
        print("⚠️ 未配置 SMTP_PASSWORD，跳过邮件发送")
        return False
    if not mail_to:
        print("⚠️ 未配置收件人，跳过邮件发送")
        return False

    smtp_server = config.get("SMTP_SERVER", "smtp.qq.com")
    smtp_port = int(config.get("SMTP_PORT", 587))

    # 构建邮件
    if attachments:
        msg = MIMEMultipart()
        msg.attach(MIMEText(body, "plain", "utf-8"))
        for filepath in attachments:
            if not os.path.exists(filepath):
                print(f"⚠️ 附件不存在: {filepath}")
                continue
            with open(filepath, "rb") as f:
                part = MIMEBase("application", "octet-stream")
                part.set_payload(f.read())
                encoders.encode_base64(part)
                part.add_header(
                    "Content-Disposition",
                    f'attachment; filename="{Header(os.path.basename(filepath), "utf-8").encode()}"',
                )
                msg.attach(part)
    else:
        msg = MIMEText(body, "plain", "utf-8")

    encoded_name = Header(sender_name, "utf-8").encode()
    msg["From"] = f"{encoded_name} <{smtp_user}>"
    msg["To"] = f"<{mail_to}>"
    if mail_cc:
        msg["Cc"] = f"<{mail_cc}>"
    msg["Subject"] = Header(subject, "utf-8")

    # 收件人列表：To + Cc
    recipients = [mail_to]
    if mail_cc:
        recipients.append(mail_cc)

    # 发送
    try:
        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_server, smtp_port, timeout=30) as server:
                server.login(smtp_user, smtp_password)
                server.sendmail(smtp_user, recipients, msg.as_string())
        else:
            with smtplib.SMTP(smtp_server, smtp_port, timeout=30) as server:
                server.starttls()
                server.login(smtp_user, smtp_password)
                server.sendmail(smtp_user, recipients, msg.as_string())
        print(f"📧 邮件已发送至 {', '.join(recipients)}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False


# ──────────────── CLI 入口 ────────────────
def _cli():
    import argparse

    parser = argparse.ArgumentParser(
        description="统一邮件发送脚本",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例:
  python send_mail.py "日报" "今日数据..."
  python send_mail.py "日报" report.txt
  echo "正文" | python send_mail.py "日报" -
  python send_mail.py "日报" "正文" --attach file.pdf
  python send_mail.py "日报" "正文" --to other@qq.com
        """,
    )
    parser.add_argument("subject", help="邮件主题")
    parser.add_argument("body", nargs="?", default="-", help="邮件正文，或文件路径，或 - 从 stdin 读取")
    parser.add_argument("--to", "-t", help="收件人邮箱（默认使用配置中的 MAIL_TO）")
    parser.add_argument("--cc", "-c", default=None, help="抄送人邮箱")
    parser.add_argument("--attach", "-a", action="append", default=[], help="附件路径（可多次指定）")
    parser.add_argument("--name", "-n", default="寰宇听风报告", help="发件人显示名称")
    parser.add_argument("--config", "-g", default=CONFIG_FILE, help="配置文件路径")

    args = parser.parse_args()

    # 读取正文
    if args.body == "-":
        body = sys.stdin.read()
    elif os.path.exists(args.body):
        with open(args.body, encoding="utf-8") as f:
            body = f.read()
    else:
        body = args.body

    config = load_config(args.config)
    ok = send_email(
        subject=args.subject,
        body=body,
        config=config,
        to=args.to,
        cc=args.cc,
        attachments=args.attach,
        sender_name=args.name,
    )
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    _cli()