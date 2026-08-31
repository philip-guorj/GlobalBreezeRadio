#!/usr/bin/env python3
"""上传 APK 到服务器并校验大小 + 更新 app-version.json"""
import json
import os
import sys
import time

if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK = r"d:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release\寰宇听风-5.15.0.apk"
REMOTE_APK = "/var/www/breezeradio/breezeradio.apk"
VERSION_CODE = 671
VERSION_NAME = "5.15.0"

if not os.path.exists(APK):
    print("❌ 本地 APK 不存在"); sys.exit(1)
local_size = os.path.getsize(APK)
print(f"本地 APK: {local_size} 字节")

client = get_ssh_client()
sftp = client.open_sftp()

try:
    # 1. 上传 APK
    print("\n=== 1. 上传 APK ===")
    t0 = time.time()
    sftp.put(APK, REMOTE_APK)
    print(f"上传耗时 {time.time()-t0:.1f}s")

    # 2. 校验大小
    remote_size = sftp.stat(REMOTE_APK).st_size
    print(f"远程大小: {remote_size} 字节")
    if remote_size != local_size:
        print(f"❌ 大小不一致！本地 {local_size} vs 远程 {remote_size}")
        sys.exit(1)
    print("✅ 大小完全一致")

    # 3. 更新 app-version.json
    print("\n=== 2. 更新 app-version.json ===")
    version = {"versionCode": VERSION_CODE, "versionName": VERSION_NAME,
               "apkUrl": "/breezeradio.apk?v=" + str(VERSION_CODE), "apkSize": local_size}
    remote_json = "/var/www/breezeradio/app-version.json"
    with sftp.open(remote_json, "w") as f:
        f.write(json.dumps(version))
    run_print(client, f"cat {remote_json}", "app-version.json 内容")

    print("\n✅ 上传完成")
finally:
    sftp.close()
    client.close()
