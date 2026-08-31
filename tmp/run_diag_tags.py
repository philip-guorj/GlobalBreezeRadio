#!/usr/bin/env python3
import sys
sys.path.insert(0, r"d:\Working\Claw\radio-pwa\scripts")
from ssh_client import get_ssh_client

client = get_ssh_client()
sftp = client.open_sftp()
sftp.put(r"d:\Working\Claw\radio-pwa\tmp\diag_rec_tags.py", "/home/ubuntu/diag_rec_tags.py")
sftp.close()
stdin, stdout, stderr = client.exec_command("cd /home/ubuntu && python3 diag_rec_tags.py", timeout=120)
print(stdout.read().decode("utf-8", errors="replace"))
err = stderr.read().decode("utf-8", errors="replace")
if err.strip():
    print("[STDERR]", err[-3000:])
client.exec_command("rm -f /home/ubuntu/diag_rec_tags.py")
client.close()
