#!/usr/bin/env python3
"""通过服务器发送开发历史文档到邮箱"""
import sys
sys.path.insert(0, '.')
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
sftp = client.open_sftp()

# 上传文档到服务器
print("=== 上传文档到服务器 ===")
sftp.put('DEVELOPMENT_HISTORY.md', '/tmp/dev_history.md')

# 上传发送脚本
send_script = '''#!/usr/bin/env python3
import smtplib, os
from email.mime.text import MIMEText
from email.header import Header

config = {}
with open('/home/ubuntu/.env_br_report') as f:
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            config[k.strip()] = v.strip()

user = config.get('SMTP_USER', '')
password = config.get('SMTP_PASSWORD', '')
mail_to = config.get('MAIL_TO', user)
port = int(config.get('SMTP_PORT', 587))
server = config.get('SMTP_SERVER', 'smtp.qq.com')

print(f"SMTP: {server}:{port}")
print(f"User: {user}")
print(f"To: {mail_to}")

if not password:
    print("[ERROR] SMTP_PASSWORD not configured")
    exit(1)

content = open('/tmp/dev_history.md', encoding='utf-8').read()

msg = MIMEText(content, 'plain', 'utf-8')
encoded_name = Header("寰宇听风", "utf-8").encode()
msg['From'] = f"{encoded_name} <{user}>"
msg['To'] = f"<{mail_to}>"
msg['Subject'] = Header("寰宇听风 - 开发历史与独特优势", "utf-8")

try:
    if port == 465:
        with smtplib.SMTP_SSL(server, port, timeout=30) as s:
            s.login(user, password)
            s.sendmail(user, [mail_to], msg.as_string())
    else:
        with smtplib.SMTP(server, port, timeout=30) as s:
            s.starttls()
            s.login(user, password)
            s.sendmail(user, [mail_to], msg.as_string())
    print("[OK] Email sent successfully")
except Exception as e:
    print(f"[ERROR] {e}")
    exit(1)
'''

with sftp.open('/tmp/send_dev.py', 'w') as f:
    f.write(send_script)

sftp.close()

print("=== 服务器端发送邮件 ===")
out, err = run(client, 'python3 /tmp/send_dev.py')
print(out)
if err:
    print(f"[E] {err}")

# 清理
run(client, 'rm -f /tmp/dev_history.md /tmp/send_dev.py')
client.close()
print("\n[DONE]")