#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一次性回填 vip_orders：把历史 Apple IAP / 微信充值 / 邀请码兑换 灌入统一流水表。

幂等：按 order_no 去重（已存在则跳过）。
用法:
  python3 backfill_vip_orders.py --dry-run   # 只统计不写入
  python3 backfill_vip_orders.py              # 真实写入
"""
import argparse
import sys
from datetime import datetime, timezone

try:
    from db_config import get_conn
except Exception as exc:  # noqa: BLE001
    print("❌ 无法导入 db_config: %s" % exc)
    sys.exit(1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true", help="只统计不写入")
    args = p.parse_args()
    conn = get_conn()
    stats = {"iap": 0, "wechat": 0, "invite": 0, "skip": 0}
    try:
        with conn.cursor() as cur:
            # 1) Apple IAP 交易
            cur.execute(
                "SELECT user_id, platform, transaction_id, product_id, purchase_date, expires_date "
                "FROM iap_transactions WHERE user_id IS NOT NULL AND transaction_id IS NOT NULL"
            )
            for r in cur.fetchall():
                uid, plat, txn, pid, pdate, edate = r
                order_no = "iap:" + str(txn)
                days = None
                if pdate and edate:
                    days = max(1, (edate - pdate).days)
                cur.execute("SELECT 1 FROM vip_orders WHERE order_no=%s", (order_no,))
                if cur.fetchone():
                    stats["skip"] += 1
                    continue
                if args.dry_run:
                    stats["iap"] += 1
                    continue
                cur.execute(
                    "INSERT INTO vip_orders (user_id, channel, platform, order_no, product_id, vip_days, vip_expires_at, status, created_at) "
                    "VALUES (%s,'apple_iap',%s,%s,%s,%s,%s,'success',%s)",
                    (uid, plat, order_no, pid, days, edate, pdate or datetime.now(timezone.utc)),
                )
                stats["iap"] += 1

            # 2) 微信充值凭证（仅已审核通过的）
            cur.execute(
                "SELECT user_id, transfer_no, amount, vip_expires_at, created_at "
                "FROM vip_payment_proofs WHERE status='verified' AND transfer_no IS NOT NULL"
            )
            for r in cur.fetchall():
                uid, tno, amt, vexp, created = r
                order_no = "wechat:" + str(tno)
                days = None
                if vexp and created:
                    days = max(1, (vexp - created).days)
                cur.execute("SELECT 1 FROM vip_orders WHERE order_no=%s", (order_no,))
                if cur.fetchone():
                    stats["skip"] += 1
                    continue
                if args.dry_run:
                    stats["wechat"] += 1
                    continue
                cur.execute(
                    "INSERT INTO vip_orders (user_id, channel, platform, order_no, amount, vip_days, vip_expires_at, status, created_at) "
                    "VALUES (%s,'wechat_pay','android',%s,%s,%s,%s,'success',%s)",
                    (uid, order_no, amt, days, vexp, created or datetime.now(timezone.utc)),
                )
                stats["wechat"] += 1

            # 3) 邀请码兑换（user_entitlements source='invite_code' 且带 ref_code）
            cur.execute(
                "SELECT user_id, ref_code, platform, expires_at, created_at FROM user_entitlements "
                "WHERE source='invite_code' AND ref_code IS NOT NULL"
            )
            for r in cur.fetchall():
                uid, code, plat, exp, created = r
                order_no = "invite:" + str(code)
                days = None
                if exp and created:
                    days = max(1, (exp - created).days)
                cur.execute("SELECT 1 FROM vip_orders WHERE order_no=%s", (order_no,))
                if cur.fetchone():
                    stats["skip"] += 1
                    continue
                if args.dry_run:
                    stats["invite"] += 1
                    continue
                cur.execute(
                    "INSERT INTO vip_orders (user_id, channel, platform, order_no, vip_days, vip_expires_at, status, created_at) "
                    "VALUES (%s,'invite_code',%s,%s,%s,%s,'success',%s)",
                    (uid, plat, order_no, days, exp, created or datetime.now(timezone.utc)),
                )
                stats["invite"] += 1

        if args.dry_run:
            print("[DRY-RUN] 将写入:", stats)
        else:
            conn.commit()
            print("✅ 回填完成:", stats)
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        print("❌ 回填失败: %s" % exc)
        return 1
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
