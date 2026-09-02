# -*- coding: utf-8 -*-
"""下载线上 admin_server.py / usage.html 并与本地 diff，确认可安全覆盖"""
import os, paramiko, difflib, io, sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
LOCAL_SRV = r"d:\Working\Claw\radio-pwa\server\admin_server.py"
LOCAL_TPL = r"d:\Working\Claw\radio-pwa\server\admin_templates\usage.html"
TMP_SRV = r"d:\Working\Claw\radio-pwa\tmp\_remote_admin_server.py"
TMP_TPL = r"d:\Working\Claw\radio-pwa\tmp\_remote_usage.html"

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect("43.159.51.5", username="ubuntu",
            pkey=paramiko.RSAKey.from_private_key_file(os.path.expanduser("~/.ssh/tencent-vpn")), timeout=15)
sftp = ssh.open_sftp()
sftp.get("/var/www/breezeradio/server/admin_server.py", TMP_SRV)
sftp.get("/var/www/breezeradio/server/admin_templates/usage.html", TMP_TPL)
sftp.close()
ssh.close()

def diff_report(name, local, remote, max_lines=400):
    a = open(local, encoding="utf-8").read().splitlines()
    b = open(remote, encoding="utf-8").read().splitlines()
    print(f"\n===== {name}: 本地{len(a)}行 vs 线上{len(b)}行 =====")
    sm = difflib.SequenceMatcher(None, a, b)
    ops = [o for o in sm.get_opcodes() if o[0] != "equal"]
    adds = sum(o[4] - o[3] for o in ops if o[0] == "insert")
    dels = sum(o[2] - o[1] for o in ops if o[0] == "delete")
    repl = sum(max(o[2] - o[1], o[4] - o[3]) for o in ops if o[0] == "replace")
    print(f"差异块 {len(ops)} 处 (新增+{adds} 删除-{dels} 替换~{repl} 行)")
    shown = 0
    for tag, i1, i2, j1, j2 in ops:
        if shown >= max_lines: print("...(截断)"); break
        print(f"--- [{tag}] 本地{i1}:{i2} vs 线上{j1}:{j2}")
        for line in a[i1:i2][:6]: print("  本地- | " + line[:160])
        for line in b[j1:j2][:6]: print("  线上+ | " + line[:160])
        shown += (i2 - i1) + (j2 - j1) + 1

diff_report("admin_server.py", LOCAL_SRV, TMP_SRV)
diff_report("usage.html", LOCAL_TPL, TMP_TPL)
