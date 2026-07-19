#!/usr/bin/env python3
"""上传 4.1.0 APK 到网站"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

APK_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        "android", "app", "build", "outputs", "apk", "release", "寰宇听风-4.1.0.apk")
REMOTE_DIR = "/var/www/breezeradio"

client = get_ssh_client()
sftp = client.open_sftp()

try:
    sz = os.path.getsize(APK_PATH)
    sftp.put(APK_PATH, REMOTE_DIR + "/breezeradio.apk")
    print(f"✅ 已上传 breezeradio.apk ({sz/1024/1024:.2f} MB)")

    # app-version.json
    import json, tempfile
    v = {"versionCode": 401, "versionName": "4.1.0", "apkUrl": "/breezeradio.apk?v=401", "apkSize": sz}
    tmp = os.path.join(tempfile.gettempdir(), "br-app-version-410.json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(v, f, ensure_ascii=False, separators=(",", ":"))
    sftp.put(tmp, REMOTE_DIR + "/app-version.json")
    print(f"✅ app-version.json 已更新: {json.dumps(v)}")
finally:
    sftp.close()
    client.close()
