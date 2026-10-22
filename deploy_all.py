#!/usr/bin/env python3
"""
deploy_all.py - 完整部署：www 前端 + server 后端 + api_server_v2 + scripts + crontab
支持增量部署：只上传有变化的文件（基于 MD5 哈希缓存）
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scripts.ssh_client import get_ssh_client, run_print
from scripts.deploy_common import NEVER_SYNC

LOCAL_DIR = os.path.dirname(os.path.abspath(__file__))
REMOTE_DIR = "/var/www/breezeradio"
HASH_CACHE_FILE = os.path.join(LOCAL_DIR, ".deploy_cache.json")

# 跳过这些后缀/目录，不追踪哈希
SKIP_EXT = {".pyc", ".apk"}
SKIP_DIRS = {"__pycache__"}

# APK 配置
APK_SOURCE_DIR = os.path.join(LOCAL_DIR, "android", "app", "build", "outputs", "apk", "release")
APK_REMOTE_NAME = "breezeradio.apk"
APK_REMOTE_PATH = f"{REMOTE_DIR}/{APK_REMOTE_NAME}"

DEPLOY_ITEMS = {
    "www": {
        "local": "www",
        "remote": f"{REMOTE_DIR}",
        "desc": "🌐 前端 www/",
    },
    "server": {
        "local": "server",
        "remote": f"{REMOTE_DIR}/server",
        "desc": "🔧 后端 server/",
    },
    "scripts": {
        "local": "scripts",
        "remote": f"{REMOTE_DIR}/scripts",
        "desc": "📜 脚本 scripts/",
    },
    "deploy": {
        "local": "deploy",
        "remote": f"{REMOTE_DIR}/deploy",
        "desc": "📋 部署配置 deploy/",
    },
    "api_server_v2": {
        "local": "api_server_v2.py",
        "remote": f"{REMOTE_DIR}/api_server_v2.py",
        "desc": "🚀 API 服务器 api_server_v2.py",
    },
}


def _load_hash_cache():
    """加载本地哈希缓存"""
    if os.path.exists(HASH_CACHE_FILE):
        try:
            with open(HASH_CACHE_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            pass
    return {}


def _save_hash_cache(cache):
    """保存哈希缓存到本地"""
    with open(HASH_CACHE_FILE, "w", encoding="utf-8") as f:
        json.dump(cache, f, indent=2, sort_keys=True)
    print(f"  💾 已更新哈希缓存 ({len(cache)} 个文件)")


def _should_skip(filename, rel_path):
    """判断文件是否应该跳过（既不上传，也不纳入哈希追踪）

    三类必须排除：
    1. SKIP_EXT / SKIP_DIRS：构建中间产物；
    2. 点文件、点目录：www/.Rhistory 这类本地垃圾不该被推到公网站点根目录；
    3. NEVER_SYNC（app-version.json）：www/ 下那份是历史发布留下的静态副本，
       版本号必然滞后。2026-09-27 实测事故——本地静态 784 副本随
       DEPLOY_ITEMS["www"] 整目录上传，覆盖了线上 826 清单，zipUrl 被抹掉，
       热更链直接断裂。线上清单只允许 publish_apk.py / hot_update_only.py 生成。
    """
    ext = os.path.splitext(filename)[1].lower()
    if ext in SKIP_EXT:
        return True
    rel = rel_path.replace("\\", "/")
    parts = rel.split("/")
    if any(part.startswith(".") for part in parts):
        return True
    if rel in NEVER_SYNC or filename in NEVER_SYNC:
        return True
    for part in parts:
        if part in SKIP_DIRS:
            return True
    return False


def _file_md5(local_path):
    """计算本地文件 MD5"""
    h = hashlib.md5()
    with open(local_path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _collect_files(local_dir, remote_dir):
    """递归收集目录中所有文件信息，返回 [(local_path, remote_path, rel_path), ...]"""
    files = []
    for root, dirs, fnames in os.walk(local_dir):
        # 跳过 __pycache__ 与点目录（与 _should_skip 保持一致，避免白走一遍 walk）
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        rel_root = os.path.relpath(root, local_dir)
        for fname in fnames:
            rel_path = os.path.join(rel_root, fname) if rel_root != "." else fname
            if _should_skip(fname, rel_path):
                continue
            local_path = os.path.join(root, fname)
            remote_path = remote_dir + "/" + rel_path.replace("\\", "/")
            files.append((local_path, remote_path, rel_path))
    return files


def upload_file(sftp, local_path, remote_path, rel_path, hash_cache, changed):
    """上传单个文件（检查哈希变化）"""
    file_md5 = _file_md5(local_path)
    cached_md5 = hash_cache.get(remote_path)

    if cached_md5 == file_md5:
        # 无变化，跳过
        return False

    print(f"  ↑ {rel_path}")
    sftp.put(local_path, remote_path)
    hash_cache[remote_path] = file_md5
    changed[0] = True
    return True


def upload_dir(sftp, local_dir, remote_dir, hash_cache, changed):
    """递归上传目录（增量模式）"""
    all_files = _collect_files(local_dir, remote_dir)

    for local_path, remote_path, rel_path in all_files:
        # 确保远程目录存在
        remote_parent = os.path.dirname(remote_path).replace("\\", "/")
        try:
            sftp.stat(remote_parent)
        except FileNotFoundError:
            print(f"  📁 创建目录 {remote_parent}")
            parts = remote_parent.replace(REMOTE_DIR, "").strip("/").split("/")
            cur = REMOTE_DIR
            for part in parts:
                cur += "/" + part
                try:
                    sftp.stat(cur)
                except FileNotFoundError:
                    sftp.mkdir(cur)

        upload_file(sftp, local_path, remote_path, rel_path, hash_cache, changed)


import argparse

def main():
    parser = argparse.ArgumentParser(description="完整部署脚本")
    parser.add_argument("--with-builtin", action="store_true", help="刷新备用电台 static data（默认跳过）")
    args = parser.parse_args()

    # ============ 预部署检查 ============
    print(f"\n{'='*60}")
    print("🔍 预部署检查")
    print(f"{'='*60}")

    # 1. JS 语法检查
    www_js = os.path.join(LOCAL_DIR, "www")
    js_ok = True
    for root, dirs, files in os.walk(www_js):
        for f in files:
            if f.endswith('.js'):
                fp = os.path.join(root, f)
                r = subprocess.run(["node", "--check", fp], capture_output=True, text=True, timeout=30)
                if r.returncode != 0:
                    print(f"  ❌ JS 语法错误: {os.path.relpath(fp, LOCAL_DIR)}")
                    print(f"     {r.stderr.strip()}")
                    js_ok = False
    if js_ok:
        print("  ✅ JS 语法检查通过")

    # 2. 版本号一致性检查
    ver_meta = ""
    ver_props_vn = ""
    index_html_path = os.path.join(www_js, "index.html")
    if os.path.exists(index_html_path):
        with open(index_html_path, "r", encoding="utf-8") as f:
            m = re.search(r'<meta name="version" content="([^"]+)"', f.read())
            if m: ver_meta = m.group(1)
    ver_props_path = os.path.join(LOCAL_DIR, "android", "version.properties")
    if os.path.exists(ver_props_path):
        with open(ver_props_path, "r") as f:
            for line in f:
                if line.startswith("versionName="):
                    ver_props_vn = line.split("=", 1)[1].strip()
    if ver_meta and ver_meta != ver_props_vn:
        print(f"  ⚠️  版本不一致: index.html={ver_meta}, version.properties={ver_props_vn}")
    else:
        print(f"  ✅ 版本号一致: {ver_meta}")

    # 3. 自动更新 Service Worker 版本（sw.js?v=参数）
    if os.path.exists(index_html_path):
        with open(index_html_path, "r", encoding="utf-8") as f:
            html_content = f.read()
        sw_match = re.search(r"sw\.js\?v=([\w.]+)", html_content)
        if sw_match:
            import datetime
            old_sw = sw_match.group(1)
            new_sw = datetime.datetime.now().strftime("%Y%m%d") + chr(97 + (int(datetime.datetime.now().timestamp()) % 26))
            html_content = html_content.replace(f'sw.js?v={old_sw}', f'sw.js?v={new_sw}')
            with open(index_html_path, "w", encoding="utf-8") as f:
                f.write(html_content)
            print(f"  ✅ Service Worker 版本: {old_sw} → {new_sw}")
        else:
            print("  ⚠️  未找到 sw.js?v= 参数，跳过")

    client = get_ssh_client()
    sftp = client.open_sftp()

    # 加载哈希缓存
    hash_cache = _load_hash_cache()
    changed = [False]  # 用列表包装以便在闭包中修改

    try:
        # 确保远程目录存在
        run_print(client, f"sudo mkdir -p {REMOTE_DIR} && sudo chown -R ubuntu:ubuntu {REMOTE_DIR}", "确保远程目录存在")
        run_print(client, f"sudo mkdir -p {REMOTE_DIR}/server {REMOTE_DIR}/scripts {REMOTE_DIR}/deploy {REMOTE_DIR}/web-updates && sudo chown -R ubuntu:ubuntu {REMOTE_DIR}/server {REMOTE_DIR}/scripts {REMOTE_DIR}/deploy {REMOTE_DIR}/web-updates", "创建子目录")

        # 部署前刷新备用电台静态数据（从生产服务器拉取最新 200 个备用电台）
        if args.with_builtin:
            print(f"\n{'='*60}")
            print("🔄 刷新备用电台 static data (fetch-builtin.py)")
            print(f"{'='*60}")
            _fetch_builtin_cmd = [
                sys.executable, "-c",
                "import urllib.request,ssl,json; "
                "ctx=ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE; "
                "req=urllib.request.Request('https://globalbreezeradio.com/api/v1/stations/builtin',"
                "headers={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36','Accept':'application/json'}); "
                "d=json.loads(urllib.request.urlopen(req,context=ctx,timeout=15).read()); "
                "print(json.dumps({'count':len(d.get('data',d) if isinstance(d,dict) and 'data' in d else d)}))"
            ]
            _r = subprocess.run(_fetch_builtin_cmd, capture_output=True, text=True, timeout=30)
            if _r.returncode == 0:
                try:
                    _info = json.loads(_r.stdout.strip())
                    print(f"  ✅ 生产服务器备用电台: {_info.get('count', '?')} 个")
                    # 执行 fetch-builtin.py 生成 stations_data.js
                    _gen_cmd = [sys.executable, os.path.join(LOCAL_DIR, "scripts", "fetch-builtin.py")]
                    _r2 = subprocess.run(_gen_cmd, capture_output=True, text=True, timeout=60)
                    if _r2.returncode == 0:
                        for line in _r2.stdout.strip().split('\n'):
                            print(f"     {line}")
                    else:
                        print(f"  ⚠️  stations_data.js 生成失败: {_r2.stderr.strip()}")
                except Exception as _e:
                    print(f"  ⚠️  解析备用电台信息失败: {_e}")
            else:
                print(f"  ⚠️  无法连接生产服务器获取备用电台: {_r.stderr.strip()}")
                print("  ℹ️  跳过 stations_data.js 更新，使用现有文件")
        else:
            print("  ⏭️  跳过刷新备用电台 (使用 --with-builtin 启用)")

        # 自动升级版本号（patch 升级，versionCode +1）
        # 注意：只有正式发布新版本时才应该升级版本号
        # 日常部署（如 bug fix、功能更新）不应自动升级版本号
        # 如需升级版本号，请手动运行: python scripts/bump_version.py [--minor]
        # print(f"\n{'='*60}")
        # print("🏷️  自动升级版本号")
        # print(f"{'='*60}")
        # _bump = subprocess.run(
        #     [sys.executable, os.path.join(LOCAL_DIR, "scripts", "bump_version.py"), "--deploy"],
        #     capture_output=True, text=True, timeout=15
        # )
        # for line in (_bump.stdout or '').strip().split('\n'):
        #     if line.strip():
        #         print(f"  {line.strip()}")
        # if _bump.returncode != 0:
        #     print(f"  ⚠️  版本升级失败: {(_bump.stderr or '').strip()}")

        # 上传各个模块
        for key, item in DEPLOY_ITEMS.items():
            print(f"\n{'='*60}")
            print(f"{item['desc']}")
            print(f"{'='*60}")

            local_path = os.path.join(LOCAL_DIR, item["local"])
            remote_path = item["remote"]

            if os.path.isfile(local_path):
                # 单文件
                rel = os.path.basename(local_path)
                upload_file(sftp, local_path, remote_path, rel, hash_cache, changed)
            elif os.path.isdir(local_path):
                # 目录（增量模式）
                upload_dir(sftp, local_path, remote_path, hash_cache, changed)

        # 安装 crontab
        print(f"\n{'='*60}")
        print("📋 安装 crontab")
        print(f"{'='*60}")
        crontab_file = os.path.join(LOCAL_DIR, "deploy", "crontab.txt")
        if os.path.exists(crontab_file):
            with open(crontab_file, "r", encoding="utf-8") as f:
                content = f.read()
            content = content.replace("\r\n", "\n").replace("\r", "\n")

            tmp_path = "/tmp/br-crontab.txt"
            escaped = content.replace("'", "'\\''")
            stdin, stdout, stderr = client.exec_command(
                f"cat > {tmp_path} << 'CRONEOF'\n{content}\nCRONEOF"
            )
            (stdout.read() + stderr.read()).decode()

            stdin, stdout, stderr = client.exec_command(f"crontab {tmp_path} 2>&1")
            result = (stdout.read() + stderr.read()).decode()
            if result.strip():
                print(f"  ⚠️  {result.strip()}")
            else:
                print("  ✅ Crontab 安装成功")

            run_print(client, "crontab -l", "当前 crontab 列表")

        # 复制 api_server_v2.py 到备份目录（不再覆盖 /home/ubuntu/api_server.py，
        # 因为远程文件已包含 schedule/description 等新端点，本地版本较旧）
        print(f"\n{'='*60}")
        print("📤 同步 api_server_v2.py → /home/ubuntu/api_server_v2_backup.py")
        print(f"{'='*60}")
        local_api = os.path.join(LOCAL_DIR, "api_server_v2.py")
        if os.path.exists(local_api):
            upload_file(sftp, local_api, "/home/ubuntu/api_server_v2_backup.py", "api_server_v2.py", hash_cache, changed)
            print("  ✅ 已备份 /home/ubuntu/api_server_v2_backup.py")
        else:
            print("  ⚠️  找不到 api_server_v2.py，跳过")

        # 复制 server/auth_api.py 到 br-auth 运行目录（WorkingDirectory=/home/ubuntu）
        print(f"\n{'='*60}")
        print("📤 同步 server/auth_api.py → /home/ubuntu/auth_api.py")
        print(f"{'='*60}")
        local_auth = os.path.join(LOCAL_DIR, "server", "auth_api.py")
        if os.path.exists(local_auth):
            upload_file(sftp, local_auth, "/home/ubuntu/auth_api.py", "server/auth_api.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/auth_api.py")
        else:
            print("  ⚠️  找不到 server/auth_api.py，跳过")

        # 复制 server/api_server.py 到 br-api 运行目录（WorkingDirectory=/home/ubuntu）
        print(f"\n{'='*60}")
        print("📤 同步 server/api_server.py → /home/ubuntu/api_server.py")
        print(f"{'='*60}")
        local_api_srv = os.path.join(LOCAL_DIR, "server", "api_server.py")
        if os.path.exists(local_api_srv):
            upload_file(sftp, local_api_srv, "/home/ubuntu/api_server.py", "server/api_server.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/api_server.py")
        else:
            print("  ⚠️  找不到 server/api_server.py，跳过")

        # 复制 server/ai_service.py 到 br-api 运行目录（WorkingDirectory=/home/ubuntu）
        print(f"\n{'='*60}")
        print("📤 同步 server/ai_service.py → /home/ubuntu/ai_service.py")
        print(f"{'='*60}")
        local_ai = os.path.join(LOCAL_DIR, "server", "ai_service.py")
        if os.path.exists(local_ai):
            upload_file(sftp, local_ai, "/home/ubuntu/ai_service.py", "server/ai_service.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/ai_service.py")
        else:
            print("  ⚠️  找不到 server/ai_service.py，跳过")

        # 批量同步 br-api / br-auth 的运行时依赖（本地 server/ → /home/ubuntu/）
        # ⚠️ 关键：入口文件（api_server.py / auth_api.py）会 import 这些模块。
        #    过去只同步入口、漏掉依赖，曾发生「新版 api_server.py 调用了旧版
        #    entitlement.py 里不存在的函数 → 500」的事故，且客户端表现为误导性的
        #    「网络错误，请稍后重试」（Starlette 未捕获异常返回 text/plain，
        #    前端 r.json() 解析失败后落进 catch）。
        #    今后修改这些模块务必用本脚本部署，避免入口与依赖版本错配。
        #    icon_fetcher.py 同样被 /proxy/icon 延迟 import（改完需重启 br-api 才生效）；
        #    fetch_station_icons.py 是图标预取工具，也从 /home/ubuntu/ 运行。
        print(f"\n{'='*60}")
        print("📤 批量同步 server/ 运行时依赖 → /home/ubuntu/")
        print(f"{'='*60}")
        runtime_deps = [
            "server/entitlement.py",
            "server/country_lang_map.py",
            "server/geo_regions.py",
            "server/recommendation.py",
            "server/db_config.py",
            "server/icon_fetcher.py",
            "server/fetch_station_icons.py",
            # 语义搜索（/api/v1/ai/semantic-search）：入口 import 这两个模块，
            # 漏同步会直接 500，必须跟 api_server.py 一起发
            "server/semantic_search.py",
            "server/embedding_service.py",
            # 向量库建库/增量。embed_incremental.py 由 crontab 调用
            # （30 1,9,17 * * *），漏同步会让 cron 一直跑旧版本
            "server/build_full.py",
            "server/embed_incremental.py",
        ]
        for rel in runtime_deps:
            local_p = os.path.join(LOCAL_DIR, rel)
            remote_p = "/home/ubuntu/" + os.path.basename(rel)
            if os.path.exists(local_p):
                upload_file(sftp, local_p, remote_p, rel, hash_cache, changed)
                print(f"  ✅ 已上传 {remote_p}")
            else:
                print(f"  ⚠️  找不到 {rel}，跳过")

        # 复制 server/hourly_health.py 到 crontab 运行目录（每小时健康检测）
        print(f"\n{'='*60}")
        print("📤 同步 server/hourly_health.py → /home/ubuntu/hourly_health.py")
        print(f"{'='*60}")
        local_health = os.path.join(LOCAL_DIR, "server", "hourly_health.py")
        if os.path.exists(local_health):
            upload_file(sftp, local_health, "/home/ubuntu/hourly_health.py", "server/hourly_health.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/hourly_health.py")
        else:
            print("  ⚠️  找不到 server/hourly_health.py，跳过")

        # 复制 server/disk_cleanup.py 到 crontab 运行目录（每日磁盘清理）
        print(f"\n{'='*60}")
        print("📤 同步 server/disk_cleanup.py → /home/ubuntu/disk_cleanup.py")
        print(f"{'='*60}")
        local_disk = os.path.join(LOCAL_DIR, "server", "disk_cleanup.py")
        if os.path.exists(local_disk):
            upload_file(sftp, local_disk, "/home/ubuntu/disk_cleanup.py", "server/disk_cleanup.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/disk_cleanup.py")
        else:
            print("  ⚠️  找不到 server/disk_cleanup.py，跳过")

        # 复制 server/fetch_stations.py 到 crontab 运行目录
        print(f"\n{'='*60}")
        print("📤 同步 server/fetch_stations.py → /home/ubuntu/radio/backend/fetch_stations.py")
        print(f"{'='*60}")
        local_fetch = os.path.join(LOCAL_DIR, "server", "fetch_stations.py")
        if os.path.exists(local_fetch):
            upload_file(sftp, local_fetch, "/home/ubuntu/radio/backend/fetch_stations.py", "server/fetch_stations.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/radio/backend/fetch_stations.py")
        else:
            print("  ⚠️  找不到 server/fetch_stations.py，跳过")

        # 复制 scripts/run_dedup_report.py 到 crontab 运行目录
        print(f"\n{'='*60}")
        print("📤 同步 scripts/run_dedup_report.py → /home/ubuntu/radio/backend/run_dedup_report.py")
        print(f"{'='*60}")
        local_dedup_report = os.path.join(LOCAL_DIR, "scripts", "run_dedup_report.py")
        if os.path.exists(local_dedup_report):
            upload_file(sftp, local_dedup_report, "/home/ubuntu/radio/backend/run_dedup_report.py", "scripts/run_dedup_report.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/radio/backend/run_dedup_report.py")
        else:
            print("  ⚠️  找不到 scripts/run_dedup_report.py，跳过")

        # 复制 server/generate_builtin_stations.py 到 crontab 运行目录
        print(f"\n{'='*60}")
        print("📤 同步 server/generate_builtin_stations.py → /home/ubuntu/radio/backend/generate_builtin_stations.py")
        print(f"{'='*60}")
        local_builtin = os.path.join(LOCAL_DIR, "server", "generate_builtin_stations.py")
        if os.path.exists(local_builtin):
            upload_file(sftp, local_builtin, "/home/ubuntu/radio/backend/generate_builtin_stations.py", "server/generate_builtin_stations.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/radio/backend/generate_builtin_stations.py")
        else:
            print("  ⚠️  找不到 server/generate_builtin_stations.py，跳过")

        # 批量同步 cron backend 目录脚本（本地 server/ 与 scripts/ → /home/ubuntu/radio/backend/）
        print(f"\n{'='*60}")
        print("📤 批量同步 cron backend 脚本 → /home/ubuntu/radio/backend/")
        print(f"{'='*60}")
        backend_files = [
            ("server/check_connectivity.py", "check_connectivity.py"),
            ("server/measure_loudness.py", "measure_loudness.py"),
            ("server/analyze_audio_content.py", "analyze_audio_content.py"),
            ("server/audio_probe.py", "audio_probe.py"),
            ("server/verify_audio.py", "verify_audio.py"),
            ("server/enrich_tags.py", "enrich_tags.py"),
            ("server/add_fts_index.py", "add_fts_index.py"),
            ("server/db_config.py", "db_config.py"),
            ("server/ai_service.py", "ai_service.py"),
            ("server/warmup_station_descriptions.py", "warmup_station_descriptions.py"),
            ("server/compute_user_preferences.py", "compute_user_preferences.py"),
            ("scripts/dedup_stations.py", "dedup_stations.py"),
            ("scripts/dedup_by_url.py", "dedup_by_url.py"),
        ]
        for local_rel, remote_name in backend_files:
            local_p = os.path.join(LOCAL_DIR, local_rel)
            if os.path.exists(local_p):
                upload_file(sftp, local_p, f"/home/ubuntu/radio/backend/{remote_name}", local_rel, hash_cache, changed)
                print(f"  ✅ 已上传 /home/ubuntu/radio/backend/{remote_name}")
            else:
                print(f"  ⚠️  找不到 {local_rel}，跳过")

        # 复制 scripts/daily_report.py 到 crontab 运行目录（每日报告核心分析脚本）
        print(f"\n{'='*60}")
        print("📤 同步 scripts/daily_report.py → /home/ubuntu/daily_report.py")
        print(f"{'='*60}")
        local_report = os.path.join(LOCAL_DIR, "scripts", "daily_report.py")
        if os.path.exists(local_report):
            upload_file(sftp, local_report, "/home/ubuntu/daily_report.py", "scripts/daily_report.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/daily_report.py")
        else:
            print("  ⚠️  找不到 scripts/daily_report.py，跳过")

        # 复制 scripts/run_daily_report_server.py 到 crontab 运行目录
        print(f"\n{'='*60}")
        print("📤 同步 scripts/run_daily_report_server.py → /home/ubuntu/run_daily_report_server.py")
        print(f"{'='*60}")
        local_runner = os.path.join(LOCAL_DIR, "scripts", "run_daily_report_server.py")
        if os.path.exists(local_runner):
            upload_file(sftp, local_runner, "/home/ubuntu/run_daily_report_server.py", "scripts/run_daily_report_server.py", hash_cache, changed)
            print("  ✅ 已上传 /home/ubuntu/run_daily_report_server.py")
        else:
            print("  ⚠️  找不到 scripts/run_daily_report_server.py，跳过")

        # 同步管理后台 br-admin：admin_server.py + admin_templates/*.html
        # ⚠️ br-admin 真实运行目录是 /opt/br-admin/（uvicorn 从这里起 :8300，
        #    proc.mainPID 的 cwd 指向 /opt/br-admin），/var/www/breezeradio/server/
        #    只是一份没有服务引用的拷贝 —— 此前只推后者导致后台长期停在旧版本。
        print(f"\n{'='*60}")
        print("📤 同步管理后台 → /opt/br-admin/（真实运行目录）")
        print(f"{'='*60}")
        admin_local = os.path.join(LOCAL_DIR, "server", "admin_server.py")
        if os.path.exists(admin_local):
            upload_file(sftp, admin_local, "/opt/br-admin/admin_server.py",
                        "server/admin_server.py", hash_cache, changed)
            print("  ✅ 已上传 /opt/br-admin/admin_server.py")
            # /var/www/breezeradio/server/ 是 br-api/br-auth 的部署落点，
            # 这份 admin_server.py 拷贝仅作人工查阅的参考，直接覆盖不进哈希缓存
            # （不能复用同一 rel_path 的缓存 key，否则会被「无变化」误跳过）
            try:
                sftp.put(admin_local, "/var/www/breezeradio/server/admin_server.py")
                print("  ✅ 已同步参考副本 /var/www/breezeradio/server/admin_server.py")
            except Exception as _e:
                print(f"  ⚠️ 参考副本同步失败（不影响运行目录）: {_e}")
        else:
            print("  ⚠️  找不到 server/admin_server.py，跳过")

        tpl_dir = os.path.join(LOCAL_DIR, "server", "admin_templates")
        if os.path.isdir(tpl_dir):
            for name in sorted(os.listdir(tpl_dir)):
                if not name.endswith(".html"):
                    continue
                tpl_path = os.path.join(tpl_dir, name)
                tpl_rel = os.path.relpath(tpl_path, LOCAL_DIR)
                upload_file(sftp, tpl_path,
                            f"/opt/br-admin/admin_templates/{name}",
                            tpl_rel, hash_cache, changed)
                print(f"  ✅ 已上传 /opt/br-admin/admin_templates/{name}")
        else:
            print("  ⚠️  找不到 server/admin_templates/，跳过")

        # admin_static：服务端从自身目录读取的静态资产（echarts.min.js 等），
        # br-admin 同样从 /opt/br-admin/admin_static/ 加载，随 templates 一起同步
        static_dir = os.path.join(LOCAL_DIR, "server", "admin_static")
        if os.path.isdir(static_dir):
            for root, _dirs, files in os.walk(static_dir):
                for name in sorted(files):
                    if name.endswith(".pyc"):
                        continue
                    st_path = os.path.join(root, name)
                    st_rel = os.path.relpath(st_path, LOCAL_DIR)
                    remote_rel = os.path.relpath(st_path, static_dir)
                    upload_file(sftp, st_path,
                                f"/opt/br-admin/admin_static/{remote_rel}",
                                st_rel, hash_cache, changed)
                    print(f"  ✅ 已上传 /opt/br-admin/admin_static/{remote_rel}")
        else:
            print("  ⚠️  找不到 server/admin_static/，跳过")

        # 重启 API 服务
        print(f"\n{'='*60}")
        print("♻️  重启后端服务")
        print(f"{'='*60}")
        run_print(client, "sudo systemctl restart br-api 2>&1 || echo 'br-api 服务未找到'", "重启 br-api")
        run_print(client, "sudo systemctl restart br-auth 2>&1 || echo 'br-auth 服务未找到'", "重启 br-auth")
        run_print(client, "sudo systemctl restart br-admin 2>&1 || echo 'br-admin 服务未找到'", "重启 br-admin")

        # 上传最新 APK
        print(f"\n{'='*60}")
        print("📱 上传最新 APK")
        print(f"{'='*60}")
        _apk_uploaded = False
        # 读取当前期望版本（version.properties），用于 APK 版本匹配校验
        _expect_vn = ""
        _vp = os.path.join(LOCAL_DIR, "android", "version.properties")
        if os.path.exists(_vp):
            with open(_vp, "r") as _f:
                for _line in _f:
                    if _line.startswith("versionName="):
                        _expect_vn = _line.split("=", 1)[1].strip()
                        break
        apk_files = [f for f in os.listdir(APK_SOURCE_DIR) if f.endswith('.apk')] if os.path.isdir(APK_SOURCE_DIR) else []
        latest_apk = None
        if apk_files:
            # 按修改时间排序，取最新的
            apk_files.sort(key=lambda f: os.path.getmtime(os.path.join(APK_SOURCE_DIR, f)), reverse=True)
            latest_apk = os.path.join(APK_SOURCE_DIR, apk_files[0])
            # 防残留旧 APK 误发布：文件名版本与当前 versionName 不匹配则跳过上传
            _m_name = re.search(r"(\d+\.\d+\.\d+)", apk_files[0])
            if _m_name and _expect_vn and _m_name.group(1) != _expect_vn:
                print(f"  ⚠️  APK 版本 {_m_name.group(1)} ≠ 当前版本 {_expect_vn}，判定为残留旧包，跳过上传")
                latest_apk = None
            else:
                apk_md5 = _file_md5(latest_apk)
                cached_md5 = hash_cache.get(APK_REMOTE_PATH)
                if cached_md5 == apk_md5:
                    print(f"  📭 APK 无变化，跳过")
                else:
                    print(f"  ↑ {apk_files[0]} → {APK_REMOTE_NAME}")
                    sftp.put(latest_apk, APK_REMOTE_PATH)
                    hash_cache[APK_REMOTE_PATH] = apk_md5
                    changed[0] = True
                    _apk_uploaded = True
                    size_mb = os.path.getsize(latest_apk) / 1024 / 1024
                    print(f"  ✅ APK 已更新 ({size_mb:.2f} MB)")
        else:
            print("  ⚠️  未找到 APK 文件，跳过")

        # 写入 app-version.json（自动更新检测用）
        print(f"\n{'='*60}")
        print("🏷️  写入 app-version.json（自动更新检测）")
        print(f"{'='*60}")

        # 从 version.properties 读取版本号（源数据），不从 APK 文件名
        _vc, _vn = 0, "0.0.0"
        _ver_props = os.path.join(LOCAL_DIR, "android", "version.properties")
        if os.path.exists(_ver_props):
            with open(_ver_props, "r") as _f:
                for _line in _f:
                    if _line.startswith("versionCode="):
                        _vc = int(_line.split("=", 1)[1].strip())
                    elif _line.startswith("versionName="):
                        _vn = _line.split("=", 1)[1].strip()
            if _vc and _vn:
                # 也尝试从 index.html 的 version meta 同步
                _idx = os.path.join(www_js, "index.html")
                if os.path.exists(_idx):
                    with open(_idx, "r", encoding="utf-8") as _f:
                        _m = re.search(r'<meta name="version" content="([^"]+)"', _f.read())
                        if _m and _m.group(1) != _vn:
                            print(f"  ⚠️  version.properties 与 index.html 版本不一致: {_vn} vs {_m.group(1)}")
                print(f"  📦 当前版本: {_vn} (code={_vc})")
            else:
                # 降级：从 APK 文件名提取
                _apk_name = os.path.basename(latest_apk).replace('.apk', '') if latest_apk and os.path.exists(latest_apk) else ""
                _match = re.search(r'(\d+\.\d+\.\d+)', _apk_name) if _apk_name else None
                if _match:
                    _vn = _match.group(1)
                    _parts = _vn.split('.')
                    _vc = int(_parts[0]) * 100 + int(_parts[1]) * 10 + int(_parts[2])
                    print(f"  📦 APK 版本: {_vn} (code={_vc})")
        
        # 先读一次线上清单：本次未上传新 APK、热更包生成失败时都要靠它继承字段
        _cur_vinfo = {}
        try:
            _stdin, _stdout, _stderr = client.exec_command(f"cat {REMOTE_DIR}/app-version.json")
            _cur_vinfo = json.loads((_stdout.read() or b"").decode("utf-8", errors="replace"))
        except Exception as _e:
            print(f"  ⚠️  读取线上 app-version.json 失败: {_e}")

        # 本次未上传新 APK 时，继承远程 app-version.json 的 APK 字段，
        # 避免 apkUrl 的 v 参数虚增（文件仍为旧 APK）导致客户端误判、下载后版本倒退
        _apk_sz = os.path.getsize(latest_apk) if latest_apk and os.path.exists(latest_apk) else 0
        _apk_url = "/" + APK_REMOTE_NAME + "?v=" + str(_vc)
        if not _apk_uploaded:
            if _cur_vinfo.get("apkUrl"):
                _apk_url = _cur_vinfo["apkUrl"]
                _apk_sz = _cur_vinfo.get("apkSize", _apk_sz)
                print(f"  ℹ️  本次未上传新 APK，继承线上 APK 字段: {_apk_url} ({_apk_sz} bytes)")
            else:
                print(f"  ⚠️  线上清单缺少 apkUrl，使用默认 APK 字段: {_apk_url}")
        # 是否"本次含原生改动"：以是否真的上传了新 APK 为准（文件名版本已在上方校验，
        # 残留旧包不会置位 _apk_uploaded）。含原生时必须让客户端装 APK —— 热更只覆盖
        # www，原生 Java 改动不生效，下发 zip 只会多出一个走不通的"热更"选项，用户
        # 选了之后仍提示有更新（半残态）。
        _has_native = bool(_apk_uploaded)
        # apkCode 与 apkUrl?v= 同源：客户端 getApkCode() 优先读显式字段，两者不一致
        # 会按旧值误判"无需更新 APK"（2026-09-27 清单被旧副本覆盖事故的加固）。
        _am = re.search(r"[?&]v=(\d+)", str(_apk_url))
        _apk_code = int(_am.group(1)) if _am else _vc
        # minApkCode 继承：本次未上传新 APK（纯前端/后端部署）时沿用线上值。
        # 否则一次纯前端部署会把上一版"必须装 APK"的门槛降回 0 —— 手里仍是旧 APK 的设备
        # 会被误导只走热更，原生修复全部丢失（半残态）。含原生时写本次 code（强制装包）。
        _min_apk = _vc if _has_native else int(_cur_vinfo.get("minApkCode") or 0)
        _vinfo = {"versionCode": _vc, "versionName": _vn,
                  "minApkCode": _min_apk,
                  "apkUrl": _apk_url, "apkSize": _apk_sz, "apkCode": _apk_code}

        # ===== 热更新 Web 包：把 www/ 打成 zip 上传，app-version.json 附带 zipUrl =====
        # 本次含原生改动（已上传新 APK）时不打 zip：见 _has_native 说明。
        _zip_url = None
        if _has_native:
            print(f"  📭 本次含原生改动（已上传新 APK），不生成热更包，minApkCode={_vc}")
        else:
            try:
                _zip_name = f"web-{_vc}.zip"
                _zip_path = os.path.join(LOCAL_DIR, "releases", _zip_name)
                os.makedirs(os.path.dirname(_zip_path), exist_ok=True)
                with zipfile.ZipFile(_zip_path, "w", zipfile.ZIP_DEFLATED) as _zf:
                    for _root, _dirs, _files in os.walk(www_js):
                        # 跳过隐藏文件/目录（如 .Rhistory、.gitkeep）
                        _dirs[:] = [d for d in _dirs if not d.startswith(".") and d not in ("vendor_v2", "learn")]
                        for _f in _files:
                            if _f.startswith("."):
                                continue
                            # 根目录的 app-version.json 不进热更包：它由部署流程生成（含 zipUrl），
                            # 本地文件往往是旧版本号，打进包内会误导客户端版本判断。
                            if _root == www_js and _f == "app-version.json":
                                continue
                            _full = os.path.join(_root, _f)
                            _rel = os.path.relpath(_full, www_js)
                            # 排除 on-device AI 大资源（ort-wasm/transformers 等），避免热更包超过 APK 体积
                            if _rel.replace("\\", "/").endswith(".wasm"):
                                continue
                            _zf.write(_full, _rel)
                _zip_sz = os.path.getsize(_zip_path)
                with open(_zip_path, "rb") as _f:
                    _zip_md5 = hashlib.md5(_f.read()).hexdigest()
                sftp.put(_zip_path, f"{REMOTE_DIR}/web-updates/{_zip_name}")
                # 带内容指纹：固定 URL 会被 CDN（Cloudflare）缓存，同一 versionCode
                # 二次发布时 zip 已变而 URL 未变 → 线上继续下发过期热更包。
                _zip_url = f"/web-updates/{_zip_name}?h={_zip_md5[:8]}"
                _vinfo["zipUrl"] = _zip_url
                _vinfo["zipSize"] = _zip_sz
                _vinfo["zipMd5"] = _zip_md5
                print(f"  ✅ 热更新包: {_zip_name} ({_zip_sz / 1024:.0f} KB, md5={_zip_md5[:8]}…)")
            except Exception as _e:
                _zip_url = None
                print(f"  ⚠️  热更新包生成失败: {_e}")
        # 热更包没打成功时必须沿用线上 zip 字段：直接写一份缺 zipUrl 的清单，
        # 会让所有客户端 needHot 判为 false，热更通道静默下线（直到下次成功部署）。
        # 例外：本版含原生改动（minApkCode=本次 code）时**不得**继承旧 zipUrl，
        # 否则清单同时表达"必须装 APK"和"可以热更"，客户端会给出误导性选项。
        if not _zip_url and _has_native:
            _vinfo["zipUrl"] = None
            print(f"  📭 本版含原生改动，显式写 zipUrl=null，不沿用线上热更包字段")
        elif not _zip_url and _cur_vinfo.get("zipUrl"):
            for _k in ("zipUrl", "zipSize", "zipMd5"):
                if _cur_vinfo.get(_k) is not None:
                    _vinfo[_k] = _cur_vinfo[_k]
            print(f"  ℹ️  沿用线上热更包字段: {_vinfo['zipUrl']}")

        import tempfile
        _tmp_ver = os.path.join(tempfile.gettempdir(), "br-app-version.json")
        with open(_tmp_ver, "w", encoding="utf-8") as _f:
            json.dump(_vinfo, _f, ensure_ascii=False, separators=(",", ":"))
        sftp.put(_tmp_ver, REMOTE_DIR + "/app-version.json")
        print(f"  ✅ v{_vn} (code={_vc})")

        # ============ 部署后健康检查 ============
        print(f"\n{'='*60}")
        print("🩺 部署后健康检查")
        print(f"{'='*60}")
        health_ok = True
        # 1. 前端首页检查
        try:
            import urllib.request
            req = urllib.request.Request("https://breezeradio.com.cn", headers={"User-Agent": "Mozilla/5.0"})
            resp = urllib.request.urlopen(req, timeout=15)
            body = resp.read().decode("utf-8", errors="ignore")
            if resp.status == 200 and "寰宇听风" in body:
                print(f"  ✅ 前端首页: {resp.status} OK")
            else:
                print(f"  ⚠️  前端首页状态码={resp.status}，内容可能异常")
                health_ok = False
        except Exception as e:
            print(f"  ❌ 前端首页无法访问: {e}")
            health_ok = False
        # 2. API 检查
        try:
            # 必须带浏览器 UA：Cloudflare 的 WAF 对 Python-urllib 直接回 403，
            # 不带 UA 的健康检查会把「API 正常」误报成「API 不可用」。
            _api_req = urllib.request.Request(
                "https://breezeradio.com.cn/api/v1/stations?limit=1",
                headers={"User-Agent": "Mozilla/5.0"},
            )
            resp2 = urllib.request.urlopen(_api_req, timeout=15)
            data2 = json.loads(resp2.read().decode("utf-8"))
            count = len(data2.get("data", data2 if isinstance(data2, list) else []))
            if count > 0:
                print(f"  ✅ API 可用: 返回 {count} 个电台")
            else:
                print(f"  ⚠️  API 返回空数据")
                health_ok = False
        except Exception as e:
            print(f"  ❌ API 不可用: {e}")
            health_ok = False
        # 3. APK 文件大小检查
        if latest_apk and os.path.exists(latest_apk):
            apk_mb = os.path.getsize(latest_apk) / 1024 / 1024
            if apk_mb >= 3:
                print(f"  ✅ APK 文件大小: {apk_mb:.2f} MB ✓")
            else:
                print(f"  ⚠️  APK 文件偏小: {apk_mb:.2f} MB (预期 ≥3MB)")
                health_ok = False
        # 4. 服务状态检查
        for svc in ["br-api", "br-auth"]:
            try:
                stdin, stdout, stderr = client.exec_command(f"sudo systemctl is-active {svc} 2>&1")
                status = (stdout.read() + stderr.read()).decode().strip()
                if status == "active":
                    print(f"  ✅ {svc}: active")
                else:
                    print(f"  ⚠️  {svc}: {status}")
                    health_ok = False
            except Exception as e:
                print(f"  ⚠️  无法检查 {svc}: {e}")

        if health_ok:
            print(f"\n  ✅ 所有健康检查通过！")
        else:
            print(f"\n  ⚠️  部分检查未通过，请手动排查")

        print(f"\n{'='*60}")
        print("✅ 部署完成！")
        if changed[0]:
            _save_hash_cache(hash_cache)
        else:
            print("  📭 所有文件无变化，无需更新哈希缓存")
        print(f"   前端: https://breezeradio.com.cn")
        print(f"{'='*60}")

    finally:
        sftp.close()
        client.close()


if __name__ == "__main__":
    main()
