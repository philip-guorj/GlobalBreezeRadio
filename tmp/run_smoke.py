# -*- coding: utf-8 -*-
"""准备测试目录(新版 admin_server/usage.html + 线上 layout.html)并运行渲染冒烟"""
import os, paramiko

SERVER, USER, KEY = "43.159.51.5", "ubuntu", os.path.expanduser("~/.ssh/tencent-vpn")
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)
sftp = ssh.open_sftp()
for d in ("/tmp/br_admin_test", "/tmp/br_admin_test/admin_templates"):
    try: sftp.mkdir(d)
    except IOError: pass
# 线上 layout.html 作为渲染依赖
sftp.get("/var/www/breezeradio/server/admin_templates/layout.html", r"d:\Working\Claw\radio-pwa\tmp\_remote_layout.html")
sftp.put(r"d:\Working\Claw\radio-pwa\server\admin_server.py", "/tmp/br_admin_test/admin_server.py")
sftp.put(r"d:\Working\Claw\radio-pwa\server\admin_templates\usage.html", "/tmp/br_admin_test/admin_templates/usage.html")
sftp.put(r"d:\Working\Claw\radio-pwa\tmp\_remote_layout.html", "/tmp/br_admin_test/admin_templates/layout.html")
sftp.put(r"d:\Working\Claw\radio-pwa\tmp\smoke_render.py", "/tmp/smoke_render.py")
sftp.close()
_, out, err = ssh.exec_command("cd /tmp/br_admin_test && timeout 90 python3 /tmp/smoke_render.py", timeout=120)
print(out.read().decode("utf-8", errors="replace"))
print("STDERR:", err.read().decode("utf-8", errors="replace")[:2000])
ssh.close()
