#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""设备级权益（App Store 5.1.1(v)）逻辑自测 —— 不连数据库，全部 mock。

验证点：
  1. resolve_access：未登录 + device_id 有权益 → vip=True, device_level=True
  2. resolve_access：未登录 + 无权益 → vip=False
  3. isVip 语义等价：账号权益优先于设备权益
  4. grant_device_from_apple：收据过期 → 不发放
  5. attach_device_subscription_to_user：跨账号拒绝迁移
  6. 撤销：revoke_by_original_tx 同时撤销账号级与设备级

用法：python3 server/test_device_entitlement.py
"""
import os
import sys
import types
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PASS, FAIL = [], []


def check(name, cond, extra=""):
    (PASS if cond else FAIL).append(name)
    print(("  ✅ " if cond else "  ❌ ") + name + (("  " + str(extra)) if (extra and not cond) else ""))


# ============ 构造假 DB 层 ============
class FakeCursor:
    def __init__(self, db):
        self.db = db
        self._last = None
        self.rowcount = 0

    def execute(self, sql, params=None):
        s = " ".join(sql.split()).lower()
        self.db["log"].append((s, params))
        self.rowcount = 0
        self._last = None

        # --- device_entitlements / user_entitlements 查询 ---
        if s.startswith("select bool_or(expires_at is null)"):
            table = "device_entitlements" if "device_entitlements" in s else "user_entitlements"
            key = self.db[table]
            owner = params[0]
            live = [r for r in key.get(owner, []) if r["is_active"] and (
                r["expires_at"] is None or r["expires_at"] > datetime.now(timezone.utc))]
            if not live:
                self._last = None
            else:
                perm = any(r["expires_at"] is None for r in live)
                latest = max([r["expires_at"] for r in live if r["expires_at"]], default=None)
                self._last = (perm, latest)
            return

        if s.startswith("select max(expires_at)"):
            table = "device_entitlements" if "device_entitlements" in s else "user_entitlements"
            owner = params[0]
            live = [r for r in self.db[table].get(owner, []) if r["is_active"]]
            latest = max([r["expires_at"] for r in live if r["expires_at"]], default=None)
            self._last = (latest,)
            return

        if s.startswith("select 1 from device_entitlements"):
            owner = params[0]
            for r in self.db["device_entitlements"].get(owner, []):
                if r["is_active"] and (r["expires_at"] is None
                                       or r["expires_at"] > datetime.now(timezone.utc)):
                    self._last = (1,)
                    return
            self._last = None
            return

        if s.startswith("select 1 from user_entitlements"):
            owner = params[0]
            for r in self.db["user_entitlements"].get(owner, []):
                if r["is_active"] and (r["expires_at"] is None
                                       or r["expires_at"] > datetime.now(timezone.utc)):
                    self._last = (1,)
                    return
            self._last = None
            return

        if s.startswith("select user_id from user_entitlements") and "original_transaction_id" in s:
            tx = params[0]
            for owner, rows in self.db["user_entitlements"].items():
                for r in rows:
                    if r.get("original_transaction_id") == tx:
                        self._last = (owner,)
                        return
            self._last = None
            return

        if s.startswith("select original_transaction_id, product_id, expires_at, source, platform"):
            dev = params[0]
            rows = [r for r in self.db["device_entitlements"].get(dev, [])
                    if r["is_active"] and (r["expires_at"] is None
                                           or r["expires_at"] > datetime.now(timezone.utc))]
            self._last = [(r["original_transaction_id"], r["product_id"], r["expires_at"],
                           r["source"], r["platform"]) for r in rows]
            return

        if s.startswith("select user_id, device_id from iap_transactions"):
            tx = params[0]
            self._last = None
            for r in self.db["iap_transactions"]:
                if r["original_transaction_id"] == tx:
                    self._last = (r.get("user_id"), r.get("device_id") or "")
            return

        if s.startswith("select expires_date from iap_transactions"):
            tx = params[0]
            self._last = None
            for r in self.db["iap_transactions"]:
                if r["original_transaction_id"] == tx:
                    self._last = (r["expires_date"],)
            return

        # --- 写操作 ---
        if s.startswith("insert into device_entitlements"):
            if s.startswith("insert into device_entitlements (device_id, platform, source, product_id, original_transaction_id, expires_at, is_active"):
                if "values (%s, 'ios', 'apple_iap'" in s:
                    dev, product, tx, exp = params
                    plat, src = "ios", "apple_iap"
                else:
                    dev, plat, product, tx, exp = params
                    src = "wechat_pay"
                self._upsert("device_entitlements", dev, src, tx, product, exp, plat)
                self.rowcount = 1
            return

        if s.startswith("insert into user_entitlements"):
            if "values (%s, 'ios', 'apple_iap'" in s:
                uid, product, tx, exp = params
                plat, src = "ios", "apple_iap"
            elif "values (%s, %s, %s, %s, %s, %s, true" in s:
                uid, plat, src, product, tx, exp = params
            else:
                raise AssertionError("unexpected insert: " + s)
            self._upsert("user_entitlements", uid, src, tx, product, exp, plat)
            self.rowcount = 1
            return

        if s.startswith("insert into iap_transactions"):
            # 设备级路径：VALUES (NULL,'ios',env,transaction_id,original_tx,product,exp,raw,device,NOW())
            # 账号级路径：VALUES (uid,'ios',env,transaction_id,original_tx,product,exp,raw,device,NOW())
            vals = params
            has_uid = s.split("values", 1)[1].strip().startswith("(%s")
            base = 1 if has_uid else 0
            uid_v = vals[0] if has_uid else None
            self.db["iap_transactions"].append({
                "user_id": uid_v,
                "original_transaction_id": vals[base + 2],
                "expires_date": vals[base + 4],
                "device_id": vals[base + 6] if len(vals) > base + 6 else "",
            })
            self.rowcount = 1
            return

        if s.startswith("update device_entitlements") and "is_active = false" in s:
            tx = params[0]
            n = 0
            for rows in self.db["device_entitlements"].values():
                for r in rows:
                    if r["original_transaction_id"] == tx and r["is_active"]:
                        r["is_active"] = False
                        n += 1
            self.rowcount = n
            return

        if s.startswith("update user_entitlements") and "is_active = false" in s:
            tx = params[0]
            n = 0
            # revoke_by_original_tx: WHERE original_transaction_id=%s AND is_active=TRUE （仅 1 个参数）
            # grant_from_apple 中的换绑撤销：WHERE ... AND user_id=%s（2 个参数）
            uid_filter = params[1] if len(params) > 1 else None
            for uid, rows in self.db["user_entitlements"].items():
                if uid_filter is not None and uid != uid_filter:
                    continue
                for r in rows:
                    if r["original_transaction_id"] == tx and r["is_active"]:
                        r["is_active"] = False
                        n += 1
            self.rowcount = n
            return

        if s.startswith("update device_entitlements"):
            tx = params[-1]
            for rows in self.db["device_entitlements"].values():
                for r in rows:
                    if r["original_transaction_id"] == tx:
                        r["is_active"] = True
                        if len(params) >= 3:
                            r["expires_at"], r["product_id"] = params[0], params[1]
            self.rowcount = 1
            return

        if s.startswith("update iap_transactions"):
            return

        if s.startswith("select distinct device_id from device_entitlements"):
            tx = params[0]
            devs = [d for d, rows in self.db["device_entitlements"].items()
                    if any(r["original_transaction_id"] == tx for r in rows)]
            self._last = [(d,) for d in devs]
            return

        if s.startswith("select distinct user_id from user_entitlements"):
            tx = params[0]
            uids = [u for u, rows in self.db["user_entitlements"].items()
                    if any(r["original_transaction_id"] == tx for r in rows)]
            self._last = [(u,) for u in uids]
            return

        raise AssertionError("未处理的 SQL: " + s[:120])

    def _upsert(self, table, owner, src, tx, product, exp, plat):
        rows = self.db[table].setdefault(owner, [])
        for r in rows:
            if r["source"] == src and r["original_transaction_id"] == tx:
                r["expires_at"] = exp
                r["product_id"] = product
                r["is_active"] = True
                return
        rows.append({"source": src, "original_transaction_id": tx, "product_id": product,
                     "expires_at": exp, "is_active": True, "platform": plat})

    def fetchone(self):
        return self._last

    def fetchall(self):
        return self._last or []

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeConn:
    def __init__(self, db):
        self.db = db

    def cursor(self):
        return FakeCursor(self.db)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


DB = {
    "device_entitlements": {},
    "user_entitlements": {},
    "iap_transactions": [],
    "log": [],
}


def fake_get_conn():
    return FakeConn(DB)


# 在 import entitlement 之前 mock 掉 db_config
db_config_mod = types.ModuleType("db_config")
db_config_mod.get_conn = fake_get_conn
sys.modules["db_config"] = db_config_mod

# 本地环境可能没装 fastapi：提供最小 stub（entitlement 只用 HTTPException / Request 注解）
if "fastapi" not in sys.modules:
    try:
        import fastapi  # noqa: F401
    except ImportError:
        fastapi_mod = types.ModuleType("fastapi")

        class HTTPException(Exception):
            def __init__(self, status_code=500, detail=None):
                self.status_code = status_code
                self.detail = detail
                super().__init__(str(detail))

        class Request:  # 仅用于类型注解
            pass

        fastapi_mod.HTTPException = HTTPException
        fastapi_mod.Request = Request
        sys.modules["fastapi"] = fastapi_mod

import entitlement  # noqa: E402

entitlement.get_conn = fake_get_conn
entitlement._VIP_CACHE.clear()
entitlement._DEV_CACHE.clear()


class Req:
    def __init__(self, token="", headers=None):
        self.headers = dict(headers or {})
        if token:
            self.headers["Authorization"] = "Bearer " + token


def main():
    print("== 1) resolve_access：未登录 + 设备级权益 ==")
    future = datetime.now(timezone.utc) + timedelta(days=300)
    DB["device_entitlements"]["dev-A"] = [{
        "source": "apple_iap", "original_transaction_id": "tx-1",
        "product_id": "BreezeRadio_VIP_Yearly", "expires_at": future,
        "is_active": True, "platform": "ios"}]
    acc = entitlement.resolve_access(Req(), "ios", device_id="dev-A")
    check("device vip 生效", acc["vip"] is True and acc["device_level"] is True, acc)
    check("device vip 未登录", acc["logged_in"] is False, acc)
    check("device vip 有到期时间", bool(acc["expires_at"]), acc)

    print("== 2) resolve_access：未登录 + 无权益 ==")
    acc2 = entitlement.resolve_access(Req(), "ios", device_id="dev-NONE")
    check("无权益 → 非会员", acc2["vip"] is False and acc2["device_level"] is False, acc2)

    print("== 3) 过期设备权益不算会员 ==")
    DB["device_entitlements"]["dev-EXP"] = [{
        "source": "apple_iap", "original_transaction_id": "tx-exp",
        "product_id": "p", "expires_at": datetime.now(timezone.utc) - timedelta(days=1),
        "is_active": True, "platform": "ios"}]
    entitlement.invalidate_device_cache("dev-EXP")
    acc3 = entitlement.resolve_access(Req(), "ios", device_id="dev-EXP")
    check("过期 → 非会员", acc3["vip"] is False, acc3)

    print("== 4) grant_device_from_apple：过期收据不发 ==")
    past_ms = str(int((datetime.now(timezone.utc) - timedelta(days=2)).timestamp() * 1000))
    res = entitlement.grant_device_from_apple(
        "dev-B", {"status": 0, "latest_receipt_info": [{
            "product_id": "p", "transaction_id": "t2",
            "original_transaction_id": "o2", "expires_date_ms": past_ms}]}, "production")
    check("过期收据被拒", res["ok"] is False, res)

    print("== 5) grant_device_from_apple：有效收据发放 ==")
    fut_ms = str(int((datetime.now(timezone.utc) + timedelta(days=100)).timestamp() * 1000))
    res = entitlement.grant_device_from_apple(
        "dev-C", {"status": 0, "latest_receipt_info": [{
            "product_id": "BreezeRadio_VIP_Yearly", "transaction_id": "t3",
            "original_transaction_id": "o3", "expires_date_ms": fut_ms}]}, "production")
    check("有效收据发放成功", res["ok"] is True and res.get("device_level") is True, res)

    print("== 6) attach：跨账号拒绝 ==")
    # tx-1 已绑定 user 9；dev-A 尝试绑定到 user 8
    DB["user_entitlements"][9] = [{
        "source": "apple_iap", "original_transaction_id": "tx-1", "product_id": "p",
        "expires_at": future, "is_active": True, "platform": "ios"}]
    r = entitlement.attach_device_subscription_to_user("dev-A", 8)
    check("跨账号不迁移", r["ok"] is True and len(r["migrated"]) == 0, r)

    print("== 7) attach：同账号/新账号正常迁移 ==")
    r2 = entitlement.attach_device_subscription_to_user("dev-C", 8)
    check("迁移成功 1 条", r2["ok"] is True and len(r2["migrated"]) == 1, r2)
    check("账号权益已落库", 8 in DB["user_entitlements"]
          and any(x["original_transaction_id"] == "o3" for x in DB["user_entitlements"][8]),
          DB["user_entitlements"].get(8))

    print("== 8) 撤销同时作用于账号级与设备级 ==")
    n = entitlement.revoke_by_original_tx("o3", "test_refund")
    dev_active = [x for x in DB["device_entitlements"].get("dev-C", []) if x["is_active"]]
    usr_active = [x for x in DB["user_entitlements"].get(8, []) if x["is_active"]]
    check("撤销返回行数 >0", n > 0, n)
    check("设备级已撤销", len(dev_active) == 0, dev_active)
    check("账号级已撤销", len(usr_active) == 0, usr_active)

    print("== 9) 同一收据不能换设备白嫖 ==")
    fut_ms2 = str(int((datetime.now(timezone.utc) + timedelta(days=200)).timestamp() * 1000))
    receipt = {"status": 0, "latest_receipt_info": [{
        "product_id": "p", "transaction_id": "t9",
        "original_transaction_id": "o9", "expires_date_ms": fut_ms2}]}
    r_first = entitlement.grant_device_from_apple("dev-OWNER", receipt, "production")
    r_other = entitlement.grant_device_from_apple("dev-THIEF", receipt, "production")
    check("首个设备发放成功", r_first["ok"] is True, r_first)
    check("其他设备复用同一收据被拒", r_other["ok"] is False, r_other)

    print("== 10) 已绑定账号的订阅不能再挂到设备 ==")
    DB["iap_transactions"].append({
        "user_id": 42, "original_transaction_id": "o10",
        "expires_date": future, "device_id": ""})
    rec2 = {"status": 0, "latest_receipt_info": [{
        "product_id": "p", "transaction_id": "t10",
        "original_transaction_id": "o10", "expires_date_ms": fut_ms2}]}
    r10 = entitlement.grant_device_from_apple("dev-X", rec2, "production")
    check("账号已绑定的订阅拒绝设备级上报", r10["ok"] is False, r10)

    print("\n结果: %d 通过 / %d 失败" % (len(PASS), len(FAIL)))
    if FAIL:
        print("失败项: " + ", ".join(FAIL))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
