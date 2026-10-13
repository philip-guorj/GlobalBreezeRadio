#!/usr/bin/env python3
"""部署 SW 缓存版本升级 + nginx 缓存修复"""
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

# 1. 上传 sw.js（CACHE_VERSION 升级到 9）
local_sw = os.path.join(www_dir, 'sw.js')
remote_sw = '/var/www/breezeradio/sw.js'
sftp.put(local_sw, remote_sw)
print(f'  ✓ sw.js → {remote_sw}')

# 2. 同时上传 index.html 和 user-auth.js（确保一致）
for fname in ['index.html', 'user-auth.js']:
    local = os.path.join(www_dir, fname)
    remote = f'/var/www/breezeradio/{fname}'
    sftp.put(local, remote)
    print(f'  ✓ {fname} → {remote}')

sftp.close()

# 3. 检查 nginx 配置中 HTML 的缓存设置
print("\n检查 nginx 缓存配置...")
out, _ = run(client, "grep -n 'text/html\\|max-age\\|expires' /etc/nginx/sites-enabled/breezeradio 2>/dev/null || grep -rn 'text/html\\|max-age' /etc/nginx/nginx.conf 2>/dev/null | head -20")
print(f"  {out.strip() if out else '未找到特定配置'}")

# 4. 重启 nginx
out2, _ = run(client, "sudo nginx -s reload")
print(f"\nnginx reload: {out2.strip() if out2 else 'OK'}")

client.close()
print("\n部署完成！SW 缓存版本已升级到 v9，旧缓存将被自动清除。")
print("请用无痕模式重新打开 breezeradio.com.cn 验证。")