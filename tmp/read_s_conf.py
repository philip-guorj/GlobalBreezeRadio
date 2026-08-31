# -*- coding: utf-8 -*-
import paramiko

SSH = dict(hostname="43.159.51.5", username="ubuntu", password="gRj!0@0711", timeout=20)

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(**SSH)

cmds = [
    "cat /etc/nginx/sites-enabled/s_subdomain",
    "echo '===== nginx -t ====='; sudo nginx -t 2>&1",
]
for c in cmds:
    print("=== CMD:", c)
    stdin, stdout, stderr = client.exec_command(c, timeout=30)
    out = stdout.read().decode("utf-8", "replace")
    err = stderr.read().decode("utf-8", "replace")
    print(out.strip())
    if err.strip():
        print("[stderr]", err.strip()[:1000])
client.close()
print("done")
