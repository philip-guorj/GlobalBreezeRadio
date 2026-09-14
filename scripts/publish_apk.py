#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
publish_apk.py - 仅 APK 分发（不部署 server 代码、不重启服务）：
1. 校验 version.properties 与 www/index.html meta 一致
2. 将最新 Release APK 复制到 releases/ 留档
3. 上传 APK -> /var/www/breezeradio/breezeradio.apk 并校验远程大小
4. 生成热更包 releases/web-{versionCode}.zip 并上传 web-updates/ 并校验
5. 按 MD5 增量同步站点根目录资源（浏览器/PWA 直接请求根目录 js/css，
   缺失会导致线上 404；app-version.json 永不回传，防止旧清单覆盖线上）
6. 更新线上 app-version.json（versionCode/versionName/apkUrl/apkSize/zipUrl/zipSize/zipMd5）
7. 线上健康检查：app-version.json 一致性 + APK/zip 可下载

用法: python scripts/publish_apk.py
"""
import glob
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.deploy_common import sync_root_assets
from scripts.ssh_client import get_ssh_client, run_print

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REMOTE_DIR = "/var/www/breezeradio"
WWW_DIR = os.path.join(LOCAL_DIR, "www")
RELEASES_DIR = os.path.join(LOCAL_DIR, "releases")
VER_PROP = os.path.join(LOCAL_DIR, "android", "version.properties")
APK_BUILD_DIR = os.path.join(LOCAL_DIR, "android", "app", "build", "outputs", "apk", "release")
BASE_URL = "https://breezeradio.com.cn"


def _read_version():
    vc, vn = 0, ""
    with open(VER_PROP, "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("versionCode="):
                vc = int(line.split("=", 1)[1].strip())
            elif line.startswith("versionName="):
                vn = line.split("=", 1)[1].strip()
    if not vc or not vn:
        sys.exit("❌ 无法从 android/version.properties 读取版本号")
    return vc, vn


def _check_meta_consistent(vc, vn):
    """热更包内 index.html 的 code 必须与服务器一致，否则客户端无限提示更新。"""
    idx = os.path.join(WWW_DIR, "index.html")
    with open(idx, "r", encoding="utf-8") as f:
        html = f.read()
    m1 = re.search(r'<meta name="version" content="([^"]+)"', html)
    m2 = re.search(r'<meta name="app-version-code" content="(\d+)"', html)
    cur = (m1.group(1) if m1 else "?") + "/" + (m2.group(1) if m2 else "?")
    exp = f"{vn}/{vc}"
    if not m1 or m1.group(1) != vn or not m2 or int(m2.group(1)) != vc:
        print(f"❌ index.html meta 不一致: 当前 {cur}, 期望 {exp}")
        return False
    print(f"  ✅ index.html meta 一致: {cur}")
    return True


def _file_md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


# 热更包排除：on-device AI/离线推理大资源（ort-wasm / transformers 等）不随前端热更下发，
# 否则热更包会膨胀到比 APK 还大（9MB+）。此类资源也不随 APK 内置（build.gradle 已排除），
# 如需分发应走独立大资源包渠道。
ZIP_SKIP_DIRS = {"vendor_v2", "learn"}

# 排除的临时/开发文件（防止误打包）
ZIP_SKIP_EXTS = {".bak", ".py", ".xlsx", ".txt", ".md", ".log"}
ZIP_SKIP_NAMES = {
    "cn_stations_check.txt",  # 临时检查结果
    "verify_syntax.py",        # 临时验证脚本
}


def _zip_excluded(rel, filename):
    r = rel.replace("\\", "/")
    parts = r.split("/")
    if any(p in ZIP_SKIP_DIRS for p in parts):
        return True
    if r.endswith(".wasm"):
        return True
    _, ext = os.path.splitext(filename)
    if ext.lower() in ZIP_SKIP_EXTS:
        return True
    if filename in ZIP_SKIP_NAMES:
        return True
    return False


def _sftp_put_verify(sftp, local, remote):
    """上传并校验远程文件大小与本地一致（sftp.put 可能静默缺字节）。"""
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    local_size = os.path.getsize(local)
    if remote_size != local_size:
        sys.exit(f"❌ 上传不完整: {remote} 远端 {remote_size} != 本地 {local_size} bytes")
    print(f"  ✅ 已上传并校验一致 ({local_size} bytes)")


def _build_zip(vc):
    zip_name = f"web-{vc}.zip"
    zip_path = os.path.join(RELEASES_DIR, zip_name)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(WWW_DIR):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ZIP_SKIP_DIRS]
            for f in files:
                if f.startswith("."):
                    continue
                full = os.path.join(root, f)
                rel = os.path.relpath(full, WWW_DIR)
                if rel == "app-version.json" or _zip_excluded(rel, f):
                    continue
                zf.write(full, rel)
    size = os.path.getsize(zip_path)
    md5 = _file_md5(zip_path)
    print(f"  ✅ 已生成 {zip_name} ({size / 1024:.0f} KB, md5={md5[:8]}…)")
    return zip_path, size, md5


def main():
    vc, vn = _read_version()
    print(f"📦 本次版本: {vn} (code={vc})")
    if not _check_meta_consistent(vc, vn):
        sys.exit(1)

    # ---- 定位最新 APK ----
    apk_files = glob.glob(os.path.join(APK_BUILD_DIR, "*.apk"))
    if not apk_files:
        sys.exit(f"❌ 未找到 Release APK: {APK_BUILD_DIR}")
    latest_apk = max(apk_files, key=os.path.getmtime)
    apk_size = os.path.getsize(latest_apk)
    print(f"📱 本地 APK: {os.path.basename(latest_apk)} ({apk_size / 1024 / 1024:.2f} MB)")

    # ---- releases/ 留档 ----
    archive = os.path.join(RELEASES_DIR, os.path.basename(latest_apk))
    if not os.path.exists(archive) or os.path.getsize(archive) != apk_size:
        shutil.copy2(latest_apk, archive)
        print(f"  ✅ 已留档: {archive}")
    else:
        print(f"  📭 已存在留档: {archive}")

    # ---- 热更包 ----
    zip_path, zip_size, zip_md5 = _build_zip(vc)

    # ---- 上传 ----
    client = get_ssh_client()
    sftp = client.open_sftp()
    try:
        run_print(
            client,
            f"mkdir -p {REMOTE_DIR}/web-updates && sudo chown ubuntu:ubuntu {REMOTE_DIR}/web-updates 2>/dev/null; ls -d {REMOTE_DIR}/web-updates",
            "确保目录",
        )

        print("\n⬆️ 上传 APK ...")
        _sftp_put_verify(sftp, latest_apk, f"{REMOTE_DIR}/breezeradio.apk")

        print("\n⬆️ 上传热更包 ...")
        _sftp_put_verify(sftp, zip_path, f"{REMOTE_DIR}/web-updates/web-{vc}.zip")

        print("\n🗂️ 同步站点根目录资源 ...")
        sync_root_assets(client, sftp, WWW_DIR, REMOTE_DIR)

        print("\n📋 更新 app-version.json ...")
        remote_ver = f"{REMOTE_DIR}/app-version.json"
        vinfo = {
            "versionCode": vc,
            "versionName": vn,
            "apkUrl": f"/breezeradio.apk?v={vc}",
            "apkSize": apk_size,
            # zipUrl 带内容指纹：同一 versionCode 二次发布时 zip 字节会变，
            # 而 /web-updates/web-{vc}.zip 是固定 URL，CDN（Cloudflare）会命中旧缓存
            # 继续下发过期热更包。URL 随 md5 变化即可强制回源，避免"同号重发失效"。
            "zipUrl": f"/web-updates/web-{vc}.zip?h={zip_md5[:8]}",
            "zipSize": zip_size,
            "zipMd5": zip_md5,
        }
        try:
            with sftp.open(remote_ver, "r") as f:
                old = json.loads(f.read().decode("utf-8"))
            print(f"  旧清单: v{old.get('versionName')} code={old.get('versionCode')} "
                  f"apk={old.get('apkSize')}B zip={str(old.get('zipMd5'))[:8]}…")
        except Exception as e:
            print(f"  ⚠️ 线上 app-version.json 读取失败({e})，按全量字段写入")

        tmp = os.path.join(tempfile.gettempdir(), "br-app-version-publish.json")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(vinfo, f, ensure_ascii=False, separators=(",", ":"))
        _sftp_put_verify(sftp, tmp, remote_ver)
    finally:
        sftp.close()
        client.close()

    # ---- 线上健康检查 ----
    print("\n🩺 线上健康检查 ...")
    online = {}
    try:
        url = f"{BASE_URL}/app-version.json?v={int(time.time() * 1000)}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        online = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf-8"))
        ok = (online.get("versionCode") == vc and online.get("versionName") == vn
              and online.get("zipMd5") == zip_md5 and online.get("apkSize") == apk_size)
        flag = "一致 ✅" if ok else "❌ 不一致"
        print(f"  线上 app-version.json: v{online.get('versionName')} code={online.get('versionCode')} "
              f"apk={online.get('apkSize')}B zip={str(online.get('zipMd5'))[:8]}… {flag}")
    except Exception as e:
        print(f"  ❌ app-version.json 健康检查失败: {e}")

    try:
        req2 = urllib.request.Request(BASE_URL + "/breezeradio.apk", headers={"User-Agent": "Mozilla/5.0"})
        resp = urllib.request.urlopen(req2, timeout=25)
        resp.read(16)
        print(f"  APK 可下载: HTTP {resp.status}, Content-Length={resp.headers.get('Content-Length')}")
    except Exception as e:
        print(f"  ❌ APK 下载检查失败: {e}")

    # 热更包必须逐字节校验 md5：只比 Content-Length 会被 CDN 缓存的旧包蒙混过关
    #（旧包与本包大小相近时尤其明显），曾因此在同版本号重发时静默下发过期 zip。
    try:
        _zip_url_online = online.get("zipUrl") or f"/web-updates/web-{vc}.zip"
        req3 = urllib.request.Request(BASE_URL + _zip_url_online, headers={"User-Agent": "Mozilla/5.0"})
        resp3 = urllib.request.urlopen(req3, timeout=60)
        _zdata = resp3.read()
        _zonline_md5 = hashlib.md5(_zdata).hexdigest()
        _ok = (_zonline_md5 == zip_md5 and len(_zdata) == zip_size)
        print(f"  热更包可下载: HTTP {resp3.status}, size={len(_zdata)}/{zip_size} "
              f"md5={_zonline_md5[:8]}…/{zip_md5[:8]}… "
              f"cf-cache-status={resp3.headers.get('cf-cache-status')} "
              f"{'一致 ✅' if _ok else '❌ 不一致（疑似 CDN 缓存旧包）'}")
    except Exception as e:
        print(f"  ❌ 热更包下载检查失败: {e}")

    print(f"\n✅ APK 分发完成: {vn} (code={vc})")


if __name__ == "__main__":
    main()
