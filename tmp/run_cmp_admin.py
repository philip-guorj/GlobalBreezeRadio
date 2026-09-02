# -*- coding: utf-8 -*-
"""对比本地与线上 admin_server.py 及模板；查看 br-admin 服务配置"""
import os, hashlib, paramiko

LOCAL_SRV = r"d:\Working\Claw\radio-pwa\server\admin_server.py"
LOCAL_TPL = r"d:\Working\Claw\radio-pwa\server\admin_templates\usage.html"
local_md5_srv = hashlib.md5(open(LOCAL_SRV, "rb").read()).hexdigest()
local_md5_tpl = hashlib.md5(open(LOCAL_TPL, "rb").read()).hexdigest()
print("本地 admin_server.py md5:", local_md5_srv)
print("本地 usage.html      md5:", local_md5_tpl)

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
cmds = [
    "md5sum /home/ubuntu/admin_server.py /home/ubuntu/admin_templates/usage.html",
    "cat /etc/systemd/system/br-admin.service",
    "ls -la /home/ubuntu/admin_templates/ 2>/dev/null | head -20",
]
for cmd in cmds:
    _, o, e = ssh.exec_command(cmd, timeout=30)
    print("$", cmd)
    print(o.read().decode("utf-8", errors="replace"))
    err = e.read().decode("utf-8", errors="replace").strip()
    if err: print("ERR:", err)
ssh.close()
