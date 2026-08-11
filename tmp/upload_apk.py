#!/usr/bin/env python3
"""上传 APK/AAB 到服务器并校验大小一致性 (v5.13.1)"""
import paramiko
import os
import sys
import json
import tempfile

sys.path.insert(0, r"D:\Working\Claw\radio-pwa")
from dotenv import load_dotenv
load_dotenv()

APK_LOCAL = r"D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release\寰宇听风-5.13.1.apk"
AAB_LOCAL = r"D:\Working\Claw\radio-pwa\android\app\build\outputs\bundle\release\寰宇听风-release.aab"
VERSION_FILE = r"D:\Working\Claw\radio-pwa\www\app-version.json"
REMOTE_DIR = "/var/www/breezeradio"

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(
    os.getenv("BR_SSH_SERVER"), username=os.getenv("BR_SSH_USER"),
    password=os.getenv("BR_SSH_PASSWORD"), timeout=30
)
sftp = ssh.open_sftp()

def upload_with_check(local, remote, label):
    """上传并校验远程大小与本地一致"""
    local_size = os.path.getsize(local)
    print(f"[上传] {label}: {os.path.basename(local)} 本地 {local_size} bytes")
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    print(f"      远程 {remote_size} bytes")
    if remote_size != local_size:
        print(f"[ERROR] {label} 大小不一致！本地 {local_size} vs 远程 {remote_size}")
        sys.exit(1)
    print(f"[OK] {label} 上传完成且大小一致")
    return local_size

# 1. APK
apk_size = upload_with_check(APK_LOCAL, f"{REMOTE_DIR}/breezeradio.apk", "APK")

# 2. AAB（尝试上传，失败仅警告）
try:
    upload_with_check(AAB_LOCAL, f"{REMOTE_DIR}/downloads/breezeradio.aab", "AAB")
except Exception as e:
    print(f"[WARN] AAB 上传失败: {e}")

# 3. app-version.json
with open(VERSION_FILE, "r", encoding="utf-8") as f:
    v = json.load(f)
v["apkSize"] = apk_size  # 确保大小最新

tmp = os.path.join(tempfile.gettempdir(), "br-v.json")
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(v, f, ensure_ascii=False, separators=(",", ":"))

sftp.put(tmp, f"{REMOTE_DIR}/app-version.json")
remote_v = sftp.stat(f"{REMOTE_DIR}/app-version.json").st_size
local_v = os.path.getsize(tmp)
if remote_v != local_v:
    print(f"[ERROR] app-version.json 大小不一致！")
    sys.exit(1)
print(f"[OK] app-version {v['versionName']} (v{v['versionCode']}) 上传完成")
print(json.dumps(v, ensure_ascii=False))

sftp.close()
ssh.close()
print("\n[ALL DONE] 上传全部完成")
