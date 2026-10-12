#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
会员权益（entitlement）部署脚本 —— 方案 B

核心保护：**顺序校验**
  api_server.py 依赖 entitlement.py。若先传 api_server.py 而 entitlement.py 缺失，
  线上 API 会 ImportError 直接起不来。本脚本强制顺序：
      上传 entitlement.py → 远端验证可导入 → 建表 → 才允许上传 api_server.py → 重启
  任一步失败即中止，绝不把服务置于半更新状态；重启失败自动回滚。

用法:
    python3 scripts/deploy_entitlement.py check              # 只预检，不改动任何文件
    python3 scripts/deploy_entitlement.py deploy             # 完整部署（后端 + 前端 www/）
    python3 scripts/deploy_entitlement.py deploy --no-www    # 只部署后端，不动前端
    python3 scripts/deploy_entitlement.py www                # 只发布前端 www/
    python3 scripts/deploy_entitlement.py rollback           # 回滚后端 + 前端到上一版本

发布顺序说明:
    后端先于前端。前端依赖 /api/v2/me/entitlement，若先发前端而后端未就绪，
    权益查询失败会按"非会员"处理，用户会被误挡且无法购买。

前置: 本地 .env 需配置 BR_SSH_PASSWORD（同 scripts/ssh_client.py）
"""
import os
import re
import sys
import time
import py_compile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER_DIR = os.path.join(ROOT, "server")

API_HOME = "/home/ubuntu"          # br-api.service: ExecStart=/usr/bin/python3 /home/ubuntu/api_server.py
REMOTE_API = f"{API_HOME}/api_server.py"
REMOTE_ENT = f"{API_HOME}/entitlement.py"
REMOTE_SQL = f"{API_HOME}/migrate_entitlement.sql"

LOCAL_ENT = os.path.join(SERVER_DIR, "entitlement.py")
LOCAL_API = os.path.join(SERVER_DIR, "api_server.py")
LOCAL_SQL = os.path.join(SERVER_DIR, "migrate_entitlement.sql")

TABLES = ("user_entitlements", "iap_transactions", "ai_daily_usage")

# ============ 前端发布 ============
# ⚠️ 同步到「站点根」而不是 /www 子目录：
#    _new_nginx.conf:25  root /var/www/breezeradio
#    hot_update_only.py:41 REMOTE_DIR = "/var/www/breezeradio"
#    hot_update_only.py:192 sync_root_assets(..., WWW_DIR, REMOTE_DIR)
#   /var/www/breezeradio/www/ 只放后端生成的数据（builtin_stations.json 等），
#   把 JS 传过去浏览器根本读不到（曾按此错误路径上传，前端完全不生效）。
REMOTE_STATIC = "/var/www/breezeradio"
LOCAL_WWW = os.path.join(ROOT, "www")

# 排除规则直接复用 deploy_common，避免规则再次分叉：
#   NEVER_SYNC = {"app-version.json"}  —— 覆盖会抹掉 zipUrl，OTA 热更链断裂
#   SKIP_DIRS  = {"vendor_v2", "learn"}
from scripts.deploy_common import collect_assets, sync_root_assets, NEVER_SYNC, SKIP_DIRS  # noqa: E402


def fail(msg):
    print(f"\n❌ {msg}")
    sys.exit(1)


def ok(msg):
    print(f"✅ {msg}")


def info(msg):
    print(f"→  {msg}")


# ============================================================
# 本地预检
# ============================================================
def local_precheck():
    print("=" * 60)
    print("步骤 0：本地预检")
    print("=" * 60)

    for path in (LOCAL_ENT, LOCAL_API, LOCAL_SQL):
        if not os.path.exists(path):
            fail(f"缺少文件: {path}")
    ok("三个待部署文件均存在")

    for path in (LOCAL_ENT, LOCAL_API):
        try:
            py_compile.compile(path, doraise=True, cfile="/tmp/_deploy_check.pyc")
        except py_compile.PyCompileError as e:
            fail(f"语法错误，禁止部署: {path}\n{e}")
    ok("entitlement.py / api_server.py 语法检查通过")

    with open(LOCAL_API, encoding="utf-8") as f:
        api_src = f.read()
    if "import entitlement" not in api_src:
        fail("api_server.py 未包含 'import entitlement'，请确认本地改动是否已保存")
    ok("api_server.py 已接入 entitlement（确认存在依赖）")

    if "def me_entitlement" not in api_src:
        print("⚠️  api_server.py 中未找到 me_entitlement 接口，权益查询可能未接入")


# ============================================================
# 远端预检
# ============================================================
def remote_precheck(client):
    print("\n" + "=" * 60)
    print("步骤 1：远端预检")
    print("=" * 60)

    out, _ = run(client, f"test -f {API_HOME}/db_config.py && echo YES || echo NO")
    if "YES" not in out:
        fail(f"服务器上缺少 {API_HOME}/db_config.py —— entitlement.py 依赖它，无法部署")
    ok(f"{API_HOME}/db_config.py 存在")

    out, _ = run(client, "which psql || echo NOPSQL")
    if "NOPSQL" in out:
        fail("服务器上没有 psql，无法执行建表；请改用 apply_sql.py 方式")
    ok("psql 可用")

    # Apple 服务器通知（ASN V2）验签依赖 cryptography；
    # 缺失时收据校验仍可用，但续订/退款回调会全部被拒（fail closed）。
    out, _ = run(client, "python3 -c 'import cryptography' 2>/dev/null && echo YES || echo NO")
    if "YES" not in out:
        print("⚠️  服务器缺少 cryptography —— Apple 服务器通知（续订/退款）验签会失败。")
        print("    请在服务器执行: sudo pip3 install cryptography")
        print("    （不装也能完成本次部署，但退款无法自动撤销权益）")
    else:
        ok("cryptography 可用（Apple 通知验签就绪）")

    out, _ = run(client, "systemctl is-active br-api || true")
    info(f"当前 br-api 状态: {out.strip() or '未知'}")

    # 备份现有 api_server.py
    ts = time.strftime("%Y%m%d_%H%M%S")
    bak = f"{REMOTE_API}.bak.{ts}"
    out, err = run(client, f"cp {REMOTE_API} {bak} && echo OK")
    if "OK" not in out:
        fail(f"备份 api_server.py 失败: {err}")
    ok(f"已备份线上 api_server.py → {bak}")
    return bak


def upload(client, local, remote, desc):
    sftp = client.open_sftp()
    try:
        sftp.put(local, remote)
    finally:
        sftp.close()
    ok(f"已上传 {desc}: {os.path.basename(remote)}")


# ============================================================
# 关键校验：远端能否导入 entitlement
# ============================================================
def verify_import(client):
    print("\n" + "=" * 60)
    print("步骤 2：远端验证 entitlement.py 可导入（关键保护）")
    print("=" * 60)

    cmd = f"cd {API_HOME} && python3 -c \"import entitlement; print('IMPORT_OK', hasattr(entitlement,'has_vip'))\""
    out, err = run(client, cmd, timeout=60)
    if "IMPORT_OK" not in out:
        fail(
            "entitlement.py 在服务器上无法导入，已中止部署。\n"
            f"   远端输出: {out}\n   错误: {err}\n"
            "   → 线上 api_server.py 未被修改，服务不受影响。\n"
            "   常见原因：db_config.py 不在同目录 / 缺少依赖 / 文件权限。"
        )
    ok("entitlement.py 导入成功（has_vip 可用）")


# ============================================================
# 建表
# ============================================================
def migrate(client):
    print("\n" + "=" * 60)
    print("步骤 3：执行建表")
    print("=" * 60)

    cmd = (
        f"cd {API_HOME} && set -a && . ./.env 2>/dev/null; set +a; "
        f"PGPASSWORD=\"${{BR_DB_PASSWORD}}\" psql "
        f"-h \"${{BR_DB_HOST:-127.0.0.1}}\" -p \"${{BR_DB_PORT:-5432}}\" "
        f"-U \"${{BR_DB_USER:-br_admin}}\" -d \"${{BR_DB_NAME:-radiobreeze}}\" "
        f"-v ON_ERROR_STOP=1 -f {REMOTE_SQL}"
    )
    out, err = run(client, cmd, timeout=120)
    if err and "ERROR" in err.upper():
        fail(f"建表失败，已中止（未上传 api_server.py，服务不受影响）:\n{err}")
    ok("建表脚本执行完成")

    # 校验三张表
    tables_sql = ",".join(f"'{t}'" for t in TABLES)
    check_cmd = (
        f"cd {API_HOME} && set -a && . ./.env 2>/dev/null; set +a; "
        f"PGPASSWORD=\"${{BR_DB_PASSWORD}}\" psql -h \"${{BR_DB_HOST:-127.0.0.1}}\" "
        f"-U \"${{BR_DB_USER:-br_admin}}\" -d \"${{BR_DB_NAME:-radiobreeze}}\" -tAc "
        f"\"SELECT count(*) FROM pg_tables WHERE tablename IN ({tables_sql})\""
    )
    out, _ = run(client, check_cmd, timeout=60)
    cnt = out.strip().split("\n")[-1].strip() if out.strip() else "0"
    if cnt != str(len(TABLES)):
        fail(f"表校验失败：应存在 {len(TABLES)} 张，实际 {cnt}。请检查上面输出。")
    ok(f"{len(TABLES)} 张权益表均已创建: {', '.join(TABLES)}")


# ============================================================
# 上传 api_server.py + 重启
# ============================================================
def deploy_api(client, bak):
    print("\n" + "=" * 60)
    print("步骤 4：上传 api_server.py（依赖已验证通过）")
    print("=" * 60)
    upload(client, LOCAL_API, REMOTE_API, "API 主程序")

    print("\n" + "=" * 60)
    print("步骤 5：重启服务并校验")
    print("=" * 60)
    run_print(client, "sudo systemctl restart br-api", "重启 br-api", timeout=90)
    time.sleep(5)

    out, _ = run(client, "systemctl is-active br-api || true")
    status = out.strip()
    if status != "active":
        print(f"\n❌ 服务未处于 active（当前: {status}），执行自动回滚")
        run_print(client, "sudo journalctl -u br-api -n 30 --no-pager", "最近日志")
        rollback(client, bak)
        fail("已回滚到上一版本，请修复后重新部署。")

    ok("br-api 已重启且状态 active")

    # 冒烟：权益接口可达
    out, _ = run(client, "curl -s -o /dev/null -w '%{http_code}' "
                         "http://127.0.0.1:8100/api/v2/me/entitlement?platform=web")
    info(f"权益接口本地探测 HTTP: {out.strip()}（200/401 均属正常）")


def rollback(client, bak=None):
    print("\n" + "=" * 60)
    print("回滚 api_server.py")
    print("=" * 60)
    if not bak:
        out, _ = run(client, f"ls -t {REMOTE_API}.bak.* 2>/dev/null | head -1")
        bak = out.strip()
        if not bak:
            fail("未找到备份文件，无法自动回滚")
    run(client, f"cp {bak} {REMOTE_API}")
    ok(f"已恢复 {bak}")
    run_print(client, "sudo systemctl restart br-api", "重启 br-api")
    time.sleep(4)
    run_print(client, "systemctl is-active br-api", "服务状态")


# ============================================================
# 前端 www/ 发布
# ============================================================
def local_precheck_www():
    """本地校验待发布的前端资源。"""
    print("\n" + "=" * 60)
    print("步骤 0b：前端资源预检")
    print("=" * 60)

    if not os.path.isdir(LOCAL_WWW):
        fail(f"缺少前端目录: {LOCAL_WWW}")

    assets = collect_assets(LOCAL_WWW)
    if not assets:
        fail("www/ 下没有可同步资源")
    ok(f"www/ 共 {len(assets)} 个可同步资源"
       f"（已排除 {', '.join(sorted(NEVER_SYNC))} 与 {', '.join(sorted(SKIP_DIRS))}）")

    # index.html 必须引入 entitlement.js，否则门控不生效
    with open(os.path.join(LOCAL_WWW, "index.html"), encoding="utf-8") as fh:
        idx = fh.read()
    if "entitlement.js" not in idx:
        fail("index.html 未引入 entitlement.js，前端门控不会生效")
    ok("index.html 已引入 entitlement.js")


def bump_sw_version():
    """自增 www/sw.js 的 CACHE_VERSION。

    Service Worker 会强缓存旧资源：不升版本号，用户端会一直用旧 JS，
    新门控代码根本不会被执行（表现为"部署了但没生效"）。
    """
    sw = os.path.join(ROOT, "www", "sw.js")
    if not os.path.exists(sw):
        fail("缺少 www/sw.js")
    with open(sw, encoding="utf-8") as fh:
        src = fh.read()
    m = re.search(r"CACHE_VERSION\s*=\s*(\d+)", src)
    if not m:
        fail("sw.js 中未找到 CACHE_VERSION，无法自动升版，请手动 +1")
    old = int(m.group(1))
    new = old + 1
    src = src[:m.start(1)] + str(new) + src[m.end(1):]
    with open(sw, "w", encoding="utf-8") as fh:
        fh.write(src)
    ok(f"Service Worker 缓存版本 {old} → {new}（否则用户端仍用旧缓存）")
    return new


def _www_backup_dir(client):
    """发布前备份线上站点根资源（按本地资源清单逐项备份），返回备份目录。"""
    ts = time.strftime("%Y%m%d_%H%M%S")
    bakdir = f"/var/www/breezeradio/.entitlement_bak_{ts}"
    out, err = run(client, f"mkdir -p {bakdir} && echo OK")
    if "OK" not in out:
        fail(f"创建前端备份目录失败: {err}")

    assets = collect_assets(LOCAL_WWW)
    rels = sorted(assets)
    # 分批 cp，避免单条命令过长
    for i in range(0, len(rels), 40):
        batch = rels[i:i + 40]
        arg = " ".join("'" + r.replace("'", "'\\''") + "'" for r in batch)
        run(client, f"cd {REMOTE_STATIC} && cp --parents {arg} {bakdir}/ 2>/dev/null || true")
    ok(f"已备份线上站点根资源 → {bakdir}")
    return bakdir


def deploy_www(client):
    print("\n" + "=" * 60)
    print("步骤 6：发布前端（同步到站点根）")
    print("=" * 60)

    out, _ = run(client, f"test -d {REMOTE_STATIC} && echo YES || echo NO")
    if "YES" not in out:
        fail(f"服务器上没有 {REMOTE_STATIC}，请确认前端部署路径")
    ok(f"远端站点根存在: {REMOTE_STATIC}")

    bump_sw_version()
    _www_backup_dir(client)

    # 复用项目公共实现：MD5 增量、排除 app-version.json / vendor_v2 / learn、
    # 上传后校验远端 size、只增不删、幂等
    sftp = client.open_sftp()
    try:
        n = sync_root_assets(client, sftp, LOCAL_WWW, REMOTE_STATIC)
    finally:
        sftp.close()
    ok(f"站点根同步完成（本次补传 {n} 个文件）")

    # 校验：entitlement.js 必须在线上可见
    out, _ = run(client, f"test -s {REMOTE_STATIC}/entitlement.js && echo YES || echo NO")
    if "YES" not in out:
        fail("entitlement.js 未成功上传到线上站点根")
    ok("线上 entitlement.js 校验通过")

    print("\n  ⚠️  本次只同步了「站点根静态资源」，影响范围：")
    print("     · Web / PWA / iOS：立即生效（iOS 无原生热更，只能靠站点根 + Service Worker）")
    print("     · Android 原生壳：需 OTA 热更包才生效，请另行执行：")
    print("         python3 scripts/bump_version.py        # 升 versionCode（老设备才认）")
    print("         python3 scripts/hot_update_only.py     # 打 zip + 同步站点根 + 更新清单")
    print("     本脚本不触碰 app-version.json（由上面两个脚本维护）。")


def rollback_www(client):
    """回滚前端到最近一次备份（从备份目录覆盖回站点根）。"""
    print("\n" + "=" * 60)
    print("回滚前端（站点根）")
    print("=" * 60)
    out, _ = run(client, "ls -dt /var/www/breezeradio/.entitlement_bak_* 2>/dev/null | head -1")
    bakdir = out.strip()
    if not bakdir:
        print("⚠️  未找到前端备份目录，跳过前端回滚（文件保持当前状态）")
        return
    run(client, f"cd {bakdir} && cp -r --parents . {REMOTE_STATIC}/ 2>/dev/null || "
                f"cp -rf {bakdir}/. {REMOTE_STATIC}/")
    ok(f"已从 {bakdir} 恢复站点根资源")
    print("  提示：sw.js 会恢复为旧版本号；若本地 sw.js 已自增，可手动改回。")


# ============================================================
# 环境变量提醒
# ============================================================
def check_secret(client):
    print("\n" + "=" * 60)
    print("步骤 6：检查 Apple 共享密钥")
    print("=" * 60)
    out, _ = run(client, "grep -c BR_APPLE_SHARED_SECRET /home/ubuntu/.env "
                         "/etc/systemd/system/br-api.service 2>/dev/null | grep -v ':0' || echo NONE")
    if "NONE" in out or not out.strip():
        print("⚠️  未检测到 BR_APPLE_SHARED_SECRET。")
        print("    自动续订订阅校验需要它，否则购买无法发放权益。")
        print(f"    配置方式: echo 'BR_APPLE_SHARED_SECRET=<密钥>' >> {API_HOME}/.env")
        print("    然后: sudo systemctl restart br-api")
    else:
        ok("BR_APPLE_SHARED_SECRET 已配置")


def check_gate_switch(client):
    """提示门控总开关状态 —— 防止在用户还无法购买时就锁死功能。"""
    print("\n" + "=" * 60)
    print("步骤 7：门控总开关")
    print("=" * 60)
    out, _ = run(client, "grep -h '^BR_VIP_GATE_ENABLED' /home/ubuntu/.env 2>/dev/null | tail -1 || echo NONE")
    line = (out or "").strip()
    if not line or line == "NONE":
        print("ℹ️  BR_VIP_GATE_ENABLED 未设置 → 默认【关闭】")
        print("    本次部署不会改变任何用户可见行为（安全）")
    elif re.search(r"=(1|true|yes|on)\s*$", line, re.I):
        print("⚠️  门控【已开启】：非会员（iOS/Web）会立即被限量/拦截")
        print("    请确认订阅商品与客户端购买流程都已就绪")
    else:
        print("ℹ️  门控当前【关闭】（安全状态）")
    print("    开启方式: echo 'BR_VIP_GATE_ENABLED=1' >> /home/ubuntu/.env"
          " && sudo systemctl restart br-api")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    action = sys.argv[1]

    if action == "check":
        local_precheck()
        local_precheck_www()
        print("\n（远端预检需要连接，check 模式到此为止）")
        print("确认无误后执行: python3 scripts/deploy_entitlement.py deploy")
        return

    if action not in ("deploy", "rollback", "www"):
        print(__doc__)
        sys.exit(1)

    no_www = "--no-www" in sys.argv

    # ---------- 只发布前端 ----------
    if action == "www":
        local_precheck_www()
        client = get_ssh_client()
        try:
            deploy_www(client)
            print("\n🎉 前端发布完成")
        finally:
            client.close()
        return

    local_precheck()
    if not no_www:
        local_precheck_www()

    client = get_ssh_client()
    try:
        if action == "rollback":
            rollback(client)
            rollback_www(client)
            return

        bak = remote_precheck(client)

        print("\n" + "=" * 60)
        print("上传 entitlement.py + 迁移 SQL")
        print("=" * 60)
        upload(client, LOCAL_ENT, REMOTE_ENT, "权益模块")
        upload(client, LOCAL_SQL, REMOTE_SQL, "建表脚本")

        verify_import(client)     # ← 关键保护：失败即中止，api_server.py 不动
        migrate(client)
        deploy_api(client, bak)

        # 后端就绪后再发前端：前端依赖 /api/v2/me/entitlement
        if not no_www:
            deploy_www(client)
        else:
            info("已指定 --no-www，跳过前端发布")

        check_secret(client)
        check_gate_switch(client)

        print("\n" + "=" * 60)
        print("🎉 部署完成")
        print("=" * 60)
        print(f"  回滚命令: python3 {os.path.relpath(__file__, ROOT)} rollback")
        print(f"  后端备份: {bak}")
        if no_www:
            print("  ⚠️ 本次未发布前端，请稍后执行: ... deploy www")
    finally:
        client.close()


if __name__ == "__main__":
    main()
