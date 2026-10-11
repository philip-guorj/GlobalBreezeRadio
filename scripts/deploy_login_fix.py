#!/usr/bin/env python3
"""部署登录页面闪烁修复到服务器"""
import sys, os, getpass
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

script_dir = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.join(script_dir, '..')
www_dir = os.path.join(project_root, 'www')

client = get_ssh_client()
sftp = client.open_sftp()

# 上传修改后的文件
files_to_upload = ['index.html', 'user-auth.js']
for fname in files_to_upload:
    local = os.path.join(www_dir, fname)
    remote = f'/var/www/breezeradio/{fname}'
    sftp.put(local, remote)
    size = os.path.getsize(local)
    print(f'  ✓ {fname} ({size/1024:.1f} KB) → {remote}')

sftp.close()

# 重启 nginx
out, err = run(client, "sudo nginx -s reload")
print(f"\nnginx reload: {out.strip() if out else 'OK'}")

client.close()
print("\n部署完成！请刷新页面验证登录页不再闪烁。")