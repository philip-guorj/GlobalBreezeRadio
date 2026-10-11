#!/usr/bin/env python3
"""通过服务器发送 Sing-box 配置文件到邮箱"""
import sys
sys.path.insert(0, '.')
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
sftp = client.open_sftp()

# 上传配置文件和发送脚本
sftp.put('singbox_config.json', '/tmp/singbox_config.json')

send_script = '''#!/usr/bin/env python3
import smtplib, os
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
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

config_content = open('/tmp/singbox_config.json', encoding='utf-8').read()

msg = MIMEMultipart()
encoded_name = Header("寰宇听风", "utf-8").encode()
msg['From'] = f"{encoded_name} <{user}>"
msg['To'] = f"<{mail_to}>"
msg['Subject'] = Header("Sing-box VPN 配置文件 - 43.159.51.5", "utf-8")

body = """Sing-box VPN 配置文件

使用方法：
1. 下载附件 singbox_config.json 到 iPhone
2. 打开 Sing-box App → Profiles → + → Import from Files
3. 选择 singbox_config.json 导入
4. 回到首页点击开关连接

服务器信息：
  地址: 43.159.51.5
  端口: 40663
  加密: chacha20-ietf-poly1305
"""
msg.attach(MIMEText(body, 'plain', 'utf-8'))

# 附件
att = MIMEText(config_content, 'plain', 'utf-8')
att.add_header('Content-Disposition', 'attachment', filename='singbox_config.json')
msg.attach(att)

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
    print("[OK] Email sent")
except Exception as e:
    print(f"[ERROR] {e}")
    exit(1)
'''

with sftp.open('/tmp/send_singbox.py', 'w') as f:
    f.write(send_script)

sftp.close()

print("=== 发送邮件 ===")
out, err = run(client, 'python3 /tmp/send_singbox.py')
print(out)
if err:
    print(f"[E] {err}")

run(client, 'rm -f /tmp/singbox_config.json /tmp/send_singbox.py')
client.close()
print("[DONE]")