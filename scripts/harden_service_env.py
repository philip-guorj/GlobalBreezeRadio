#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 systemd unit 的凭据来源统一到受权限保护的 .env（EnvironmentFile=）。

用法:
    python scripts/harden_service_env.py <service> [--env-file PATH] [--no-restart] [--dry-run]

示例:
    python scripts/harden_service_env.py br-admin
    python scripts/harden_service_env.py br-auth --env-file /home/ubuntu/.env
    python scripts/harden_service_env.py br-auth --dry-run

行为（三种 unit 形态，全部幂等）:
    1) 有内联 `Environment=` → 迁移到 .env（已有键被内联值覆盖，保证生效值不变），
       unit 改写为单行 EnvironmentFile=。
    2) 已有 `EnvironmentFile=` → ALREADY_HARDENED，跳过。
    3) **两者都没有** → 仅插入一行 `EnvironmentFile=<path>` 到 [Service] 段首，
       不创建/不改写 .env（.env 不存在则报 ENVFILE_MISSING 退出）。
       ← 这是 2026-12-06 补上的分支：旧版对形态 3 误判为「已加固」而静默跳过，
         导致 br-auth 事实上从未加载 .env，DB 密码轮换后登录 500。

    - 改 unit 前自动备份为 <unit>.bak_<时间戳>。
    - 迁移时写入的 .env 权限 600，属主为服务运行用户（unit 的 User=）。
      注意：.env 中的注释行与空行在合并时**不被保留**（本项目 .env 为纯 k=v，无注释）。
    - 同名 key 冲突时按 unit 行序判定哪侧生效（EnvironmentFile= 在最后一个
      Environment= 之后则 .env 生效），保留生效侧的值，保证迁移前后行为不变。
    - unit 权限归一为 644 root（systemd 惯例；旧版为 600）。
    - 改完 daemon-reload + restart 生效；--dry-run 只打印计划不落盘。
    - 不触碰任何业务逻辑；仅调整凭据来源与引用方式。

依赖: scripts/ssh_client.py（读取 .env 中的 BR_SSH_* 凭据）
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run


def parse_args(argv):
    if not argv:
        print(__doc__)
        sys.exit(2)
    service = argv[0]
    env_file = None
    no_restart = False
    dry_run = False
    i = 1
    while i < len(argv):
        a = argv[i]
        if a == "--env-file":
            if i + 1 >= len(argv):
                print("--env-file 需要一个路径参数")
                sys.exit(2)
            env_file = argv[i + 1]
            i += 2
        elif a == "--no-restart":
            no_restart = True
            i += 1
        elif a == "--dry-run":
            dry_run = True
            i += 1
        else:
            print("未知参数:", a)
            sys.exit(2)
    return service, env_file, no_restart, dry_run


# 远端执行体：判定 unit 形态并归一到 EnvironmentFile=。
# 用 __UNIT__ / __ENV__ / __DRY__ 占位，本地仅做字符串替换（不使用 %/format，避免与远端 % 冲突）。
# 退出码约定：0=已处理/已加固 3=无 [Service] 段 4=.env 不存在
REMOTE_TMPL = r'''
import os, shutil, sys, time, pwd, grp
UNIT = "__UNIT__"
ENVF = "__ENV__"
DRY = ("__DRY__" == "1")
TS = time.strftime("%Y%m%d%H%M%S")

with open(UNIT) as f:
    lines = f.read().splitlines()

env_inline = [l for l in lines if l.startswith("Environment=")]
has_envfile = any(l.startswith("EnvironmentFile=") for l in lines)

def service_block(ls):
    start = None
    for i, l in enumerate(ls):
        if l.strip() == "[Service]":
            start = i
            break
    if start is None:
        return None
    end = len(ls)
    for j in range(start + 1, len(ls)):
        s = ls[j].strip()
        if s.startswith("[") and s.endswith("]"):
            end = j
            break
    return (start, end)

# 形态 2：已引用 EnvironmentFile 且无内联明文 → 幂等跳过
#          但若同一条 EnvironmentFile= 重复出现（例如旧版脚本插入时未去重），
#          先去重再跳过，避免 systemd 重复读取同一文件。
if has_envfile and not env_inline:
    efs = [l.split("=", 1)[1].strip() for l in lines if l.startswith("EnvironmentFile=")]
    if len(efs) != len(set(efs)):
        seen = set()
        dedup = []
        for l in lines:
            if l.startswith("EnvironmentFile="):
                p = l.split("=", 1)[1].strip()
                if p in seen:
                    continue
                seen.add(p)
            dedup.append(l)
        if not DRY:
            shutil.copy(UNIT, UNIT + ".bak_" + TS)
            with open(UNIT, "w") as f:
                f.write("\n".join(dedup) + "\n")
            os.chmod(UNIT, 0o644)
            os.chown(UNIT, 0, 0)
        print("DEDUP_ENVFILE:%s->%s" % (len(efs), len(set(efs))))
        raise SystemExit(0)
    print("ALREADY_HARDENED")
    raise SystemExit(0)

blk = service_block(lines)
if blk is None:
    print("NO_SERVICE_SECTION")
    raise SystemExit(3)

mode = ""
keys = 0

if not env_inline:
    # 形态 3：既无内联 Environment= 也无 EnvironmentFile=（2026-12-06 补的分支）
    # 只插入引用，不创建/不改写 .env —— 内容属于运维职责，脚本不猜。
    if not os.path.exists(ENVF):
        print("ENVFILE_MISSING:" + ENVF)
        raise SystemExit(4)
    start, _end = blk
    new = lines[:start + 1] + ["EnvironmentFile=" + ENVF] + lines[start + 1:]
    mode = "LINK"
else:
    # 形态 1：迁移内联明文到 .env
    pairs = []
    for l in env_inline:
        body = l[len("Environment="):]
        if body.startswith("-"):
            body = body[1:]   # EnvironmentFile 不支持 "-" 可选前缀，迁移时去除
        pairs.append(body)
    # 已有 EnvironmentFile= 又内联明文：若目标 .env 不存在，默认路径会另建一份，
    # 形成双文件叠加、凭据散落两处。写盘前拒绝（exit 6），让调用方用 --env-file 显式指定。
    existing = [l for l in lines if l.startswith("EnvironmentFile=")]
    if existing and not os.path.exists(ENVF):
        sys.stderr.write("WARN_MULTI_ENVFILE:%s\n" % existing[0].split("=", 1)[1].strip())
        raise SystemExit(6)

    # 判定「同名 key 冲突时谁生效」：systemd 按出现顺序处理，后出现的覆盖先出现的。
    #   EnvironmentFile= 在最后一个 Environment= 之后 → .env 生效 → 冲突保留 .env 值
    #   否则 → 内联生效 → 冲突保留内联值
    # 2026-12-06 br-api 实锤：Environment=8 行在前、EnvironmentFile= 在后，
    # 进程里 BR_AI_DEEPSEEK_MODEL 取的是 .env 的 deepseek-flash 而非内联 deepseek-chat。
    last_inline_idx = max(i for i, l in enumerate(lines) if l.startswith("Environment="))
    envfile_idx = min(i for i, l in enumerate(lines) if l.startswith("EnvironmentFile=")) if existing else None
    envfile_wins = envfile_idx is not None and envfile_idx > last_inline_idx

    # 已有 EnvironmentFile= 指向**同一个** ENVF 时，只删内联行、不再插入，
    # 否则会留下两条一样的 EnvironmentFile=（systemd 会重复读，行为不变但属脏配置）。
    existing_paths = [l.split("=", 1)[1].strip() for l in existing]
    already_links_target = ENVF in existing_paths
    if existing_paths and not already_links_target:
        sys.stderr.write("WARN_EXTRA_ENVFILE:%s\n" % ",".join(existing_paths))

    new = []
    ins = False
    for l in lines:
        if l.startswith("Environment="):
            if not ins:
                if not already_links_target:
                    new.append("EnvironmentFile=" + ENVF)
                ins = True
            continue
        new.append(l)
    mode = "MIGRATE"
    keys = len(pairs)

# 预演合并结果（MIGRATE 时），用于 --dry-run 报告冲突与新增键，不落盘。
lines_out = None
add_keys = []
conflicts = []
if mode == "MIGRATE":
    merged = {}
    order = []
    if os.path.exists(ENVF):
        with open(ENVF) as f:
            for ln in f.read().splitlines():
                s = ln.strip()
                if "=" in s and not s.startswith("#"):
                    k = s.split("=", 1)[0]
                    merged[k] = s
                    order.append(k)
    for p in pairs:
        k = p.split("=", 1)[0]
        v = p.split("=", 1)[1].strip()
        if k in merged:
            cur = merged[k].split("=", 1)[1].strip().strip("'\"")
            if cur != v:
                if envfile_wins:
                    conflicts.append((k, "keep_env"))
                    continue          # 保留 .env（它才是当前生效值）
                else:
                    conflicts.append((k, "keep_unit"))
            merged[k] = p
        else:
            merged[k] = p
            order.append(k)
            add_keys.append(k)
    lines_out = [merged[k] for k in order]

if DRY:
    print("DRY_RUN mode=%s env=%s lines_added=1" % (mode, ENVF))
    if mode == "MIGRATE":
        for k in add_keys:
            sys.stderr.write("PLAN_ADD:%s\n" % k)
        for k, act in conflicts:
            sys.stderr.write("PLAN_CONFLICT:%s:%s\n" % (k, act))
    raise SystemExit(0)

shutil.copy(UNIT, UNIT + ".bak_" + TS)

if mode == "MIGRATE":
    for k in add_keys:
        sys.stderr.write("ADDED:%s\n" % k)
    for k, act in conflicts:
        sys.stderr.write(("CONFLICT_KEEP_ENV:" if act == "keep_env" else "CONFLICT_KEEP_UNIT:") + k + "\n")
    with open(ENVF, "w") as f:
        f.write("\n".join(lines_out) + "\n")
    os.chmod(ENVF, 0o600)
    user = "ubuntu"
    for l in lines:
        if l.startswith("User="):
            user = l.split("=", 1)[1].strip()
    try:
        uid = pwd.getpwnam(user).pw_uid
        gid = grp.getgrnam(user).gr_gid
    except Exception:
        uid = gid = 0
    os.chown(ENVF, uid, gid)

with open(UNIT, "w") as f:
    f.write("\n".join(new) + "\n")
os.chmod(UNIT, 0o644)
os.chown(UNIT, 0, 0)
print("OK mode=%s keys=%d env=%s backup=%s.bak_%s" % (mode, keys, ENVF, UNIT, TS))
'''


def main():
    service, env_file, no_restart, dry_run = parse_args(sys.argv[1:])
    if env_file is None:
        env_file = "/etc/systemd/system/%s.env" % service

    c = get_ssh_client()

    # 1) 定位 unit 文件（unit 权限为 600 root，需用 sudo 读取）
    out, err = run(c, "sudo -n systemctl cat %s.service 2>&1 | head -1" % service, timeout=30)
    unit_path = None
    for tok in out.split():
        t = tok.lstrip("#").strip()
        if t.startswith("/") and t.endswith(".service"):
            unit_path = t
            break
    if not unit_path:
        print("❌ 找不到 %s.service（systemctl cat 首行：%s）" % (service, out))
        c.close()
        sys.exit(1)
    print("unit:", unit_path)

    # 2) 远端执行（形态判定 + 归一）
    remote = (REMOTE_TMPL.replace("__UNIT__", unit_path)
              .replace("__ENV__", env_file)
              .replace("__DRY__", "1" if dry_run else "0"))
    sftp = c.open_sftp()
    with sftp.open("/var/tmp/harden_unit.py", "w") as f:
        f.write(remote)
    sftp.close()

    out, err = run(c, "sudo -n python3 /var/tmp/harden_unit.py", timeout=60)
    out = (out or "").strip()
    print("plan:", out, ("| err: " + err.strip()) if err and err.strip() else "")
    run(c, "rm -f /var/tmp/harden_unit.py")

    if err and "WARN_MULTI_ENVFILE:" in err:
        existing = err.split("WARN_MULTI_ENVFILE:", 1)[1].splitlines()[0].strip()
        print("⚠️ 该 unit 已有 EnvironmentFile=%s，又含内联 Environment=。" % existing)
        print("   若用默认路径 %s 会另建一份，形成双文件叠加。" % env_file)
        print("   建议改用：--env-file %s" % existing)
        if dry_run:
            print("（--dry-run：未落盘、未重启）")
            c.close()
            return
        print("   已在写盘前中止，未做任何改动。")
        c.close()
        sys.exit(6)

    # 冲突/新增键明细（远端写 stderr）。顺序敏感：先判 dry-run 再判落盘结果。
    for ln in (err or "").splitlines():
        ln = ln.strip()
        for tag, label in (("PLAN_ADD:", "将新增"), ("ADDED:", "已新增"),
                           ("PLAN_CONFLICT:", "冲突"), ("CONFLICT_KEEP_ENV:", "冲突→保留.env"),
                           ("CONFLICT_KEEP_UNIT:", "冲突→保留内联")):
            if ln.startswith(tag):
                rest = ln[len(tag):]
                if tag == "PLAN_CONFLICT:":
                    k, act = rest.rsplit(":", 1)
                    print("  %s %s（%s）" % (label, k,
                          "以 .env 为准，内联值被丢弃" if act == "keep_env" else "以内联为准，覆盖 .env"))
                else:
                    print("  %s %s" % (label, rest))

    if out.startswith("ENVFILE_MISSING"):
        print("❌ 该 unit 既无内联 Environment= 也无 EnvironmentFile=，且目标 .env 不存在：")
        print("   %s" % out.split(":", 1)[-1])
        print("   → 请先创建该 .env（或用 --env-file 指向已有的），再重跑。")
        c.close()
        sys.exit(4)
    if out.startswith("NO_SERVICE_SECTION"):
        print("❌ 该 unit 没有 [Service] 段，无法插入 EnvironmentFile=，需人工判断。")
        c.close()
        sys.exit(3)
    if out.startswith("ALREADY_HARDENED"):
        print("→ 已使用 EnvironmentFile=，无需改动（幂等跳过）。")
        c.close()
        return
    if out.startswith("DEDUP_ENVFILE:"):
        print("→ 清理重复的 EnvironmentFile=：%s" % out.split(":", 1)[1])
        if dry_run:
            print("（--dry-run：未落盘、未重启）")
            c.close()
            return
        out2, err2 = run(c, "sudo -n systemctl daemon-reload && sudo -n systemctl restart %s" % service, timeout=60)
        print("reload/restart:", "ok" if not err2 else err2)
        time.sleep(3)
        print("is-active:", run(c, "systemctl is-active %s" % service, timeout=30)[0].strip())
        c.close()
        return

    changed = out.startswith("OK")
    if dry_run:
        print("（--dry-run：未落盘、未重启）")
        c.close()
        return
    if not changed:
        print("⚠️ 未识别的返回：%s（未做任何改动）" % out)
        c.close()
        sys.exit(5)

    if no_restart:
        print("（--no-restart：跳过 daemon-reload / restart，请自行重载）")
        c.close()
        return

    # 3) 重载并重启
    out, err = run(c, "sudo -n systemctl daemon-reload && sudo -n systemctl restart %s" % service, timeout=60)
    print("reload/restart:", "ok" if not err else err)

    time.sleep(4)
    print("is-active:", run(c, "systemctl is-active %s" % service, timeout=30)[0])

    # 4) 验证：进程环境、权限、unit 无残留明文
    pid, _ = run(c, "sudo -n systemctl show %s -p MainPID --value" % service, timeout=30)
    pid = pid.strip()
    if pid.isdigit() and int(pid) > 0:
        out, _ = run(c, "tr '\\0' '\\n' < /proc/%s/environ 2>/dev/null | grep -c '^BR_'" % pid, timeout=30)
        print("BR_ env count in process:", out)
    else:
        print("⚠️ 未取到 MainPID，跳过进程环境检查")

    out, _ = run(c, "sudo -n ls -l %s %s" % (env_file, unit_path), timeout=30)
    print(out)
    out, _ = run(c, "sudo -n grep -nE 'PASSWORD|API_KEY|SECRET' %s || echo NONE" % unit_path, timeout=30)
    print("unit inline secret check:", out)

    out, _ = run(c, "sudo -n journalctl -u %s --no-pager -n 6 --since '2 min ago' 2>&1 | grep -iE 'Error|Traceback|FAILED' | head" % service, timeout=30)
    print("journal errors:", out if out else "none")

    c.close()
    print("\n[DONE] 如环境值有变动（如轮换了密钥），只需改 .env 后 `sudo systemctl restart %s`。" % service)


if __name__ == "__main__":
    main()
