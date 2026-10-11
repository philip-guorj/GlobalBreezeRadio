#!/usr/bin/env python3
"""通过 QQ 邮箱 SMTP 发送昨日用户访问报告"""
import os, smtplib, sys

account = os.environ.get('QQ_EMAIL_ACCOUNT', '').strip()
auth_code = os.environ.get('QQ_EMAIL_AUTH_CODE', '').strip()

print(f'Account: {account}')
print(f'Auth code length: {len(auth_code)}')

if not account or not auth_code:
    print('请设置环境变量 QQ_EMAIL_ACCOUNT 和 QQ_EMAIL_AUTH_CODE')
    sys.exit(1)

report_path = sys.argv[1] if len(sys.argv) > 1 else ''
if not report_path:
    print('用法: python send_report_email.py <报告文件路径>')
    sys.exit(1)

with open(report_path, 'r', encoding='utf-8') as f:
    body = f.read()

from email.mime.text import MIMEText
msg = MIMEText(body, 'plain', 'utf-8')
msg['From'] = account
msg['To'] = account
msg['Subject'] = '寰宇听风 · 昨日用户访问分析 (2026-06-08)'

try:
    print(f'正在连接 smtp.qq.com:465 ...')
    server = smtplib.SMTP_SSL('smtp.qq.com', 465, timeout=15)
    server.set_debuglevel(1)
    print(f'正在登录 {account} ...')
    server.login(account, auth_code)
    print(f'正在发送 ...')
    server.sendmail(account, [account], msg.as_string())
    server.quit()
    print('邮件已发送成功')
except Exception as e:
    print(f'发信失败: {e}')
    sys.exit(1)
