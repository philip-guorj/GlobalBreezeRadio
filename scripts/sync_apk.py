#!/usr/bin/env python3
"""立即同步新 APK 到 downloads/ 兜底路径"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK_SOURCE = os.path.join(LOCAL_DIR, "android", "app", "build", "outputs", "apk", "release")
REMOTE_DIR = "/var/www/breezeradio"

client = get_ssh_client()
sftp = client.open_sftp()

try:
    # 找到最新 APK
    apks = [f for f in os.listdir(APK_SOURCE) if f.endswith('.apk')]
    if not apks:
        print("❌ 未找到本地 APK")
        sys.exit(1)
    apks.sort(key=lambda f: os.path.getmtime(os.path.join(APK_SOURCE, f)), reverse=True)
    local_apk = os.path.join(APK_SOURCE, apks[0])

    # 同步
    try:
        sftp.stat(REMOTE_DIR + "/downloads")
    except FileNotFoundError:
        sftp.mkdir(REMOTE_DIR + "/downloads")
    
    sftp.put(local_apk, REMOTE_DIR + "/downloads/breezeradio.apk")
    sz = os.path.getsize(local_apk)
    print(f"✅ 已同步 {apks[0]} ({sz/1024/1024:.2f} MB) → /downloads/breezeradio.apk")

    # 也同步主路径
    sftp.put(local_apk, REMOTE_DIR + "/寰宇听风.apk")
    print(f"✅ 已同步到 /寰宇听风.apk")
finally:
    sftp.close()
    client.close()
