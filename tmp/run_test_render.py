# -*- coding: utf-8 -*-
"""上传新版 admin_server.py 至 /tmp/br_admin_test 并运行真实数据渲染测试"""
import os, paramiko

SERVER, USER, KEY = "43.159.51.5", "ubuntu", os.path.expanduser("~/.ssh/tencent-vpn")
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)
sftp = ssh.open_sftp()
for remote_dir in ("/tmp/br_admin_test", "/tmp/br_admin_test/admin_templates"):
    try: sftp.mkdir(remote_dir)
    except IOError: pass
sftp.put(r"d:\Working\Claw\radio-pwa\server\admin_server.py", "/tmp/br_admin_test/admin_server.py")
sftp.put(r"d:\Working\Claw\radio-pwa\server\admin_templates\usage.html", "/tmp/br_admin_test/admin_templates/usage.html")
sftp.put(r"d:\Working\Claw\radio-pwa\tmp\test_usage_render.py", "/tmp/test_usage_render.py")
sftp.close()
_, out, err = ssh.exec_command("cd /tmp/br_admin_test && timeout 90 python3 /tmp/test_usage_render.py", timeout=120)
print(out.read().decode("utf-8", errors="replace"))
print("STDERR:", err.read().decode("utf-8", errors="replace")[:2000])
ssh.close()
