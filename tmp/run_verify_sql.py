"""上传 verify_sql.py 到服务器并执行（只读验证）"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from scripts.ssh_client import get_ssh_client, run_print

client = get_ssh_client()
sftp = client.open_sftp()
sftp.put(r"d:\Working\Claw\radio-pwa\tmp\verify_sql.py", "/tmp/verify_sql.py")
sftp.close()
run_print(client, "python3 /tmp/verify_sql.py", "SQL 验证结果", max_lines=60)
client.close()
print("\nDONE")
