#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""release_api_prod.py — 生产后端最小发放（api_server.py + recommendation.py）

背景（2026-12-05）：
    热度口径拆分（clickcount / local_clicks / heat）已迁移到共用库 radiobreeze，
    生产 br-api 仍跑旧代码读 clickcount，导致线上热度只显示外部基线
    （凤凰卫视资讯台一度显示 0）。本脚本把新后端推上去并重启。

为什么不用 scripts/deploy_api.py：
    它的 deploy() 会清 static、pip install、改 systemd、重生成 top100，副作用大。
    这里只做：备份 → SFTP 上传 → md5 校验 → 远端 py_compile → 重启 → 验证，
    任一步失败自动回滚到备份。

用法：
    python3 scripts/release_api_prod.py            # 执行发放
    python3 scripts/release_api_prod.py --dry-run  # 只校验不上传
"""
import argparse
import hashlib
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from dotenv import load_dotenv  # noqa: E402

load_dotenv(os.path.join(ROOT, ".env"))

from scripts.ssh_client import get_ssh_client, run  # noqa: E402

REMOTE_DIR = "/home/ubuntu"
FILES = ["api_server.py", "recommendation.py"]
SERVICE = "br-api"


def md5_local(path):
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    stamp = time.strftime("%Y%m%d_%H%M%S")
    client = get_ssh_client()
    try:
        # ---------- 1. 备份 ----------
        print("=" * 70)
        print("1/6 备份生产后端")
        print("=" * 70)
        for f in FILES:
            out, err = run(client, f"cp -p {REMOTE_DIR}/{f} {REMOTE_DIR}/{f}.bak_{stamp} && echo OK || echo FAIL")
            print(f"  {f}: {out.strip() or err.strip()}")

        # ---------- 2. 上传 ----------
        print("\n" + "=" * 70)
        print("2/6 SFTP 上传")
        print("=" * 70)
        sftp = client.open_sftp()
        try:
            for f in FILES:
                local = os.path.join(ROOT, "server", f)
                if args.dry_run:
                    print(f"  [dry-run] {f} 跳过上传（本地 md5={md5_local(local)[:12]}…）")
                    continue
                sftp.put(local, f"{REMOTE_DIR}/{f}")
                print(f"  ✅ 上传 {f} ({os.path.getsize(local)} B)")
        finally:
            sftp.close()

        if args.dry_run:
            print("\n[dry-run] 结束，未改动远端")
            return 0

        # ---------- 3. md5 校验 ----------
        print("\n" + "=" * 70)
        print("3/6 md5 校验")
        print("=" * 70)
        mismatch = []
        for f in FILES:
            want = md5_local(os.path.join(ROOT, "server", f))
            out, _ = run(client, f"md5sum {REMOTE_DIR}/{f} | awk '{{print $1}}'")
            got = out.strip()
            ok = (got == want)
            print(f"  {f}: 本地={want[:12]}… 远端={got[:12]}… {'✅' if ok else '❌'}")
            if not ok:
                mismatch.append(f)
        if mismatch:
            print(f"❌ md5 不一致: {mismatch}，回滚")
            _rollback(client, stamp)
            return 1

        # ---------- 4. 语法校验 ----------
        print("\n" + "=" * 70)
        print("4/6 远端 py_compile")
        print("=" * 70)
        out, err = run(client, f"cd {REMOTE_DIR} && /usr/bin/python3 -m py_compile {' '.join(FILES)} && echo COMPILE_OK")
        if "COMPILE_OK" not in out:
            print(f"❌ 语法错误: {(out + err)[:500]}")
            _rollback(client, stamp)
            return 1
        print("  ✅ 语法通过")

        # ---------- 5. 重启 ----------
        print("\n" + "=" * 70)
        print("5/6 重启 br-api")
        print("=" * 70)
        out, err = run(client, f"sudo systemctl restart {SERVICE} && sleep 4 && systemctl is-active {SERVICE}", timeout=120)
        status = out.strip().splitlines()[-1] if out.strip() else ""
        print(f"  服务状态: {status}")
        if status != "active":
            print(f"❌ 服务未起，回滚。日志: {err[:300]}")
            _rollback(client, stamp)
            return 1
        print("  ✅ br-api active")

        # ---------- 6. 健康检查 ----------
        print("\n" + "=" * 70)
        print("6/6 健康检查")
        print("=" * 70)
        out, err = run(
            client,
            "curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "
            "'http://127.0.0.1:8100/api/v1/stations/top?limit=3'",
            timeout=60,
        )
        code = out.strip()[-3:]
        print(f"  /api/v1/stations/top -> HTTP {code}")
        if code != "200":
            print(f"❌ 健康检查失败，回滚。{err[:200]}")
            _rollback(client, stamp)
            return 1

        print("\n" + "=" * 70)
        print(f"✅ 发放完成（备份后缀 .bak_{stamp}）")
        print("=" * 70)
        return 0
    finally:
        client.close()


def _rollback(client, stamp):
    print("\n" + "!" * 70)
    print("开始回滚")
    print("!" * 70)
    for f in FILES:
        out, err = run(client, f"cp -p {REMOTE_DIR}/{f}.bak_{stamp} {REMOTE_DIR}/{f} && echo RESTORED")
        print(f"  {f}: {out.strip() or err.strip()}")
    out, _ = run(client, f"sudo systemctl restart {SERVICE} && sleep 3 && systemctl is-active {SERVICE}", timeout=120)
    print(f"  服务状态: {out.strip().splitlines()[-1] if out.strip() else '?'}")


if __name__ == "__main__":
    sys.exit(main())
