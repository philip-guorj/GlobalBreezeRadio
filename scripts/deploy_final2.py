#!/usr/bin/env python3
import sys, os, json, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REMOTE = "/var/www/breezeradio"
c = get_ssh_client()
sftp = c.open_sftp()

# APK
apk_dir = os.path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release')
apks = [f for f in os.listdir(apk_dir) if f.endswith('.apk')]
apks.sort(key=lambda f: os.path.getmtime(os.path.join(apk_dir, f)), reverse=True)
latest_apk = os.path.join(apk_dir, apks[0])
sftp.put(latest_apk, f"{REMOTE}/breezeradio.apk")
apk_size = os.path.getsize(latest_apk)
print(f"APK: {apks[0]} ({apk_size} bytes)")

# app-version.json
with open(os.path.join(ROOT, 'android', 'version.properties')) as f:
    for line in f:
        if line.startswith("versionCode="): vc = int(line.split("=",1)[1].strip())
        elif line.startswith("versionName="): vn = line.split("=",1)[1].strip()
v = {"versionCode": vc, "versionName": vn, "apkUrl": f"/breezeradio.apk?v={vc}", "apkSize": apk_size}
with open(os.path.join(tempfile.gettempdir(), "br-ver.json"), "w", encoding="utf-8") as f:
    json.dump(v, f, ensure_ascii=False, separators=(",",":"))
sftp.put(os.path.join(tempfile.gettempdir(), "br-ver.json"), f"{REMOTE}/app-version.json")
print(f"app-version.json: {vn} (code={vc})")

sftp.close()
c.close()
