#!/usr/bin/env python3
"""
deploy_all.py - 完整部署：www 前端 + server 后端 + api_server_v2 + scripts + crontab
支持增量部署：只上传有变化的文件（基于 MD5 哈希缓存）
"""
import hashlib
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scripts.ssh_client import get_ssh_client, run_print

LOCAL_DIR = os.path.dirname(os.path.abspath(__file__))
REMOTE_DIR = "/var/www/breezeradio"
HASH_CACHE_FILE = os.path.join(LOCAL_DIR, ".deploy_cache.json")

# 跳过这些后缀/目录，不追踪哈希
SKIP_EXT = {".pyc", ".apk"}
SKIP_DIRS = {"__pycache__"}

# APK 配置
APK_SOURCE_DIR = os.path.join(LOCAL_DIR, "android", "app", "build", "outputs", "apk", "release")
APK_REMOTE_NAME = "寰宇听风.apk"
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
    """判断文件是否应该跳过哈希追踪"""
    ext = os.path.splitext(filename)[1].lower()
    if ext in SKIP_EXT:
        return True
    for part in rel_path.replace("\\", "/").split("/"):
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
        # 跳过 __pycache__
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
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

    client = get_ssh_client()
    sftp = client.open_sftp()

    # 加载哈希缓存
    hash_cache = _load_hash_cache()
    changed = [False]  # 用列表包装以便在闭包中修改

    try:
        # 确保远程目录存在
        run_print(client, f"sudo mkdir -p {REMOTE_DIR} && sudo chown -R ubuntu:ubuntu {REMOTE_DIR}", "确保远程目录存在")
        run_print(client, f"sudo mkdir -p {REMOTE_DIR}/server {REMOTE_DIR}/scripts {REMOTE_DIR}/deploy", "创建子目录")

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

        # 同步版本号（从 version.properties → index.html + capacitor.config.json）
        print(f"\n{'='*60}")
        print("🏷️  同步版本号")
        print(f"{'='*60}")
        _sync_ver = subprocess.run(
            [sys.executable, os.path.join(LOCAL_DIR, "scripts", "sync_version.py")],
            capture_output=True, text=True, timeout=15
        )
        for line in (_sync_ver.stdout or '').strip().split('\n'):
            if line.strip():
                print(f"  {line.strip()}")
        if _sync_ver.returncode != 0:
            print(f"  ⚠️  版本同步失败: {(_sync_ver.stderr or '').strip()}")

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
        apk_files = [f for f in os.listdir(APK_SOURCE_DIR) if f.endswith('.apk')]
        latest_apk = None
        if apk_files:
            # 按修改时间排序，取最新的
            apk_files.sort(key=lambda f: os.path.getmtime(os.path.join(APK_SOURCE_DIR, f)), reverse=True)
            latest_apk = os.path.join(APK_SOURCE_DIR, apk_files[0])
            apk_md5 = _file_md5(latest_apk)
            cached_md5 = hash_cache.get(APK_REMOTE_PATH)
            if cached_md5 == apk_md5:
                print(f"  📭 APK 无变化，跳过")
            else:
                print(f"  ↑ {apk_files[0]} → {APK_REMOTE_NAME}")
                sftp.put(latest_apk, APK_REMOTE_PATH)
                hash_cache[APK_REMOTE_PATH] = apk_md5
                changed[0] = True
                size_mb = os.path.getsize(latest_apk) / 1024 / 1024
                print(f"  ✅ APK 已更新 ({size_mb:.2f} MB)")
        else:
            print("  ⚠️  未找到 APK 文件，跳过")

        # 写入 app-version.json（自动更新检测用）
        print(f"\n{'='*60}")
        print("🏷️  写入 app-version.json（自动更新检测）")
        print(f"{'='*60}")
        _ver_props = os.path.join(LOCAL_DIR, "android", "version.properties")
        if os.path.exists(_ver_props):
            _vc, _vn = 0, "0.0.0"
            with open(_ver_props, "r") as _f:
                for _line in _f:
                    _line = _line.strip()
                    if _line.startswith("versionCode="):
                        _vc = int(_line.split("=", 1)[1])
                    elif _line.startswith("versionName="):
                        _vn = _line.split("=", 1)[1]
            _apk_sz = os.path.getsize(latest_apk) if latest_apk and os.path.exists(latest_apk) else 0
            _vinfo = {"versionCode": _vc, "versionName": _vn, "apkUrl": "/" + APK_REMOTE_NAME, "apkSize": _apk_sz}
            import tempfile
            _tmp_ver = os.path.join(tempfile.gettempdir(), "br-app-version.json")
            with open(_tmp_ver, "w", encoding="utf-8") as _f:
                json.dump(_vinfo, _f, ensure_ascii=False, separators=(",", ":"))
            sftp.put(_tmp_ver, REMOTE_DIR + "/app-version.json")
            print(f"  ✅ v{_vn} (code={_vc})")
        else:
            print(f"  ⚠️  找不到 version.properties，跳过")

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
