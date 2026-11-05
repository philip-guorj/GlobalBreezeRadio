#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
publish_apk.py - 仅 APK 分发（不部署 server 代码、不重启服务）：
1. 校验 version.properties 与 www/index.html meta 一致
2. 校验 Release APK 文件名版本号与 version.properties 一致（防残留旧包误发）
3. 将最新 Release APK 复制到 releases/ 留档
4. 上传 APK -> /var/www/breezeradio/breezeradio.apk 并校验远程大小
5. 按 MD5 增量同步站点根目录资源（浏览器/PWA 直接请求根目录 js/css，
   缺失会导致线上 404；app-version.json 永不回传，防止旧清单覆盖线上）
6. 更新线上 app-version.json：
   versionCode/versionName/minApkCode/apkUrl/apkSize/apkCode (+ 可选 zip 字段)
   【默认不发 zip】本脚本是"完整发版"路径，含原生改动；热更只覆盖 www，
   原生 Java 改动不生效，下发 zip 只会让客户端多出一个走不通的"热更"选项
   （选了之后仍提示有更新 = 半残态）。故默认写 minApkCode=本次 code、
   zipUrl=null，明确"本版必须装 APK"。确需给已装新版 APK 的设备补前端时
   才用 --with-zip（少见，且此时 minApkCode 仍写本次 code 以杜绝半残）。
7. 线上健康检查：app-version.json 一致性 + APK 可下载 + （带 zip 时）zip 可下载

用法:
  python scripts/publish_apk.py            # 完整发版（默认，不发 zip）
  python scripts/publish_apk.py --with-zip # 额外生成并下发热更包
"""
import argparse
import atexit
import glob
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.deploy_common import sync_root_assets, copy_www_build_tree
from scripts.minify_www import minify_build_dir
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


def _check_apk_package(apk):
    """生产包必须是 com.globalbreeze.radio，绝不能是沙箱包（.sandbox）。"""
    sdk = (os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
           or os.path.expanduser("~/Library/Android/sdk"))
    aapt2 = sorted(glob.glob(os.path.join(sdk, "build-tools", "*", "aapt2")))
    if not aapt2:
        print("  ⚠️ 未找到 aapt2，跳过包名校验")
        return True
    r = subprocess.run([aapt2[-1], "dump", "badging", apk],
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    line = next((l for l in r.stdout.decode("utf-8", "replace").splitlines()
                 if l.startswith("package:")), "")
    expected = "com.globalbreeze.radio"
    if f"name='{expected}'" not in line:
        print(f"❌ APK 包名不是生产包: {line.strip()}")
        print(f"   期望 name='{expected}'（沙箱包为 {expected}.sandbox，禁止发到生产）")
        return False
    print(f"  ✅ APK 包名校验通过: {expected}")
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


def _build_zip(vc, www_dir=WWW_DIR):
    zip_name = f"web-{vc}.zip"
    zip_path = os.path.join(RELEASES_DIR, zip_name)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(www_dir):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ZIP_SKIP_DIRS]
            for f in files:
                if f.startswith("."):
                    continue
                full = os.path.join(root, f)
                rel = os.path.relpath(full, www_dir)
                if rel == "app-version.json" or _zip_excluded(rel, f):
                    continue
                zf.write(full, rel)
    size = os.path.getsize(zip_path)
    md5 = _file_md5(zip_path)
    print(f"  ✅ 已生成 {zip_name} ({size / 1024:.0f} KB, md5={md5[:8]}…)")
    return zip_path, size, md5


def main(with_zip=False):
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
    # 防残留旧包误发：APK 文件名必须体现当前 versionName（与 deploy_all.py 同规则）。
    # 只按 mtime 取"最新"不够——上次构建的旧包可能仍是 mtime 最新，上传后会覆盖线上
    # 正确答案，且 apkUrl?v= 会虚增到本次 code，客户端下载后版本倒退。
    _m_name = re.search(r"(\d+\.\d+\.\d+)", os.path.basename(latest_apk))
    if not _m_name or _m_name.group(1) != vn:
        sys.exit(f"❌ APK 文件名版本不符: {os.path.basename(latest_apk)} 不含 {vn}\n"
                 f"   请先重建 APK（文件名带版本号）再发布，避免旧包覆盖线上。")
    print(f"  ✅ APK 文件名版本校验通过: {_m_name.group(1)} == {vn}")
    if not _check_apk_package(latest_apk):
        sys.exit(1)

    # ---- releases/ 留档 ----
    archive = os.path.join(RELEASES_DIR, os.path.basename(latest_apk))
    if not os.path.exists(archive) or os.path.getsize(archive) != apk_size:
        shutil.copy2(latest_apk, archive)
        print(f"  ✅ 已留档: {archive}")
    else:
        print(f"  📭 已存在留档: {archive}")

    # minify：复制进临时构建目录后压缩；zip（--with-zip 时）与站点根目录同步
    # 都用压缩产物，仓库 www/ 源文件（唯一真源）保持不动。失败即中止（fail-fast）。
    tmp_root = tempfile.mkdtemp(prefix="br-publish-")
    tmp_www = os.path.join(tmp_root, "www")
    atexit.register(shutil.rmtree, tmp_root, ignore_errors=True)
    copy_www_build_tree(WWW_DIR, tmp_www)
    print("  🔻 minify 构建目录（JS+CSS，esbuild）...")
    minify_build_dir(tmp_www)

    # ---- 热更包（默认不打：本脚本是含原生改动的"完整发版"路径）----
    zip_path, zip_size, zip_md5 = None, 0, ""
    if with_zip:
        zip_path, zip_size, zip_md5 = _build_zip(vc, www_dir=tmp_www)
    else:
        print(f"  📭 默认不发 zip：本版 minApkCode={vc}（含原生改动），"
              f"热更仅覆盖 www 不生效，客户端直接引导装 APK")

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
        if with_zip:
            _sftp_put_verify(sftp, zip_path, f"{REMOTE_DIR}/web-updates/web-{vc}.zip")
        else:
            print("  📭 本版不发 zip，跳过")

        print("\n🗂️ 同步站点根目录资源（minify 后）...")
        sync_root_assets(client, sftp, tmp_www, REMOTE_DIR)

        print("\n📋 更新 app-version.json ...")
        remote_ver = f"{REMOTE_DIR}/app-version.json"
        vinfo = {
            "versionCode": vc,
            "versionName": vn,
            # minApkCode=本次 code：本版含原生改动，native 低于它的设备必须装 APK。
            # 即使 --with-zip 带了热更包也保留该门禁——热更救不了原生改动。
            "minApkCode": vc,
            "apkUrl": f"/breezeradio.apk?v={vc}",
            "apkSize": apk_size,
            # apkCode 与 apkUrl?v= 同源：客户端 getApkCode() 优先读显式字段，
            # 避免 apkUrl 被写坏时静默误判"无需更新 APK"
            "apkCode": vc,
        }
        if with_zip:
            # zipUrl 带内容指纹：同一 versionCode 二次发布时 zip 字节会变，
            # 而 /web-updates/web-{vc}.zip 是固定 URL，CDN（Cloudflare）会命中旧缓存
            # 继续下发过期热更包。URL 随 md5 变化即可强制回源，避免"同号重发失效"。
            vinfo["zipUrl"] = f"/web-updates/web-{vc}.zip?h={zip_md5[:8]}"
            vinfo["zipSize"] = zip_size
            vinfo["zipMd5"] = zip_md5
        else:
            # 显式 null：与"zip 生成失败遗留"区分开，表达"本版有意不提供热更"。
            # deploy_all.py 的继承逻辑见此值即不再沿用线上旧 zipUrl。
            vinfo["zipUrl"] = None
        old = {}
        try:
            with sftp.open(remote_ver, "r") as f:
                old = json.loads(f.read().decode("utf-8")) or {}
            print(f"  旧清单: v{old.get('versionName')} code={old.get('versionCode')} "
                  f"apk={old.get('apkSize')}B zip={str(old.get('zipMd5'))[:8]}…")
        except Exception as e:
            print(f"  ⚠️ 线上 app-version.json 读取失败({e})，按全量字段写入")

        # ===== iOS 商店链接 =====
        # iOS 无法像安卓那样从网站下载 .ipa（Apple 签名机制），只能跳 App Store / TestFlight。
        # 链接来源：本地 .env 的 BR_IOS_STORE_URL 优先，其次继承线上原值。
        # 必须继承 —— 否则每次发版若本地未配置，都会把线上已有的 iosStoreUrl 抹掉。
        _ios_url = os.getenv("BR_IOS_STORE_URL", "").strip() \
            or str(old.get("iosStoreUrl", "") or "").strip()
        if _ios_url:
            vinfo["iosStoreUrl"] = _ios_url
            print(f"  🍎 iosStoreUrl = {_ios_url}")
        else:
            print("  ⚠️ 未配置 BR_IOS_STORE_URL 且线上无历史值，本次不写入 iosStoreUrl")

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
        _zip_ok = (online.get("zipMd5") == zip_md5) if with_zip else (online.get("zipUrl") in (None, ""))
        ok = (online.get("versionCode") == vc and online.get("versionName") == vn
              and online.get("apkSize") == apk_size
              and int(online.get("minApkCode") or 0) == vc
              and int(online.get("apkCode") or 0) == vc
              and _zip_ok)
        flag = "一致 ✅" if ok else "❌ 不一致"
        print(f"  线上 app-version.json: v{online.get('versionName')} code={online.get('versionCode')} "
              f"apk={online.get('apkSize')}B apkCode={online.get('apkCode')} "
              f"minApkCode={online.get('minApkCode')} zip={str(online.get('zipMd5'))[:8]}… {flag}")
        if not ok:
            print(f"  ⚠️ 期望 code={vc} apkSize={apk_size} apkCode={vc} minApkCode={vc} "
                  f"zip={'md5=' + zip_md5[:8] if with_zip else 'null'}")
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
    if with_zip:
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
    else:
        print("  📭 本版不提供热更包（zipUrl=null），跳过 zip 下载检查")

    print(f"\n✅ APK 分发完成: {vn} (code={vc})")


if __name__ == "__main__":
    _ap = argparse.ArgumentParser(description="APK 分发（默认不发热更 zip）")
    _ap.add_argument("--with-zip", action="store_true",
                     help="额外生成并下发热更包（少见；minApkCode 仍写本次 code）")
    _args = _ap.parse_args()
    main(with_zip=_args.with_zip)
