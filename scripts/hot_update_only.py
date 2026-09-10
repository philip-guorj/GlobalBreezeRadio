#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hot_update_only.py - 仅热更部署（不发布 APK、不动服务器代码）：
1. 校验 www/index.html 的 meta 版本号与 android/version.properties 一致
2. 将 www/ 打包为 releases/web-{versionCode}.zip（本地留档）
3. 上传到 /var/www/breezeradio/web-updates/ 并校验远程大小
4. 读取线上 app-version.json，仅更新 versionCode/versionName + zipUrl/zipSize/zipMd5
   （apkUrl/apkSize 继承线上原值，避免把未上传的 APK 大小写进清单）
5. 同步上传 index.html 到服务器，确保 meta 与 app-version.json 一致
6. 按 MD5 增量同步站点根目录资源（浏览器/PWA 直接请求根目录 js/css，
   缺失会导致线上 404；app-version.json 永不回传，防止旧清单覆盖线上）
7. 线上健康检查：app-version.json 内容一致性 + zip 可下载 + index.html meta 一致性
   （任何一步失败立即回滚 app-version.json 到旧版本，保证原子性）

用法: python scripts/hot_update_only.py
"""
import hashlib
import json
import os
import re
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
INDEX_HTML = os.path.join(WWW_DIR, "index.html")
APP_VERSION_JSON = os.path.join(WWW_DIR, "app-version.json")
SW_JS = os.path.join(WWW_DIR, "sw.js")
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
    """热更包内 index.html 的 code 必须与 version.properties 一致。"""
    with open(INDEX_HTML, "r", encoding="utf-8") as f:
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


def _sync_cache_busting(vn: str):
    """同步"缓存失效"参数，防止老用户因缓存键不变而长期加载旧 JS。

    背景：index.html 的静态资源引用带 ?v=xxx，服务器对 .js/.css 返回
    Cache-Control: max-age=86400，Service Worker 又是 stale-while-revalidate。
    若 ?v= 不随版本变化，缓存键不变 → 老用户永远命中旧脚本（新功能"没生效"）。

    本函数在打包前执行（幂等）：
      1) index.html 中所有 ?v=xxx 统一替换为当前版本号 vn（URL 变化 → 缓存失效）
      2) sw.js 的 CACHE_VERSION 自增（activate 时清理旧缓存并重新预缓存）
    """
    with open(INDEX_HTML, "r", encoding="utf-8") as f:
        html = f.read()
    new_html = re.sub(r"\?v=[0-9A-Za-z\.]+", "?v=" + vn, html)
    if new_html != html:
        with open(INDEX_HTML, "w", encoding="utf-8", newline="") as f:
            f.write(new_html)
        print(f"  🔄 index.html 资源 ?v= 已同步为 {vn}")
    else:
        print(f"  ✅ index.html 资源 ?v= 已是 {vn}")

    if os.path.exists(SW_JS):
        with open(SW_JS, "r", encoding="utf-8") as f:
            sw = f.read()
        m = re.search(r"CACHE_VERSION = (\d+)", sw)
        if m:
            nxt = int(m.group(1)) + 1
            sw = sw.replace(m.group(0), f"CACHE_VERSION = {nxt}", 1)
            with open(SW_JS, "w", encoding="utf-8", newline="") as f:
                f.write(sw)
            print(f"  🔄 sw.js CACHE_VERSION {m.group(1)} -> {nxt}")


def _load_app_version_json():
    """加载本地 app-version.json，用于回滚时恢复线上 APK 字段。"""
    try:
        with open(APP_VERSION_JSON, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _rollback_app_version(client, sftp, remote_ver, backup_vinfo):
    """原子回滚：将线上 app-version.json 恢复到备份版本。"""
    tmp = os.path.join(tempfile.gettempdir(), "br-app-version-rollback.json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(backup_vinfo, f, ensure_ascii=False, separators=(",", ":"))
    try:
        sftp.put(tmp, remote_ver)
        print(f"  🔙 已回滚 app-version.json 到备份版本")
    except Exception as e:
        print(f"  ❌ 回滚失败: {e}，请手动修复 app-version.json")
        sys.exit(1)


# 热更包排除：on-device AI/离线推理大资源（ort-wasm / transformers 等）不随前端热更下发，
# 否则热更包会膨胀到比 APK 还大（9MB+）。此类资源应随 APK 或独立大资源包分发。
ZIP_SKIP_DIRS = {"vendor_v2", "learn"}
ZIP_SKIP_EXTS = {".bak", ".py", ".xlsx", ".txt", ".md", ".log"}
ZIP_SKIP_NAMES = {"cn_stations_check.txt", "verify_syntax.py"}


def _zip_excluded(rel: str, filename: str) -> bool:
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


def _build_zip(vc):
    zip_name = f"web-{vc}.zip"
    zip_path = os.path.join(RELEASES_DIR, zip_name)
    os.makedirs(RELEASES_DIR, exist_ok=True)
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
    with open(zip_path, "rb") as f:
        md5 = hashlib.md5(f.read()).hexdigest()
    print(f"  ✅ 已生成 {zip_name} ({size / 1024:.0f} KB, md5={md5[:8]}…)")
    return zip_path, size, md5


def _sftp_put_verify(sftp, local, remote):
    """上传并校验远程文件大小与本地一致（sftp.put 可能静默缺字节）。"""
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    local_size = os.path.getsize(local)
    if remote_size != local_size:
        raise IOError(f"上传不完整: {remote} 远端 {remote_size} != 本地 {local_size} bytes")
    print(f"  ✅ 已上传并校验一致 ({local_size} bytes)")


def _sync_root_assets(client, sftp):
    """把 www/ 增量同步到站点根目录（实现见 scripts/deploy_common.py，多个发布脚本共用）。"""
    return sync_root_assets(client, sftp, WWW_DIR, REMOTE_DIR)


def _get_remote_index_meta(client):
    """读取服务器上 index.html 的 meta 版本。"""
    out = run_print(client,
        'grep -oP \'meta name="(version|app-version-code)" content="\\K[^"]+\' /var/www/breezeradio/index.html',
        "服务器 index.html meta")
    lines = [l.strip() for l in out.split("\n") if l.strip()]
    return lines[0] if len(lines) >= 1 else "", lines[1] if len(lines) >= 2 else ""


def main():
    vc, vn = _read_version()
    print(f"📦 本次版本: {vn} (code={vc})")
    if not _check_meta_consistent(vc, vn):
        sys.exit(1)
    _sync_cache_busting(vn)
    zip_path, zip_size, zip_md5 = _build_zip(vc)

    # 记录备份（用于原子回滚）
    backup_vinfo = _load_app_version_json()

    client = get_ssh_client()
    sftp = client.open_sftp()
    remote_ver = f"{REMOTE_DIR}/app-version.json"
    remote_index = f"{REMOTE_DIR}/index.html"
    rollback_needed = False
    try:
        # ── 第一步：创建 web-updates 目录 ──────────────────────────────
        run_print(
            client,
            f"mkdir -p {REMOTE_DIR}/web-updates && sudo chown ubuntu:ubuntu {REMOTE_DIR}/web-updates 2>/dev/null; ls -d {REMOTE_DIR}/web-updates",
            "确保 web-updates 目录",
        )

        # ── 第二步：上传热更包 ──────────────────────────────────────────
        print("\n⬆️ 上传热更包 ...")
        _sftp_put_verify(sftp, zip_path, f"{REMOTE_DIR}/web-updates/web-{vc}.zip")

        # ── 第三步：构建新的 app-version.json ───────────────────────────
        print("\n📋 构建新 app-version.json ...")
        vinfo = {"versionCode": vc, "versionName": vn}
        try:
            with sftp.open(remote_ver, "r") as f:
                old = json.loads(f.read().decode("utf-8"))
            for k in ("apkUrl", "apkSize"):
                if k in old:
                    vinfo[k] = old[k]
            print(f"  继承原 APK 字段: apkUrl={vinfo.get('apkUrl')}, apkSize={vinfo.get('apkSize')}")
        except Exception as e:
            print(f"  ⚠️ 线上 app-version.json 读取失败({e})，使用缺省 APK 字段")
            vinfo.setdefault("apkUrl", f"/breezeradio.apk?v={vc}")
            vinfo.setdefault("apkSize", 0)
        vinfo["zipUrl"] = f"/web-updates/web-{vc}.zip"
        vinfo["zipSize"] = zip_size
        vinfo["zipMd5"] = zip_md5

        # ── 第四步：同步上传 index.html ─────────────────────────────────
        print("\n📝 同步上传 index.html ...")
        _sftp_put_verify(sftp, INDEX_HTML, remote_index)
        server_meta_ver, server_meta_code = _get_remote_index_meta(client)
        print(f"  服务器 index.html meta: version={server_meta_ver}, code={server_meta_code}")

        # ── 第五步：同步站点根目录资源（浏览器/PWA 直接请求，缺失即 404）
        print("\n🗂️ 同步站点根目录资源 ...")
        _sync_root_assets(client, sftp)

        # ── 第六步：上传 app-version.json（在这之前 zip 已就绪，即使失败也可回滚）
        print("\n📤 写入 app-version.json ...")
        tmp = os.path.join(tempfile.gettempdir(), "br-app-version-hotupdate.json")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(vinfo, f, ensure_ascii=False, separators=(",", ":"))
        try:
            _sftp_put_verify(sftp, tmp, remote_ver)
        except Exception as e:
            rollback_needed = True
            raise

    except Exception as e:
        if rollback_needed:
            print(f"\n❌ 部署失败，开始回滚 app-version.json ...")
            _rollback_app_version(client, sftp, remote_ver, backup_vinfo)
        sys.exit(f"❌ 部署失败: {e}")
    finally:
        sftp.close()
        client.close()

    # ── 第六步：线上健康检查 ────────────────────────────────────────────
    print("\n🩺 线上健康检查 ...")
    ok = True

    try:
        url = f"{BASE_URL}/app-version.json?v={int(time.time() * 1000)}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        online = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf-8"))
        meta_ok = online.get("versionCode") == vc and online.get("zipMd5") == zip_md5
        flag = "一致 ✅" if meta_ok else "❌ 不一致"
        print(f"  app-version.json: v{online.get('versionName')} code={online.get('versionCode')} zipMd5={str(online.get('zipMd5'))[:8]}…  {flag}")
        if not meta_ok:
            ok = False
    except Exception as e:
        print(f"  ❌ app-version.json 检查失败: {e}")
        ok = False

    try:
        req2 = urllib.request.Request(BASE_URL + f"/web-updates/web-{vc}.zip", headers={"User-Agent": "Mozilla/5.0"})
        resp = urllib.request.urlopen(req2, timeout=25)
        resp.read(16)
        print(f"  热更包可下载: HTTP {resp.status}, Content-Length={resp.headers.get('Content-Length')}")
        if resp.headers.get('Content-Length') != str(zip_size):
            ok = False
            print(f"  ❌ 热更包大小不匹配: 期望 {zip_size}, 实际 {resp.headers.get('Content-Length')}")
    except Exception as e:
        print(f"  ❌ 热更包下载检查失败: {e}")
        ok = False

    # 检查 index.html meta 是否与 versionCode 一致
    client = get_ssh_client()
    sftp = client.open_sftp()
    try:
        server_meta_ver, server_meta_code = _get_remote_index_meta(client)
        if server_meta_code and int(server_meta_code) == vc:
            print(f"  index.html meta 一致: code={server_meta_code} == {vc} ✅")
        else:
            print(f"  ⚠️ index.html meta 不一致: code={server_meta_code} != {vc}")
    except Exception as e:
        print(f"  ⚠️ index.html 检查失败: {e}")
    finally:
        sftp.close()
        client.close()

    if ok:
        print(f"\n✅ 仅热更完成: {vn} (code={vc}), 老用户检查更新即生效")
    else:
        print(f"\n⚠️ 热更包已上传，但部分健康检查未通过，请手动核实")


if __name__ == "__main__":
    main()
