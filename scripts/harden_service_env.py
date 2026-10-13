#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""将 systemd unit 中的内联明文凭据迁移到受权限保护的 .env（EnvironmentFile=）。

用法:
    python scripts/harden_service_env.py <service> [--env-file PATH] [--no-restart]

示例:
    python scripts/harden_service_env.py br-admin
    python scripts/harden_service_env.py br-auth --env-file /home/ubuntu/.env

行为:
    - 仅对含内联 `Environment=`（含密码/密钥）的 unit 生效；已用 EnvironmentFile= 则幂等跳过。
    - 自动备份原 unit 为 <unit>.bak_<时间戳>。
    - 凭据写入 .env（默认 /etc/systemd/system/<service>.env），权限 600，属主为服务运行用户。
    - unit 改写为单行 EnvironmentFile= 引用；daemon-reload + restart 生效。
    - 不触碰任何业务逻辑；仅搬运凭据位置。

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
        else:
            print("未知参数:", a)
            sys.exit(2)
    return service, env_file, no_restart


# 远端执行体：从 unit 抽取内联 Environment=，写入 .env，改写 unit。
# 用 __UNIT__ / __ENV__ 占位，本地仅做字符串替换（不使用 %/format，避免与远端 % 冲突）。
REMOTE_TMPL = r'''
import os, shutil, time, pwd, grp
UNIT = "__UNIT__"
ENVF = "__ENV__"
TS = time.strftime("%Y%m%d%H%M%S")
with open(UNIT) as f:
    lines = f.read().splitlines()
env_lines = [l for l in lines if l.startswith("Environment=")]
if not env_lines:
    print("ALREADY_HARDENED")
    raise SystemExit(0)
pairs = []
for l in env_lines:
    body = l[len("Environment="):]
    if body.startswith("-"):
        body = body[1:]   # EnvironmentFile 不支持 "-" 可选前缀，迁移时去除
    pairs.append(body)
shutil.copy(UNIT, UNIT + ".bak_" + TS)
# 合并：以既有 .env 为基础，内联值覆盖（保证迁移后生效值不变）
merged = {}
if os.path.exists(ENVF):
    with open(ENVF) as f:
        for ln in f.read().splitlines():
            s = ln.strip()
            if "=" in s and not s.startswith("#"):
                merged[s.split("=", 1)[0]] = s
for p in pairs:
    merged[p.split("=", 1)[0]] = p
with open(ENVF, "w") as f:
    f.write("\n".join(merged.values()) + "\n")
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
new = []
ins = False
for l in lines:
    if l.startswith("Environment="):
        if not ins:
            new.append("EnvironmentFile=" + ENVF)
            ins = True
        continue
    new.append(l)
with open(UNIT, "w") as f:
    f.write("\n".join(new) + "\n")
os.chmod(UNIT, 0o600)
os.chown(UNIT, 0, 0)
print("OK keys=%d env=%s backup=%s.bak_%s" % (len(pairs), ENVF, UNIT, TS))
'''


def main():
    service, env_file, no_restart = parse_args(sys.argv[1:])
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

    # 2) 远端执行迁移
    remote = REMOTE_TMPL.replace("__UNIT__", unit_path).replace("__ENV__", env_file)
    sftp = c.open_sftp()
    with sftp.open("/var/tmp/harden_unit.py", "w") as f:
        f.write(remote)
    sftp.close()

    out, err = run(c, "sudo -n python3 /var/tmp/harden_unit.py", timeout=60)
    print("migrate:", out, ("| err: " + err) if err else "")
    run(c, "rm -f /var/tmp/harden_unit.py")

    changed = out.strip().startswith("OK")
    if not changed:
        print("→ 该服务已使用 EnvironmentFile，无需迁移。")
        c.close()
        return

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
