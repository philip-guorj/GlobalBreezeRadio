#!/usr/bin/env python3
"""Upload v4.0.0 APK (3.86 MB) + update app-version.json"""
import os, sys, json, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

APK = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "android", "app", "build", "outputs", "apk", "release", "寰宇听风-4.0.0.apk")
REMOTE = "/var/www/breezeradio"

client = get_ssh_client()
sftp = client.open_sftp()
try:
    sz = os.path.getsize(APK)
    sftp.put(APK, REMOTE + "/breezeradio.apk")
    print(f"✅ 已上传 breezeradio.apk ({sz/1024/1024:.2f} MB)")

    v = {"versionCode": 400, "versionName": "4.0.0", "apkUrl": "/breezeradio.apk?v=400", "apkSize": sz}
    tmp = os.path.join(tempfile.gettempdir(), "br-ver-400.json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(v, f, ensure_ascii=False, separators=(",", ":"))
    sftp.put(tmp, REMOTE + "/app-version.json")
    print(f"✅ app-version.json: {json.dumps(v)}")
finally:
    sftp.close()
    client.close()
