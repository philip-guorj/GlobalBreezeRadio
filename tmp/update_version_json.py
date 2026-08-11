#!/usr/bin/env python3
"""更新 app-version.json 到 5.13.1 (666) 并返回 APK 大小"""
import os
import json

APK_DIR = r"D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release"
VERSION_FILE = r"D:\Working\Claw\radio-pwa\www\app-version.json"

# 找到最新 APK
apks = [f for f in os.listdir(APK_DIR) if f.endswith(".apk")]
print("APK 列表:", apks)
if not apks:
    raise SystemExit("未找到 APK")

apk_path = os.path.join(APK_DIR, apks[0])
apk_size = os.path.getsize(apk_path)
print(f"最新 APK: {apks[0]}  {apk_size} bytes ({apk_size/1024/1024:.2f} MB)")

# 更新 app-version.json
with open(VERSION_FILE, "r", encoding="utf-8") as f:
    v = json.load(f)

v["versionCode"] = 666
v["versionName"] = "5.13.1"
v["apkUrl"] = "/breezeradio.apk?v=666"
v["apkSize"] = apk_size

with open(VERSION_FILE, "w", encoding="utf-8") as f:
    json.dump(v, f, ensure_ascii=False, separators=(",", ":"))

print("更新后:", json.dumps(v, ensure_ascii=False))
print("[OK] app-version.json 已更新")
