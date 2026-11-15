#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
闲鱼批量开号 —— 生成「用户名,邮箱,到期日」CSV（对齐闲鱼虚拟商品自动发货导入）

账号体系（br-auth 邮箱直登制，无密码）：
  - 用户名/昵称 = 随机英文词库两词 + 2 位数字（如 sunnyvoyager37），全 ASCII，
    满足「邮箱 = 昵称@globalbreezeradio.com」严格成立（登录框 type=email 拒收中文邮箱）
  - 预创建 users 行（token 用随机串占位且已过期，买家首次邮箱登录即走已有用户分支覆盖 token）
  - VIP 挂 user_entitlements（source='manual', platform='web', 绑 user_id），
    邮箱被撞号也不影响权益归属；同时对账一行 vip_orders（channel='manual'）

用法（仓库根目录）：
  python3 scripts/xianyu_batch_open.py --dry-run 5            本地预览 CSV，不连服务器不写库
  python3 scripts/xianyu_batch_open.py --check                只读诊断：远端表结构 / 占位账号数量
  python3 scripts/xianyu_batch_open.py --run 20 --days 365    生产写入（需用户明确指令！）
      --days N        VIP 天数，0 = 永久；--run 时必填
      --domain  ...   邮箱域名，默认 globalbreezeradio.com
      --out     ...   本地 CSV 输出路径，默认 xianyu/batch-<时间戳>.csv
      --no-header     CSV 不带表头行（默认带）
      --syspath ...   远端 sys.path 追加（dev 沙箱传 /home/ubuntu/dev；默认 /home/ubuntu）

CSV 列：用户名,邮箱,到期日（到期日 ISO 日期或「永久」）
"""

import argparse
import os
import random
import re
import secrets
import shlex
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone

try:
    _SELF = __file__                      # python3 -c 远端执行时无 __file__
except NameError:
    _SELF = ""
_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(_SELF))) if _SELF else ""
if _ROOT and _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

# 昵称词库（全 ASCII 小写：adj + noun + 2 位数字，组合 ~7.8 万，够 500/批）
_ADJ = (
    "breeze sunny cloudy misty foggy frosty stormy rainy windy aurora lunar solar "
    "stellar cosmic velvet amber ivory jade cobalt crimson golden silver quiet gentle "
    "mellow drifting midnight serene crystal meadow ember coral azure"
).split()
_NOUN = (
    "wave radio signal antenna echo melody chorus sonata harbor drifter nomad compass "
    "lantern voyager wanderer mariner skylark sparrow phoenix finch tide monsoon zephyr "
    "mist reverie serenade whisper beacon meridian"
).split()

MAX_BATCH = 500


def _new_nickname(domain: str, used_nicks: set, used_emails: set):
    """生成一个不重复的 昵称/邮箱；used_emails 用于避开库/批次里已有邮箱。"""
    for _ in range(200):
        nick = "%s%s%02d" % (random.choice(_ADJ), random.choice(_NOUN), random.randint(0, 99))
        email = "%s@%s" % (nick, domain)
        if nick not in used_nicks and email not in used_emails:
            used_nicks.add(nick)
            used_emails.add(email)
            return nick, email
    raise RuntimeError("昵称词库耗尽：请调大随机位数或减少批量数")


def _expiry_str(days: int) -> str:
    """CSV/交付的「到期日」列取值：库存号是惰性激活，「登录起 N 天」比假日期更诚实。"""
    if days <= 0:
        return "永久"
    return "登录起%d天" % days


def build_rows(count: int, domain: str, db_emails: frozenset = frozenset()) -> list:
    """count = 生成数量；返回 [(昵称, 邮箱)]。db_emails 为库里已占用的同域邮箱。"""
    used_nicks, used_emails = set(), set(db_emails)
    return [_new_nickname(domain, used_nicks, used_emails) for _ in range(count)]


def csv_text(rows, days: int, header: bool) -> str:
    buf = []
    if header:
        buf.append("用户名,邮箱,到期日")
    exp = _expiry_str(days)
    buf.extend("%s,%s,%s" % (nick, email, exp) for nick, email in rows)
    return "\n".join(buf) + "\n"


# ============================================================
# 远端模式（脚本自体被 ssh 送到服务器执行；CSV 走 stdout，诊断走 stderr）
# ============================================================

def remote_connect(syspath: str):
    sys.path.insert(0, syspath)
    from db_config import get_conn  # 服务器本机才有 127.0.0.1:5432

    return get_conn()


def remote_inspect(args) -> int:
    """--check 只读诊断：表结构 / 行数 / 同域已占位账号数。零写入。"""
    conn = remote_connect(args.syspath)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT col, nullable FROM ("
                "  SELECT column_name AS col, is_nullable AS nullable"
                "  FROM information_schema.columns WHERE table_name='users'"
                "  ORDER BY ordinal_position) t")
            cols = "; ".join("%s(%s)" % (c, n) for c, n in cur.fetchall())
            cur.execute("SELECT COUNT(*), MAX(id) FROM users")
            n, maxid = cur.fetchone()
            cur.execute(
                "SELECT COUNT(*) FROM users WHERE email LIKE %s", ("%" + args.domain,))
            ours = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM user_entitlements WHERE source='manual'")
            manual = cur.fetchone()[0]
        sys.stderr.write(
            "[check] db=127.0.0.1:5432 radiobreeze | users 总数=%d max_id=%s\n"
            "[check] users 列: %s\n"
            "[check] 已有 *@%s 占位账号: %d | source='manual' 权益: %d 条\n"
            % (n, maxid, cols, args.domain, ours, manual))
        return 0
    finally:
        conn.close()


def remote_create(args) -> int:
    """--run 的远端执行体：事务内开号（users + user_entitlements + vip_orders），成功才输出 CSV。"""
    count = args.count or 0
    if not 1 <= count <= MAX_BATCH:
        sys.stderr.write("[err] count 必须在 1~%d\n" % MAX_BATCH)
        return 2
    if args.days is None or args.days < 0:
        sys.stderr.write("[err] 必须提供 --days（VIP 天数，0=永久）\n")
        return 2

    batch_id = time.strftime("xianyu-%Y%m%d-%H%M%S")
    uids: list = []
    expires_at = None
    # 库存号惰性激活：权益挂 xianyu_account_pending + 永久兜底（囤货多久都不掉会员），
    # 买家首次登录时由 auth_api 登录钩子转正为「登录起 N 天」。
    # vip_orders.vip_expires_at 留空，激活时回填。
    expiry_label = "永久" if args.days <= 0 else "登录起%d天" % args.days

    conn = remote_connect(args.syspath)
    try:
        with conn.cursor() as cur:
            # 库里同域已有邮箱 → 避开（跨批次防重）
            cur.execute("SELECT email FROM users WHERE email LIKE %s", ("%" + args.domain,))
            db_emails = frozenset(r[0] for r in cur.fetchall())
            rows = build_rows(count, args.domain, db_emails)

            for nick, email in rows:
                txn = "%s:%s" % (batch_id, email)
                # ① users 预创建：token 随机占位 + 已过期，买家首次邮箱登录走「已有用户」分支覆盖
                cur.execute(
                    "INSERT INTO users (name, email, device_id, token, token_exp, created_at, last_login) "
                    "VALUES (%s,%s,'',%s, NOW() - INTERVAL '1 day', NOW(), NOW()) RETURNING id",
                    (nick, email, secrets.token_hex(32)))
                uid = cur.fetchone()[0]
                uids.append(uid)
                # ② VIP 权益绑 user_id：pending 挂账，首次登录转正（source='manual' 与后台发放同构）
                cur.execute(
                    "INSERT INTO user_entitlements "
                    "  (user_id, platform, source, product_id, original_transaction_id, "
                    "   expires_at, is_active, created_at, updated_at) "
                    "VALUES (%s,'web','manual','xianyu_account_pending',%s,NULL,TRUE,NOW(),NOW())",
                    (uid, txn))
                # ③ vip_orders 对账流水（后台「充值记录」可见；vip_expires_at 激活时回填）
                cur.execute(
                    "INSERT INTO vip_orders "
                    "  (user_id, channel, platform, order_no, product_id, vip_days, "
                    "   vip_expires_at, status, operator, created_at) "
                    "VALUES (%s,'manual','web',%s,'xianyu_account',%s,NULL,'success','xianyu-batch',NOW())",
                    (uid, txn, args.days))
        conn.commit()
    except Exception:
        conn.rollback()
        sys.stderr.write("[err] 开号失败，事务已整体回滚（无半批落库）：\n%s\n"
                         % traceback.format_exc())
        return 1
    finally:
        conn.close()

    # 全部成功 → CSV 走 stdout；统计走 stderr（批次号供本地生成「逐行交付」副产物）
    sys.stderr.write(
        "[batch] %s | 新开 %d 个账号 | users.id %d~%d | 到期: %s\n"
        % (batch_id, count, min(uids), max(uids), expiry_label))
    sys.stdout.write(csv_text(rows, 0 if args.days <= 0 else args.days, True))
    return 0


# ============================================================
# 本地模式
# ============================================================

def _save_csv(text: str, out: str) -> str:
    path = out or os.path.join("xianyu", "batch-%s.csv" % time.strftime("%Y%m%d-%H%M%S"))
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def local_dry_run(args) -> int:
    rows = build_rows(args.dry_run, args.domain)
    path = _save_csv(csv_text(rows, args.days or 0, not args.no_header), args.out)
    sys.stderr.write("[dry-run] 本地预览 %d 条（未连服务器未写库）→ %s\n"
                     "[dry-run] 提示：--run 时库内同域邮箱会重新去重，实际昵称可能与预览不同\n"
                     % (args.dry_run, path))
    sys.stdout.write(csv_text(rows, args.days or 0, not args.no_header))
    return 0


def local_run(args) -> int:
    if args.run is None:
        sys.stderr.write("[err] --run 需要数量，如 --run 20\n")
        return 2
    if args.days is None or args.days < 0:
        sys.stderr.write("[err] --run 必须配 --days（VIP 天数，0=永久）\n")
        return 2
    if args.run > MAX_BATCH:
        sys.stderr.write("[err] 单次最多 %d 个\n" % MAX_BATCH)
        return 2

    with open(os.path.abspath(__file__), encoding="utf-8") as f:
        payload = f.read()
    flags = ["--__remote", "--count", str(args.run), "--days", str(args.days),
             "--domain", args.domain, "--syspath", args.syspath]

    from scripts.ssh_client import get_ssh_client, run

    client = get_ssh_client()
    try:
        cmd = "python3 -c %s %s" % (shlex.quote(payload), " ".join(shlex.quote(x) for x in flags))
        out, err = run(client, cmd, timeout=120)
    finally:
        client.close()

    for line in err.splitlines():
        if line.strip():
            sys.stderr.write(line + "\n")
    if not out.strip():
        sys.stderr.write("[err] 远端无 CSV 输出，开号失败（见上方 [err]）\n")
        return 1
    path = _save_csv(out, args.out)
    sys.stderr.write("[run] CSV 已保存 → %s（%d 行数据）\n"
                     % (path, len(out.strip().splitlines())))

    # 副产物：逐行交付格式（空格分隔，无表头）→ xianyu/交付-<批次>.txt
    m = re.search(r"\[batch\] (\S+)", err)
    if m:
        lines = [l.strip() for l in out.splitlines() if l.strip()][1:]  # 去表头
        deliver = [l.replace(",", " ") for l in lines]
        dpath = os.path.join("xianyu", "交付-%s.txt" % m.group(1))
        os.makedirs("xianyu", exist_ok=True)
        with open(dpath, "w", encoding="utf-8") as f:
            f.write("\n".join(deliver) + "\n")
        sys.stderr.write("[run] 逐行交付已保存 → %s（%d 行）\n" % (dpath, len(deliver)))
    return 0


def local_check(args) -> int:
    with open(os.path.abspath(__file__), encoding="utf-8") as f:
        payload = f.read()
    flags = ["--__inspect", "--domain", args.domain, "--syspath", args.syspath]
    from scripts.ssh_client import get_ssh_client, run

    client = get_ssh_client()
    try:
        out, err = run(client, "python3 -c %s %s" % (
            shlex.quote(payload), " ".join(shlex.quote(x) for x in flags)), timeout=60)
    finally:
        client.close()
    for line in err.splitlines():
        if line.strip():
            sys.stderr.write(line + "\n")
    if out.strip():
        sys.stdout.write(out)
    return 0


def main():
    ap = argparse.ArgumentParser(description="闲鱼批量开号（CSV：用户名,邮箱,到期日）")
    ap.add_argument("--dry-run", type=int, metavar="N", help="本地预览 N 条，不连服务器不写库")
    ap.add_argument("--check", action="store_true", help="只读诊断远端库")
    ap.add_argument("--run", type=int, metavar="N", help="生产写入！开 N 个号")
    ap.add_argument("--days", type=int, default=None, help="VIP 天数（0=永久），--run 必填")
    ap.add_argument("--domain", default="globalbreezeradio.com")
    ap.add_argument("--out", default=None)
    ap.add_argument("--no-header", action="store_true")
    ap.add_argument("--syspath", default="/home/ubuntu", help="远端 sys.path（dev 传 /home/ubuntu/dev）")
    ap.add_argument("--__remote", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--__inspect", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--count", type=int, default=None, help=argparse.SUPPRESS)
    args = ap.parse_args()

    if args.__remote:      # 远端写入模式（由 --run 经 SSH 触发）
        return remote_create(args)
    if args.__inspect:     # 远端只读模式（由 --check 经 SSH 触发）
        return remote_inspect(args)
    if args.run is not None:
        return local_run(args)
    if args.check:
        return local_check(args)
    if args.dry_run:
        return local_dry_run(args)
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
