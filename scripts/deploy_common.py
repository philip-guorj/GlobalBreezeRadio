#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""部署公共模块。

被多个发布脚本共用的逻辑集中在此，避免 hot_update_only.py / publish_apk.py 各写一份导致
"一处修复、另一处仍带缺陷"（历史上正是如此：只有 deploy_all.py 会同步站点根目录，
另两个脚本只传 zip + index.html，新增的根目录 JS 在线上一直 404）。

主要能力：
    sync_root_assets()       —— 把 www/ 按 MD5 增量同步到站点根目录（浏览器/PWA 直接请求）
    copy_www_build_tree()    —— 把 www/ 源树复制进临时构建目录（部署脚本在构建目录里
                                minify/打包，仓库 www/ 唯一真源永不被修改）
"""
import hashlib
import os
import shutil

# 永不回传的文件：
# 线上 app-version.json 由部署流程生成（含 zipUrl/apkUrl/zipMd5），本地文件往往停留在旧版本号，
# 一旦上传就会把线上正确清单覆盖成旧版本（曾造成线上清单从 748 回退到 747 的事故）。
#
# 2026-12-06 追加两个沙箱专用桥文件：它们**只属于沙箱**（内部硬编码 dev 域名 + sandbox token）。
# 历史上因沙箱构建「还原仓库 www/」失效，注入后的副本残留在仓库里，被逐次同步到生产根目录，
# 导致生产可直接下载 sandbox-bridge.js 并读出 token。仓库已删除这两个文件，
# 这里再设一道闸：即使将来又有残留，也不会被回传到生产。
# 沙箱侧不受影响——沙箱部署脚本是 sftp.get 从沙箱服务器「取回」原文件后原样使用。
NEVER_SYNC = {"app-version.json", "sandbox-bridge.js", "sandbox-media-fix.js"}

# 不随前端分发的 on-device AI 大资源目录（由 APK / 独立大资源渠道提供）
SKIP_DIRS = {"vendor_v2", "learn"}


def md5_file(path, chunk=1 << 16):
    """计算文件 MD5。"""
    h = hashlib.md5()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def collect_assets(www_dir, skip_dirs=SKIP_DIRS, exclude_names=NEVER_SYNC):
    """收集 www/ 下需要同步到站点根目录的文件，返回 {相对路径: 本地绝对路径}。"""
    assets = {}
    for root, dirs, files in os.walk(www_dir):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in skip_dirs]
        for f in files:
            if f.startswith("."):
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, www_dir).replace("\\", "/")
            if rel in exclude_names:
                continue
            assets[rel] = full
    return assets


def _default_put_verify(sftp, local, remote):
    """上传并校验远程文件大小与本地一致（sftp.put 可能静默缺字节）。"""
    sftp.put(local, remote)
    remote_size = sftp.stat(remote).st_size
    local_size = os.path.getsize(local)
    if remote_size != local_size:
        raise IOError(f"上传不完整: {remote} 远端 {remote_size} != 本地 {local_size} bytes")
    print(f"     ✅ {os.path.basename(remote)} ({local_size} bytes)")


def sync_root_assets(client, sftp, www_dir, remote_dir, skip_dirs=SKIP_DIRS,
                     exclude_names=NEVER_SYNC, put_verify=None, batch=40):
    """把 www/ 增量同步到站点根目录，返回补传文件数。

    背景：浏览器与 PWA 直接请求站点根目录的 js/css/html；热更包（zip）只作用于
    Capacitor 壳内的 cap_web_bundle。若不做这一步，热更/发布时新增的根目录 JS
    （如 user-location.js、region-picker.js）在线上必然 404，而 index.html 又引用了它们。

    策略：按 MD5 比对，仅新增/覆盖有差异的文件，绝不删除远端文件；幂等可重复执行。
    """
    if put_verify is None:
        put_verify = lambda local, remote: _default_put_verify(sftp, local, remote)  # noqa: E731

    assets = collect_assets(www_dir, skip_dirs, exclude_names)
    if not assets:
        print("  ⚠️ www/ 下无可同步资源，跳过")
        return 0

    rels = sorted(assets)
    remote_md5 = {}
    for i in range(0, len(rels), batch):
        arg = " ".join("'" + r.replace("'", "'\\''") + "'" for r in rels[i:i + batch])
        # 延迟导入，避免与调用方的 sys.path 初始化顺序耦合
        from scripts.ssh_client import run

        out, _err = run(client, f"cd {remote_dir} && md5sum {arg} 2>/dev/null", timeout=90)
        for line in out.split("\n"):
            if "  " in line:
                h, p = line.split("  ", 1)
                remote_md5[p.strip().lstrip("*")] = h.strip()

    todo = [r for r in rels if remote_md5.get(r) != md5_file(assets[r])]
    if not todo:
        print(f"  ✅ 站点根目录 {len(rels)} 个资源均与本地一致，无需补传")
        return 0

    print(f"  ⚠️ 站点根目录有 {len(todo)}/{len(rels)} 个资源缺失或过期，开始补传 ...")
    for rel in todo:
        remote_path = f"{remote_dir}/{rel}"
        parent = os.path.dirname(remote_path).replace("\\", "/")
        try:
            sftp.stat(parent)
        except FileNotFoundError:
            sftp.mkdir(parent)
        print(f"     ↑ {rel}")
        put_verify(assets[rel], remote_path)
    print(f"  ✅ 站点根目录已同步 {len(todo)} 个文件")
    return len(todo)


def copy_www_build_tree(src, dst, skip_dirs=SKIP_DIRS):
    """把 www/ 源树复制到临时构建目录（跳过 dot 文件/目录与 SKIP_DIRS 大资源目录）。

    部署脚本（hot_update_only / publish_apk）在生产路径上没有临时目录，直接在仓库
    www/ 上打包；接入 minify 后必须先在构建目录里压缩再打包/同步，本函数就是那份
    复制逻辑。app-version.json 是线上部署流程生成的清单，本地副本版本常过期，
    不进构建目录（NEVER_SYNC）。
    """
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in skip_dirs]
        rel = os.path.relpath(root, src)
        out_dir = dst if rel == "." else os.path.join(dst, rel)
        os.makedirs(out_dir, exist_ok=True)
        for f in files:
            if f.startswith(".") or f in NEVER_SYNC:
                continue
            shutil.copy2(os.path.join(root, f), os.path.join(out_dir, f))
    return dst
