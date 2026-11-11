#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""deploy_admin.py — 发放生产管理后台（br-admin，/opt/br-admin，:8300）。

约定（2026-11-02 起）：管理后台**只有一个**（不分沙箱/生产，共用同一个库）。
admin.globalbreezeradio.com 与 dev.breezeradio.com.cn/admin 都代理到 br-admin(:8300)。
改 server/admin 代码/模板属于「发放」，须单独执行本脚本（deploy_sandbox.py 不碰 /opt/br-admin）。

同步范围（MD5 增量，全部可回滚）：
  1) server/admin_server.py          -> /opt/br-admin/admin_server.py
  2) server/admin_templates/*.html   -> /opt/br-admin/admin_templates/
  3) server/*.sql                   -> /opt/br-admin/（启动期幂等 ensure 会读这些 SQL）
之后：sudo systemctl restart br-admin + 健康自检（新路由可达 + /admin/login 200，失败自动回滚）。

用法:
    python scripts/deploy_admin.py            # 发放
    python scripts/deploy_admin.py --dry-run  # 只预览，不上传不重启
"""
import argparse
import hashlib
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run  # noqa: E402

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL_SERVER = os.path.join(LOCAL_DIR, "server")
LOCAL_TEMPLATES = os.path.join(LOCAL_SERVER, "admin_templates")
REMOTE_ADMIN_DIR = "/opt/br-admin"  # br-admin 服务真实 CWD（/proc/<pid>/cwd 实测 2026-11-11）。/var/www/breezeradio/server 是旧副本，服务并不加载它
ADMIN_SERVICE = "br-admin"
ADMIN_PORT = "8300"


def _md5(path: str) -> str:
    return hashlib.md5(open(path, "rb").read()).hexdigest()


def _remote_md5(client, remote: str) -> str:
    out, _ = run(client, f"md5sum {remote} 2>/dev/null | awk '{{print $1}}' || echo MISSING", timeout=20)
    return out.strip()


def _assert_target(path: str):
    if not (path == REMOTE_ADMIN_DIR or path.startswith(REMOTE_ADMIN_DIR + "/")):
        sys.exit(f"❌ 拒绝写入 {path}：admin 发放只允许写 {REMOTE_ADMIN_DIR}/")


def collect_updates(client, dry_run: bool) -> list:
    """返回 [(local, remote), ...] 需要更新的清单。"""
    updates = []
    candidates = [(os.path.join(LOCAL_SERVER, "admin_server.py"), f"{REMOTE_ADMIN_DIR}/admin_server.py")]
    if os.path.isdir(LOCAL_TEMPLATES):
        for fn in sorted(os.listdir(LOCAL_TEMPLATES)):
            if fn.endswith((".html", ".j2")):
                candidates.append((os.path.join(LOCAL_TEMPLATES, fn), f"{REMOTE_ADMIN_DIR}/admin_templates/{fn}"))
    if os.path.isdir(LOCAL_SERVER):
        for fn in sorted(os.listdir(LOCAL_SERVER)):
            if fn.endswith(".sql"):
                candidates.append((os.path.join(LOCAL_SERVER, fn), f"{REMOTE_ADMIN_DIR}/{fn}"))

    for local, remote in candidates:
        if not os.path.exists(local):
            continue
        _assert_target(remote)
        lm, rm = _md5(local), _remote_md5(client, remote)
        if lm == rm:
            print(f"  = {os.path.basename(remote)} 未变化")
            continue
        tag = "需要上传（dry-run 不动）" if dry_run else "需要上传"
        print(f"  ⤴ {os.path.basename(remote)} {tag}")
        updates.append((local, remote))
    return updates


def health_check(client) -> bool:
    out, _ = run(client, f"systemctl is-active {ADMIN_SERVICE}", timeout=30)
    if "active" not in out:
        print(f"  ❌ {ADMIN_SERVICE} 未启动: {out}")
        return False
    code = run(client, f"curl -s -o /dev/null -w '%{{http_code}}' -m 10 http://127.0.0.1:{ADMIN_PORT}/admin/login", timeout=30)[0]
    if code != "200":
        print(f"  ❌ /admin/login HTTP {code}")
        return False
    # 新路由存在性（未登录应为 401/403，绝不能是 404）
    code2 = run(client, f"curl -s -o /dev/null -w '%{{http_code}}' -m 10 http://127.0.0.1:{ADMIN_PORT}/admin/api/station-register/settings", timeout=30)[0]
    if code2 in ("404", "500"):
        print(f"  ❌ 审核后台设置路由异常 HTTP {code2}（404=旧代码未生效）")
        return False
    print(f"  ✅ {ADMIN_SERVICE} active；/admin/login 200；settings 路由 {code2}")
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    print(f"\n🏢 发放生产管理后台（{REMOTE_ADMIN_DIR} → {ADMIN_SERVICE} :{ADMIN_PORT}）...")
    client = get_ssh_client()
    sftp = client.open_sftp()

    # 路径守卫：远端目录里应有启动器特征文件
    out, _ = run(client, f"test -f {REMOTE_ADMIN_DIR}/admin_server.py && echo OK || echo MISSING", timeout=20)
    if "OK" not in out:
        sys.exit(f"❌ 找不到 {REMOTE_ADMIN_DIR}/admin_server.py，拒绝操作（防止写错目录）")

    updates = collect_updates(client, dry_run=args.dry_run)
    if args.dry_run:
        print(f"  🔍 dry-run：{len(updates)} 个文件待更新，未重启服务")
        sftp.close(); client.close()
        return

    backups = []
    for local, remote in updates:
        run(client, f"cp -f {remote} {remote}.bak.deploy 2>/dev/null || true", timeout=20)
        backups.append(remote)
        sftp.put(local, remote + ".tmp")
        run(client, f"mv -f {remote}.tmp {remote}", timeout=20)
        if _remote_md5(client, remote) != _md5(local):
            sys.exit(f"❌ {remote} MD5 校验失败")
        print(f"  ✅ {os.path.basename(remote)} 已更新")

    if not updates:
        print("  ℹ️ 无文件更新，仅做健康自检")
    else:
        run(client, f"sudo systemctl restart {ADMIN_SERVICE}", timeout=120)
        time.sleep(5)

    if not health_check(client):
        print("\n↩️ 健康自检失败，回滚到 .bak.deploy 并重启...")
        for remote in backups:
            run(client, f"test -f {remote}.bak.deploy && mv -f {remote}.bak.deploy {remote} || true", timeout=20)
        run(client, f"sudo systemctl restart {ADMIN_SERVICE}", timeout=120)
        time.sleep(5)
        ok = health_check(client)
        if not ok:
            sys.exit("❌ 回滚后仍异常，请人工检查：sudo journalctl -u br-admin -n 50")
        print("  ✅ 已回滚到上一版本（服务恢复正常，但本次改动未生效）")
        sftp.close(); client.close()
        sys.exit(1)

    print(f"\n✅ 管理后台发放完成（admin.globalbreezeradio.com / dev 域 /admin/ 同实例）")
    sftp.close(); client.close()


if __name__ == "__main__":
    main()
