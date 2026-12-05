#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hot_update_only.py - 仅热更部署（不发布 APK、不动服务器代码）：
1. 校验 www/index.html 的 meta 版本号与 android/version.properties 一致
2. 将 www/ 打包为 releases/web-{versionCode}.zip（本地留档）
3. 【写操作之前】读取线上 app-version.json 原文，作为回滚备份
4. 上传到 /var/www/breezeradio/web-updates/ 并校验远程大小
5. 基于线上原文构造新清单，仅更新 versionCode/versionName + zipUrl/zipSize/zipMd5
   （apkUrl/apkSize/apkCode 继承线上原值，避免把未上传的 APK 大小写进清单）
   并写 minApkCode=0 —— 本脚本走纯前端热更，不含原生改动，任何设备都能靠 zip 生效。
   与之对应，publish_apk.py（完整发版，含原生）会写 minApkCode=本次 code 且不发 zip。
6. 同步上传 index.html 到服务器，确保 meta 与 app-version.json 一致
7. 按 MD5 增量同步站点根目录资源（浏览器/PWA 直接请求根目录 js/css，
   缺失会导致线上 404；app-version.json 永不作为源文件回传，防止旧清单覆盖线上）
8. 写入 app-version.json（最后一步）→ 线上健康检查：清单一致性 + zip 可下载 + meta 一致性

回滚：仅当第 8 步写清单失败时触发，用第 3 步读到的线上原文逐字节还原。
      绝不使用本地 www/app-version.json 回滚——该文件是上次发布留下的静态副本，
      常停留在旧版本号，回传会把线上清单写回旧版（scripts/deploy_common.py 的
      NEVER_SYNC 已记录过 748→747 的同类事故）。

用法: python scripts/hot_update_only.py
"""
import argparse
import atexit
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
from scripts.deploy_common import sync_root_assets, copy_www_build_tree
from scripts.minify_www import minify_build_dir
from scripts.ssh_client import get_ssh_client, run_print

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REMOTE_DIR = "/var/www/breezeradio"
WWW_DIR = os.path.join(LOCAL_DIR, "www")
RELEASES_DIR = os.path.join(LOCAL_DIR, "releases")
VER_PROP = os.path.join(LOCAL_DIR, "android", "version.properties")
INDEX_HTML = os.path.join(WWW_DIR, "index.html")
SW_JS = os.path.join(WWW_DIR, "sw.js")
BASE_URL = "https://breezeradio.com.cn"


def _cf_token():
    """CF API token：环境变量 CF_API_TOKEN，或仓库 .env（与 purge_cf_cache.py 同逻辑）。"""
    tok = os.getenv('CF_API_TOKEN', '').strip()
    if not tok and os.path.exists(os.path.join(LOCAL_DIR, '.env')):
        for line in open(os.path.join(LOCAL_DIR, '.env'), encoding='utf-8', errors='replace'):
            if line.strip().startswith('CF_API_TOKEN='):
                tok = line.split('=', 1)[1].strip().strip('"\'')
                break
    return tok


def _verify_and_repair_cf_assets():
    """【2026-11-11 事故防护】热更后回读校验：线上 index.html 引用的每个 ?v= 变体
    （经 CF 边缘）必须与源站 /var/www/breezeradio 上的文件 MD5 一致且非空。
    上传竞态窗口若被 CF 缓存了 0 字节/截断响应（cache-control: public, max-age=86400
    会钉 24h），客户端会静默执行坏文件 → 模块消失（事故现象：极简页打不开）。
    发现中毒 URL → 自动清 CF 边缘并复验（无 CF_API_TOKEN 时只告警，不阻塞部署）。
    注意：不能用「不带 query 的裸 URL」或本地 www/ 文件做基准——裸 URL 有自己的
    边缘缓存代际，www/ 源文件未经 minify，两者都与源站实际内容不同。"""
    import re as _re
    _UA = {'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'}

    def _fetch(url):
        with urllib.request.urlopen(urllib.request.Request(url, headers=_UA), timeout=25) as r:
            return r.read()

    _html = None
    for _attempt in range(3):
        try:
            _html = _fetch(BASE_URL + '/index.html').decode('utf-8', 'replace')
            break
        except Exception as e:
            print(f"  ⚠️ 拉取线上 index.html 失败（第 {_attempt + 1} 次）: {e}")
            time.sleep(3)
    if _html is None:
        print("  ⚠️ CF 变体校验跳过: 拉取线上 index.html 连续失败")
        return
    _urls = sorted(set(_re.findall(r'(?:src|href)="([^"]+\.(?:js|css)\?[^"]*)"', _html)))
    _urls = [u for u in _urls if '://' not in u]  # 只校验本站相对资源
    if not _urls:
        print("  ⚠️ CF 变体校验跳过: index.html 未解析到带 query 的本站资源")
        return

    # 源站真值：一批 md5sum（minify 后上传内容，才是 CF 应当缓存的正文）
    _client = get_ssh_client()
    try:
        _remote_md5 = {}
        _rel_paths = []
        for u in _urls:
            _rp = ('/' + u).split('?')[0]
            _rel_paths.append(_rp.lstrip('/'))
        _arg = " ".join("'" + r.replace("'", "'\\''") + "'" for r in sorted(set(_rel_paths)))
        from scripts.ssh_client import run as _run
        _out, _err = _run(_client, f"cd {REMOTE_DIR} && md5sum {_arg} 2>/dev/null", timeout=90)
        for _line in _out.split("\n"):
            if "  " in _line:
                _h, _p = _line.split("  ", 1)
                _remote_md5[_p.strip().lstrip("*")] = _h.strip().lower()
    finally:
        _client.close()

    bad = []
    fail_cnt = 0
    for u in _urls:
        _rp = ('/' + u).split('?')[0]
        _want = _remote_md5.get(_rp.lstrip('/'))
        full = BASE_URL + ('/' + u if not u.startswith('/') else u)
        try:
            vbody = _fetch(full)
        except Exception as e:
            fail_cnt += 1
            print(f"  ⚠️ 回读失败 {full.split('?')[0]}: {e}")
            continue
        if len(vbody) == 0:
            print(f"  ❌ CF 边缘 0 字节中毒: {full}")
            bad.append(full)
            continue
        if _want:
            if hashlib.md5(vbody).hexdigest() != _want:
                print(f"  ❌ CF 变体与源站不一致 {full.split('?')[0]}（边缘 {len(vbody)}B / 源站 md5={_want[:8]}…）")
                bad.append(full)
        else:
            print(f"  ⚠️ 源站缺 {full.split('?')[0]}（md5sum 未命中），仅按非空计")
    ok_cnt = len(_urls) - len(bad) - fail_cnt
    if not bad:
        if fail_cnt:
            print(f"  ⚠️ CF 变体校验: {ok_cnt} 通过 / {fail_cnt} 回读失败（未能全部核实，请人工复查）")
        else:
            print(f"  ✅ CF 边缘变体校验: {ok_cnt} 个带 query 资源全部非空且与源站 MD5 一致")
        return

    # 自动清除中毒 URL 并复验
    tok = _cf_token()
    if not tok:
        print("  ❌ 需清除 CF 边缘但无 CF_API_TOKEN —— 请手动清上述 URL（CF 控制台 → Caching → Purge）")
        return
    req = urllib.request.Request(
        'https://api.cloudflare.com/client/v4/zones/17db76c0bf3455ad17bf2324c569f7d5/purge_cache',
        method='POST', data=json.dumps({'files': bad}).encode(),
        headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            _ok = bool(json.load(r).get('success'))
    except Exception as e:
        print(f"  ❌ CF 清除请求失败: {e}")
        return
    if not _ok:
        print("  ❌ CF 清除未成功（API 返回 success=false）")
        return
    time.sleep(5)
    _still = []
    for u in bad:
        _want2 = _remote_md5.get(('/' + u).split('?')[0].lstrip('/'))
        _full = BASE_URL + ('/' + u if not u.startswith('/') else u)
        _good = False
        _b2 = b''
        # purge 后 CF 需回源取回，存在传播窗口（数秒~数十秒），404/EOF 属瞬态 → 重试
        for _attempt in range(4):
            try:
                _b2 = _fetch(_full)
                _good = len(_b2) > 0 and (not _want2 or hashlib.md5(_b2).hexdigest() == _want2)
                if _good:
                    break
            except Exception:
                _good = False
            time.sleep(5)
        if _good:
            print(f"  ✅ 已修复 {u.split('?')[0]}: {len(_b2)}B")
        else:
            _still.append(u)
            print(f"  ❌ 仍不一致 {u.split('?')[0]}: {len(_b2)}B")
    if _still:
        print(f"  ❌ 清除后仍有 {len(_still)} 个 URL 未恢复，请手动清除或重发一次热更")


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


def _read_remote_app_version(sftp, remote_ver):
    """读取线上 app-version.json 原文（str），作为回滚的唯一可信备份源。

    为什么不用本地 www/app-version.json：那是上一次发布留下的静态副本，
    常停留在旧版本号；用它回滚会把线上正确清单写回旧版
    （scripts/deploy_common.py 的 NEVER_SYNC 已记录过 748→747 的同类事故）。
    """
    with sftp.open(remote_ver, "rb") as f:
        # 二进制读取：文本模式会做换行翻译，回滚写回的字节可能与原文不一致
        return f.read().decode("utf-8")


def _rollback_app_version(sftp, remote_ver, backup_text):
    """回滚：把线上 app-version.json 逐字节还原为部署前的原文。"""
    tmp = os.path.join(tempfile.gettempdir(), "br-app-version-rollback.json")
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        f.write(backup_text)
    try:
        sftp.put(tmp, remote_ver)
        print(f"  🔙 已用线上原文回滚 app-version.json")
    except Exception as e:
        print(f"  ❌ 回滚失败: {e}，请手动修复 app-version.json")
        sys.exit(1)


# 热更包排除：on-device AI/离线推理大资源（ort-wasm / transformers 等）不随前端热更下发，
# 否则热更包会膨胀到比 APK 还大（9MB+）。此类资源应随 APK 或独立大资源包分发。
ZIP_SKIP_DIRS = {"vendor_v2", "learn"}
ZIP_SKIP_EXTS = {".bak", ".py", ".xlsx", ".txt", ".md", ".log"}
# sandbox-*.js：沙箱专用桥，内部硬编码 dev 域名 + sandbox token。热更包是给生产设备用的，
# 一旦打进去，任何人解开 web-updates/*.zip 即可读出 token（2026-12-06 起排除）。
ZIP_SKIP_NAMES = {"cn_stations_check.txt", "verify_syntax.py",
                  "sandbox-bridge.js", "sandbox-media-fix.js"}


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


def _build_zip(vc, www_dir=WWW_DIR):
    zip_name = f"web-{vc}.zip"
    zip_path = os.path.join(RELEASES_DIR, zip_name)
    os.makedirs(RELEASES_DIR, exist_ok=True)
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


def _sync_root_assets(client, sftp, www_dir=WWW_DIR):
    """把 www/（或 minify 后的构建目录）增量同步到站点根目录。

    实现见 scripts/deploy_common.py，多个发布脚本共用。
    """
    return sync_root_assets(client, sftp, www_dir, REMOTE_DIR)


def _get_remote_index_meta(client):
    """读取服务器上 index.html 的 meta 版本。"""
    out = run_print(client,
        'grep -oP \'meta name="(version|app-version-code)" content="\\K[^"]+\' /var/www/breezeradio/index.html',
        "服务器 index.html meta")
    lines = [l.strip() for l in out.split("\n") if l.strip()]
    return lines[0] if len(lines) >= 1 else "", lines[1] if len(lines) >= 2 else ""


def main(keep_apk_min=False):
    vc, vn = _read_version()
    print(f"📦 本次版本: {vn} (code={vc})")
    if not _check_meta_consistent(vc, vn):
        sys.exit(1)
    _sync_cache_busting(vn)
    # minify：先复制进临时构建目录再压缩，zip 与站点根目录同步都用压缩产物；
    # 仓库 www/ 源文件（唯一真源）保持不动。minify 失败即中止（fail-fast）。
    # atexit 兜底清理：本脚本失败路径多为 sys.exit，显式 finally 需重排大段缩进。
    tmp_root = tempfile.mkdtemp(prefix="br-hotupdate-")
    tmp_www = os.path.join(tmp_root, "www")
    atexit.register(shutil.rmtree, tmp_root, ignore_errors=True)
    copy_www_build_tree(WWW_DIR, tmp_www)
    print("  🔻 minify 构建目录（JS+CSS，esbuild）...")
    minify_build_dir(tmp_www)
    zip_path, zip_size, zip_md5 = _build_zip(vc, www_dir=tmp_www)

    client = get_ssh_client()
    sftp = client.open_sftp()
    remote_ver = f"{REMOTE_DIR}/app-version.json"
    remote_index = f"{REMOTE_DIR}/index.html"

    # ── 第 0 步：写操作之前先读线上原文（回滚备份 + 继承 APK 字段）────────
    print("\n🔎 读取线上 app-version.json（回滚备份）...")
    try:
        backup_text = _read_remote_app_version(sftp, remote_ver)
        backup_vinfo = json.loads(backup_text)
    except Exception as e:
        sftp.close()
        client.close()
        sys.exit(
            f"❌ 无法读取/解析线上 {remote_ver}: {e}\n"
            f"   回滚备份只能取自线上原文；本地 www/app-version.json 版本号不可信，"
            f"不能替代。\n"
            f"   若线上清单已损坏，请先手工修复或走 deploy_all.py，再执行热更。"
        )
    print(
        f"  ✅ 线上原文: v{backup_vinfo.get('versionName')} "
        f"code={backup_vinfo.get('versionCode')}"
    )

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

        # ── 第三步：构建新的 app-version.json（基于第 0 步读到的线上原文）──
        print("\n📋 构建新 app-version.json ...")
        # minApkCode：默认 0（纯 JS 热更，全部设备靠 zip 生效）。
        # 若 --keep-apk-min：保留线上原值（如 890），用于「已发布含原生改动的 APK 后追加纯前端热更」，
        # 避免未装新版 APK（native 低于 minApkCode）的设备被误导只走 zip 而跳过装包（丢失原生修复）。
        _min_val = int(backup_vinfo.get("minApkCode", 0)) if keep_apk_min else 0
        vinfo = {"versionCode": vc, "versionName": vn, "minApkCode": _min_val}
        for k in ("apkUrl", "apkSize"):
            if k in backup_vinfo:
                vinfo[k] = backup_vinfo[k]
        if "apkUrl" not in vinfo:
            print("  ⚠️ 线上清单缺少 apkUrl/apkSize，退回缺省值（请核对线上 APK 版本）")
            vinfo["apkUrl"] = f"/breezeradio.apk?v={vc}"
            vinfo["apkSize"] = 0

        # ===== iOS 商店链接 =====
        # iOS 无法像安卓那样从网站下载 .ipa（Apple 签名机制），只能跳 App Store / TestFlight。
        # 链接来源：本地 .env 的 BR_IOS_STORE_URL 优先，其次继承线上原值。
        # 必须继承 —— 否则每次热更若本地未配置，都会把线上已有的 iosStoreUrl 抹掉，
        # iOS 用户的「在 App Store 打开」入口失效，且只能靠再发一版修复。
        _ios_url = os.getenv("BR_IOS_STORE_URL", "").strip() \
            or str(backup_vinfo.get("iosStoreUrl", "") or "").strip()
        if _ios_url:
            vinfo["iosStoreUrl"] = _ios_url
            print(f"  🍎 iosStoreUrl = {_ios_url}")
        else:
            print("  ⚠️ 未配置 BR_IOS_STORE_URL 且线上无历史值，本次不写入 iosStoreUrl")
        # apkCode 必须与 apkUrl?v= 同源：客户端 getApkCode() 优先读显式字段，
        # 两者不一致会按旧值误判"无需更新 APK"（2026-09-27 清单被旧副本覆盖事故的加固）。
        _am = re.search(r"[?&]v=(\d+)", str(vinfo["apkUrl"]))
        vinfo["apkCode"] = int(_am.group(1)) if _am else vc
        print(f"  继承原 APK 字段: apkUrl={vinfo.get('apkUrl')}, apkSize={vinfo.get('apkSize')}, "
              f"apkCode={vinfo['apkCode']}, minApkCode={_min_val}"
              f"{' (保留线上值)' if keep_apk_min else ''}")
        # zipUrl 带内容指纹：固定 URL 会被 CDN（Cloudflare）缓存，
        # 同一 versionCode 二次发布时 zip 字节已变但 URL 未变 → 线上继续下发旧包。
        vinfo["zipUrl"] = f"/web-updates/web-{vc}.zip?h={zip_md5[:8]}"
        vinfo["zipSize"] = zip_size
        vinfo["zipMd5"] = zip_md5

        # ── 第四步：同步上传 index.html ─────────────────────────────────
        print("\n📝 同步上传 index.html ...")
        _sftp_put_verify(sftp, INDEX_HTML, remote_index)
        server_meta_ver, server_meta_code = _get_remote_index_meta(client)
        print(f"  服务器 index.html meta: version={server_meta_ver}, code={server_meta_code}")

        # ── 第五步：同步站点根目录资源（浏览器/PWA 直接请求，缺失即 404）
        # 用 minify 后的构建目录：zip 与根目录必须同版内容，否则 APK 内/浏览器各加载一份
        print("\n🗂️ 同步站点根目录资源（minify 后）...")
        _sync_root_assets(client, sftp, tmp_www)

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
            _rollback_app_version(sftp, remote_ver, backup_text)
        sys.exit(f"❌ 部署失败: {e}")
    finally:
        sftp.close()
        client.close()

    # ── 第六步：线上健康检查 ────────────────────────────────────────────
    print("\n🩺 线上健康检查 ...")
    ok = True
    online = {}

    try:
        url = f"{BASE_URL}/app-version.json?v={int(time.time() * 1000)}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        online = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf-8"))
        meta_ok = online.get("versionCode") == vc and online.get("zipMd5") == zip_md5
        flag = "一致 ✅" if meta_ok else "❌ 不一致"
        print(f"  app-version.json: v{online.get('versionName')} code={online.get('versionCode')} zipMd5={str(online.get('zipMd5'))[:8]}…  {flag}")
        if not meta_ok:
            ok = False
        # minApkCode 校验：默认期望 0（纯 JS 热更）；--keep-apk-min 时期望等于线上原值。
        _min_expect = int(backup_vinfo.get("minApkCode", 0)) if keep_apk_min else 0
        _min = online.get("minApkCode")
        _min_ok = _min is not None and int(_min) == _min_expect
        _min_note = "✅" if _min_ok else ("❌ 热更会被误判为需装包" if not keep_apk_min else "❌ minApkCode 未保留线上值")
        print(f"  minApkCode={_min} (期望 {_min_expect}) {_min_note}")
        if not _min_ok:
            ok = False
    except Exception as e:
        print(f"  ❌ app-version.json 检查失败: {e}")
        ok = False

    # 逐字节校验 md5（而非仅比 Content-Length）：CDN 缓存的旧包与新包大小可能相近，
    # 只比长度会漏判，曾导致同版本号重发时线上静默下发过期 zip。
    try:
        _zip_url_online = online.get("zipUrl") or f"/web-updates/web-{vc}.zip"
        req2 = urllib.request.Request(BASE_URL + _zip_url_online, headers={"User-Agent": "Mozilla/5.0"})
        resp = urllib.request.urlopen(req2, timeout=60)
        _zdata = resp.read()
        _zonline_md5 = hashlib.md5(_zdata).hexdigest()
        print(f"  热更包可下载: HTTP {resp.status}, size={len(_zdata)}/{zip_size} "
              f"md5={_zonline_md5[:8]}…/{zip_md5[:8]}… "
              f"cf-cache-status={resp.headers.get('cf-cache-status')}")
        if _zonline_md5 != zip_md5 or len(_zdata) != zip_size:
            ok = False
            print(f"  ❌ 热更包内容不匹配（疑似 CDN 缓存旧包）: 期望 md5={zip_md5} size={zip_size}, "
                  f"实际 md5={_zonline_md5} size={len(_zdata)}")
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

    # 清 CF 边缘缓存里的首页 HTML：源站已更新，但 CF 对 `/` 有 4h 缓存规则，
    # 不清就会出现「源站已新版、客户端关于页显示旧版」的假旧版。
    try:
        import subprocess
        _purge = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'purge_cf_cache.py')
        subprocess.run([sys.executable, _purge, '--prod-only'], check=False, timeout=120)
    except Exception as e:
        print(f"  ⚠️ 清 CF 缓存跳过: {e}")

    # 回读校验所有 ?v= 变体（防 CF 缓存 0 字节/竞态中毒，命中即自动清除并复验）
    try:
        _verify_and_repair_cf_assets()
    except Exception as e:
        print(f"  ⚠️ CF 变体校验跳过: {e}")

    if ok:
        print(f"\n✅ 仅热更完成: {vn} (code={vc}), 老用户检查更新即生效")
    else:
        print(f"\n⚠️ 热更包已上传，但部分健康检查未通过，请手动核实")


if __name__ == "__main__":
    _ap = argparse.ArgumentParser(description="仅热更部署（可选保留线上 minApkCode）")
    _ap.add_argument("--keep-apk-min", action="store_true",
                     help="保留线上 minApkCode（不写 0）：用于『已发布含原生改动的 APK 后追加纯前端热更』，"
                          "避免误导未装新版 APK 的设备跳过装包")
    _args = _ap.parse_args()
    main(keep_apk_min=_args.keep_apk_min)
