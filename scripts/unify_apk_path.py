#!/usr/bin/env python3
"""统一 APK 路径为 /breezeradio.apk，清理旧文件"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK_SOURCE = os.path.join(LOCAL_DIR, "android", "app", "build", "outputs", "apk", "release")
REMOTE_DIR = "/var/www/breezeradio"

client = get_ssh_client()
sftp = client.open_sftp()

try:
    # 找到最新本地 APK
    apks = [f for f in os.listdir(APK_SOURCE) if f.endswith('.apk')]
    if not apks:
        print("❌ 未找到本地 APK"); sys.exit(1)
    apks.sort(key=lambda f: os.path.getmtime(os.path.join(APK_SOURCE, f)), reverse=True)
    local_apk = os.path.join(APK_SOURCE, apks[0])

    # 上传为主路径
    sftp.put(local_apk, REMOTE_DIR + "/breezeradio.apk")
    sz = os.path.getsize(local_apk)
    print(f"✅ 已上传 /breezeradio.apk ({sz/1024/1024:.2f} MB)")

    # 清理旧 APK 文件
    for f in sftp.listdir(REMOTE_DIR):
        if f.endswith('.apk') and f != 'breezeradio.apk':
            sftp.remove(REMOTE_DIR + "/" + f)
            print(f"🗑️  已删除旧文件: {f}")

    # 清理旧 downloads/ 目录
    try:
        for f in sftp.listdir(REMOTE_DIR + "/downloads"):
            if f.endswith('.apk'):
                sftp.remove(REMOTE_DIR + "/downloads/" + f)
                print(f"🗑️  已删除旧文件: downloads/{f}")
    except FileNotFoundError:
        pass

    # 更新 app-version.json
    import json, tempfile, re
    try:
        v = json.load(sftp.open(REMOTE_DIR + "/app-version.json"))
        v['apkUrl'] = '/breezeradio.apk?v=' + str(v.get('versionCode', 0))
        tmp = os.path.join(tempfile.gettempdir(), 'br-app-version-clean.json')
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(v, f, ensure_ascii=False, separators=(',', ':'))
        sftp.put(tmp, REMOTE_DIR + "/app-version.json")
        print(f"✅ app-version.json 已更新: {json.dumps(v, ensure_ascii=False)}")
    except Exception as e:
        print(f"⚠️  app-version.json 更新失败: {e}")
finally:
    sftp.close()
    client.close()
