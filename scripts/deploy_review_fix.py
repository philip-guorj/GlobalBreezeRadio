#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审核修补（P0：账号删除 / 举报渠道 / 儿童分类过滤）—— 后端部署脚本

照抄 scripts/deploy_fav_groups.py 的保护框架：顺序校验
    建表 → 远端校验表存在 → 传代码 → 重启 → 冒烟
  任一步失败即中止，绝不把服务置于半更新状态；重启失败自动回滚代码文件。

本次改动（2026-10-18，见 docs/AppStore-审核材料.md 风险清单）：
  * api_server.py：
      + POST /api/v2/me/delete-account（5.1.1(v) 自助注销，连带清理 users /
        user_tokens / user_history / user_favorites / 分组 / 权益 / 匿名日志 /
        AI 配额 / 埋点 / 画像；iAP 流水保留但剥离 user_id）
      + POST /api/v1/stations/report（1.2 内容举报渠道，匿名可用，同设备同台去重）
      + /api/v1/explore category=kids 增加成人/赌博词硬过滤（儿童分类安全）
  * migrate_station_reports.sql：station_reports 表（幂等建表 + 唯一索引）

用法:
    python3 scripts/deploy_review_fix.py check      # 只预检，不连服务器
    python3 scripts/deploy_review_fix.py sandbox    # 沙箱后端（/home/ubuntu/dev，:8101）
    python3 scripts/deploy_review_fix.py deploy     # 生产后端（/home/ubuntu，:8100）

注：沙箱与生产共用同一个 PostgreSQL（127.0.0.1/radiobreeze），
    建表只需执行一次，重复执行幂等。
"""
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from scripts.ssh_client import get_ssh_client, run, run_print  # noqa: E402

SERVER_DIR = os.path.join(ROOT, "server")

CODE_FILES = ["api_server.py"]
SQL_FILES = ["migrate_station_reports.sql"]
APPLY_FILES = ["apply_station_reports_sql.py"]

TARGETS = {
    "prod": {
        "home": "/home/ubuntu",
        "units": ["br-api"],
        "port": 8100,
        "label": "生产",
    },
    "sandbox": {
        "home": "/home/ubuntu/dev",
        "units": ["br-api-dev"],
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
    import py_compile

    print("=" * 62)
    print("步骤 0：本地预检")
    print("=" * 62)

    for f in CODE_FILES + SQL_FILES + APPLY_FILES:
        if not os.path.exists(_local(f)):
            fail(f"缺少文件: server/{f}")
    ok(f"待部署文件齐全（{len(CODE_FILES) + len(SQL_FILES) + len(APPLY_FILES)} 个）")

    for f in CODE_FILES + APPLY_FILES:
        try:
            py_compile.compile(_local(f), doraise=True, cfile="/tmp/_rv_deploy.pyc")
        except py_compile.PyCompileError as e:
            fail(f"语法错误，禁止部署: server/{f}\n{e}")
    ok("Python 文件语法检查通过")

    with open(_local("api_server.py"), encoding="utf-8") as fh:
        api = fh.read()
    if '@app.post("/api/v2/me/delete-account")' not in api:
        fail("api_server.py 缺少 POST /api/v2/me/delete-account")
    if "DeleteAccountConfirm" not in api:
        fail("api_server.py 缺少 DeleteAccountConfirm 模型")
    if '@app.post("/api/v1/stations/report")' not in api:
        fail("api_server.py 缺少 POST /api/v1/stations/report")
    if "_KIDS_EXCLUDE" not in api:
        fail("api_server.py 缺少儿童分类硬过滤 _KIDS_EXCLUDE")
    if 'category == "kids"' not in api:
        fail("api_server.py explore 未接儿童分类过滤分支")
    ok("api_server.py 已包含注销/举报/儿童过滤三处改动")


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
        bak = f"{home}/{f}.bak.rv-{ts}"
        out, err = run(client, f"cp {home}/{f} {bak} && echo OK")
        if "OK" not in out:
            fail(f"备份 {f} 失败: {err}")
        baks[f] = bak
    ok(f"已备份 {len(CODE_FILES)} 个代码文件（.bak.rv-{ts}）")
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
    print("步骤 2：建表（幂等）")
    print("=" * 62)

    for f in SQL_FILES + APPLY_FILES:
        upload(client, _local(f), f"{home}/{f}", f)

    out, err = run(client, f"cd {home} && python3 apply_station_reports_sql.py", timeout=180)
    print(out.strip()[-500:] if out.strip() else "")
    if "✅" not in out or "station_reports" not in out:
        fail(f"apply_station_reports_sql.py 执行失败，已中止（代码未上传，服务不受影响）:\n{out}\n{err}")
    if "❌" in out:
        fail(f"建表校验未通过:\n{out}")
    ok("apply_station_reports_sql.py 执行并校验通过")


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
    ok("远端语法检查通过")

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
        # 未登录调注销端点：预期 401
        ("注销端点未登录", f"curl -s -o /dev/null -w '%{{http_code}}' -X POST "
                          f"-H 'Content-Type: application/json' -d '{{\"confirm\":\"DELETE\"}}' "
                          f"http://127.0.0.1:{port}/api/v2/me/delete-account", ("401",)),
        # 举报端点：reason 非法 → 预期 400
        ("举报端点非法 reason", f"curl -s -o /dev/null -w '%{{http_code}}' -X POST "
                               f"-H 'Content-Type: application/json' "
                               f"-d '{{\"reason\":\"__bad__\",\"station_name\":\"t\"}}' "
                               f"http://127.0.0.1:{port}/api/v1/stations/report", ("400",)),
        # 儿童分类过滤：查询正常返回 → 预期 200
        ("儿童分类查询", f"curl -s -o /dev/null -w '%{{http_code}}' "
                        f"'http://127.0.0.1:{port}/api/v1/explore?category=kids&limit=5'", ("200",)),
    ]
    for label, cmd, expect in checks:
        out, _ = run(client, cmd, timeout=30)
        code = out.strip()
        if code not in expect:
            rollback(client, tgt, baks)
            fail(f"{label} 冒烟异常：HTTP {code}（预期 {'/'.join(expect)}）")
        ok(f"{label} 冒烟通过（HTTP {code}）")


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
    print(f"✅ {tgt['label']}后端部署完成（账号删除 / 举报渠道 / 儿童过滤已生效）")
    print("=" * 62)
    return 0


if __name__ == "__main__":
    sys.exit(main())
