#!/usr/bin/env python3
"""上传新的 3.86MB APK"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

APK = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "android", "app", "build", "outputs", "apk", "release", "寰宇听风-4.1.0.apk")
REMOTE = "/var/www/breezeradio"

client = get_ssh_client()
sftp = client.open_sftp()
try:
    sz = os.path.getsize(APK)
    print(f"本地 APK: {sz/1024/1024:.2f} MB")
    sftp.put(APK, REMOTE + "/breezeradio.apk")
    print("✅ 已上传 breezeradio.apk")

    import json, tempfile
    v = {"versionCode": 401, "versionName": "4.1.0", "apkUrl": "/breezeradio.apk?v=401", "apkSize": sz}
    tmp = os.path.join(tempfile.gettempdir(), "br-ver.json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(v, f, ensure_ascii=False, separators=(",", ":"))
    sftp.put(tmp, REMOTE + "/app-version.json")
    print(f"✅ app-version.json: {json.dumps(v)}")
finally:
    sftp.close()
    client.close()
