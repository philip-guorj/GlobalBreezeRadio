#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""收藏分组跨设备同步 —— 后端部署脚本（含多设备 token）

核心保护：**顺序校验**（照抄 scripts/deploy_entitlement.py 的思路）
    建表 → 远端校验表/视图存在 → 传代码 → 重启 → 冒烟
  任一步失败即中止，绝不把服务置于半更新状态；重启失败自动回滚三个代码文件。

为什么需要这个脚本（而不是 deploy_all.py）：
    deploy_all.py 只负责「同步文件 + 重启」，**不跑数据库迁移**；
    而本次改动新增了两张表 + 一个视图，且 api_server.py 依赖它们（查不到就回退老路径）。
    先建表再传代码，才能保证不出现「代码已上线、表还没有」的窗口。

用法:
    python3 scripts/deploy_fav_groups.py check      # 只预检，不改动任何东西
    python3 scripts/deploy_fav_groups.py sandbox    # 沙箱后端（/home/ubuntu/dev，:8101）
    python3 scripts/deploy_fav_groups.py deploy     # 生产后端（/home/ubuntu，:8100）

注意：
    - 沙箱与生产**共用同一个 PostgreSQL**（都是 127.0.0.1/radiobreeze），
      所以建表只需执行一次，重复执行也幂等。
    - 生产执行前请确认这是你要的发布动作（本脚本会重启 br-api / br-auth）。
"""
import os
import py_compile
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client, run, run_print  # noqa: E402

SERVER_DIR = os.path.join(ROOT, "server")

CODE_FILES = ["api_server.py", "auth_api.py", "entitlement.py"]
SQL_FILES = ["migrate_user_tokens.sql", "migrate_fav_groups.sql"]
APPLY_FILES = ["apply_user_tokens_sql.py", "apply_fav_groups_sql.py"]

TARGETS = {
    "prod": {
        "home": "/home/ubuntu",
        "units": ["br-api", "br-auth"],
        "port": 8100,
        "label": "生产",
    },
    "sandbox": {
        "home": "/home/ubuntu/dev",
        "units": ["br-api-dev", "br-auth-dev"],
        "port": 8101,
        "label": "沙箱",
    },
}


def fail(msg):
    print(f"\n❌ {msg}")
    sys.exit(1)


def ok(msg):
    print(f"✅ {msg}")


def info(msg):
    print(f"→  {msg}")


def _local(path):
    return os.path.join(SERVER_DIR, path)


# ============================================================
# 本地预检
# ============================================================
def local_precheck():
    print("=" * 62)
    print("步骤 0：本地预检")
    print("=" * 62)

    for f in CODE_FILES + SQL_FILES + APPLY_FILES:
        if not os.path.exists(_local(f)):
            fail(f"缺少文件: server/{f}")
    ok(f"待部署文件齐全（{len(CODE_FILES) + len(SQL_FILES) + len(APPLY_FILES)} 个）")

    for f in CODE_FILES + APPLY_FILES:
        try:
            py_compile.compile(_local(f), doraise=True, cfile="/tmp/_fg_deploy.pyc")
        except py_compile.PyCompileError as e:
            fail(f"语法错误，禁止部署: server/{f}\n{e}")
    ok("Python 文件语法检查通过")

    with open(_local("api_server.py"), encoding="utf-8") as fh:
        api = fh.read()
    if '@app.get("/api/v2/me/fav-groups")' not in api:
        fail("api_server.py 缺少 GET /api/v2/me/fav-groups")
    if '@app.post("/api/v2/me/fav-groups/sync")' not in api:
        fail("api_server.py 缺少 POST /api/v2/me/fav-groups/sync")
    if "br_active_tokens" not in api:
        fail("api_server.py 未接入 br_active_tokens（多设备 token）")
    ok("api_server.py 已包含分组端点 + 多设备 token 查询")

    with open(_local("auth_api.py"), encoding="utf-8") as fh:
        auth = fh.read()
    if "user_tokens" not in auth:
        fail("auth_api.py 未写入 user_tokens（多设备登录）")
    ok("auth_api.py 已写入 user_tokens")

    with open(_local("entitlement.py"), encoding="utf-8") as fh:
        ent = fh.read()
    if "br_active_tokens" not in ent:
        fail("entitlement.py 未接入 br_active_tokens")
    ok("entitlement.py 已接入 br_active_tokens")


# ============================================================
# 远端预检 / 备份
# ============================================================
def remote_precheck(client, tgt):
    home = tgt["home"]
    print("\n" + "=" * 62)
    print(f"步骤 1：{tgt['label']}远端预检（{home}）")
    print("=" * 62)

    out, _ = run(client, f"test -f {home}/db_config.py && echo YES || echo NO")
    if "YES" not in out:
        fail(f"{home}/db_config.py 不存在，无法通过 db_config 建表")
    ok(f"{home}/db_config.py 存在")

    for unit in tgt["units"]:
        out, _ = run(client, f"systemctl is-active {unit} || true")
        info(f"{unit}: {out.strip() or '未知'}")

    ts = time.strftime("%Y%m%d_%H%M%S")
    baks = {}
    for f in CODE_FILES:
        bak = f"{home}/{f}.bak.{ts}"
        out, err = run(client, f"cp {home}/{f} {bak} && echo OK")
        if "OK" not in out:
            fail(f"备份 {f} 失败: {err}")
        baks[f] = bak
    ok(f"已备份 {len(CODE_FILES)} 个代码文件（.bak.{ts}）")
    return baks


def upload(client, local, remote, desc=""):
    sftp = client.open_sftp()
    try:
        sftp.put(local, remote)
    finally:
        sftp.close()
    ok(f"已上传 {desc or os.path.basename(remote)} → {remote}")


# ============================================================
# 建表
# ============================================================
def migrate(client, tgt):
    home = tgt["home"]
    print("\n" + "=" * 62)
    print("步骤 2：建表 / 建视图（幂等）")
    print("=" * 62)

    for f in SQL_FILES + APPLY_FILES:
        upload(client, _local(f), f"{home}/{f}", f)

    for script, key in (("apply_user_tokens_sql.py", "校验"),
                        ("apply_fav_groups_sql.py", "表校验")):
        out, err = run(client, f"cd {home} && python3 {script}", timeout=180)
        print(out.strip()[-500:] if out.strip() else "")
        if "✅" not in out or key not in out:
            fail(f"{script} 执行失败，已中止（代码未上传，服务不受影响）:\n{out}\n{err}")
        if "❌" in out:
            fail(f"{script} 校验未通过:\n{out}")
        ok(f"{script} 执行并校验通过")


# ============================================================
# 上传代码 + 重启
# ============================================================
def deploy_code(client, tgt, baks):
    home = tgt["home"]
    print("\n" + "=" * 62)
    print("步骤 3：上传后端代码")
    print("=" * 62)

    for f in CODE_FILES:
        upload(client, _local(f), f"{home}/{f}", f)

    # 语法自检（不 import，避免触发模块级初始化）
    for f in CODE_FILES:
        out, err = run(client, f"cd {home} && python3 -m py_compile {f} && echo SYNTAX_OK")
        if "SYNTAX_OK" not in out:
            rollback(client, tgt, baks)
            fail(f"{f} 在服务器上语法检查失败，已回滚:\n{out}\n{err}")
    ok("三个文件远端语法检查通过")

    print("\n" + "=" * 62)
    print("步骤 4：重启服务并冒烟")
    print("=" * 62)
    for unit in tgt["units"]:
        run_print(client, f"sudo systemctl restart {unit}", f"重启 {unit}", timeout=90)
    time.sleep(5)

    for unit in tgt["units"]:
        out, _ = run(client, f"systemctl is-active {unit} || true")
        if out.strip() != "active":
            run_print(client, f"sudo journalctl -u {unit} -n 30 --no-pager", f"{unit} 日志")
            rollback(client, tgt, baks)
            fail(f"{unit} 未处于 active（{out.strip()}），已回滚")
        ok(f"{unit} active")

    port = tgt["port"]
    checks = [
        ("GET 分组", f"curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:{port}/api/v2/me/fav-groups"),
        ("POST 分组", f"curl -s -o /dev/null -w '%{{http_code}}' -X POST "
                      f"-H 'Content-Type: application/json' -d '{{}}' "
                      f"http://127.0.0.1:{port}/api/v2/me/fav-groups/sync"),
    ]
    for label, cmd in checks:
        out, _ = run(client, cmd, timeout=30)
        code = out.strip()
        if code not in ("401", "403"):
            rollback(client, tgt, baks)
            fail(f"{label} 冒烟异常：HTTP {code}（预期 401 未登录）")
        ok(f"{label} 端点可达（HTTP {code} 未登录，符合预期）")


def rollback(client, tgt, baks):
    home = tgt["home"]
    print("\n" + "=" * 62)
    print("回滚后端代码")
    print("=" * 62)
    for f, bak in (baks or {}).items():
        run(client, f"cp {bak} {home}/{f}")
        info(f"已恢复 {f}")
    for unit in tgt["units"]:
        run_print(client, f"sudo systemctl restart {unit}", f"重启 {unit}", timeout=90)
    time.sleep(4)
    for unit in tgt["units"]:
        out, _ = run(client, f"systemctl is-active {unit} || true")
        info(f"{unit}: {out.strip()}")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    mode = args[0] if args else "check"
    if mode not in ("check", "sandbox", "deploy"):
        fail(f"未知模式: {mode}（可选 check / sandbox / deploy）")

    local_precheck()
    if mode == "check":
        print("\n✅ 预检通过（未连接服务器）")
        return 0

    tgt = TARGETS["sandbox" if mode == "sandbox" else "prod"]
    print(f"\n目标：{tgt['label']}（{tgt['home']}，单元 {', '.join(tgt['units'])}）")
    client = get_ssh_client()
    try:
        baks = remote_precheck(client, tgt)
        migrate(client, tgt)
        deploy_code(client, tgt, baks)
    except SystemExit:
        raise
    finally:
        client.close()

    print("\n" + "=" * 62)
    ok(f"{tgt['label']}后端部署完成")
    print("=" * 62)
    return 0


if __name__ == "__main__":
    sys.exit(main())
