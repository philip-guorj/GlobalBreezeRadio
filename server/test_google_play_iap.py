#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Google Play 订阅校验与权益发放（L1）打桩自测 —— 不连数据库、不连 Google。

覆盖：
  1. 状态判定：ACTIVE / CANCELED(未到期) / IN_GRACE_PERIOD 通过；其余拒绝
  2. 商品 ID 必须匹配 breezeradio_yearly，别的商品 token 不能换 VIP
  3. expiryTime 缺失 / 已过期 → 拒绝
  4. testPurchase 可配置拒绝
  5. 凭据未配置 → 绝不降级放行，且 definitive=False（可重试）
  6. 伪造 token（Google 查不到）→ 明确拒绝
  7. 发放：账号级 / 设备级落库字段正确，platform/source 正确
  8. 幂等：同一 token 重复发放不叠加记录
  9. 防转播：同一 token 换账号 / 换设备被拒
 10. 未登录缺 device_id → 拒绝

用法：python3 server/test_google_play_iap.py
"""
import os
import sys
import types
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PASS, FAIL = [], []


def check(name, cond, extra=""):
    (PASS if cond else FAIL).append(name)
    print(("  ✅ " if cond else "  ❌ ") + name
          + (("  " + str(extra)) if (extra and not cond) else ""))


# ============ 假 DB（记录所有 SQL，模拟唯一约束与绑定查询） ============
class FakeCursor:
    def __init__(self, db):
        self.db = db
        self._last = None
        self.rowcount = 0

    def execute(self, sql, params=None):
        s = " ".join(sql.split()).lower()
        self.db["log"].append((s, params))
        self._last = None

        if s.startswith("select user_id, device_id from iap_transactions"):
            ot = params[0]
            rows = [r for r in self.db["iap_transactions"]
                    if r.get("original_transaction_id") == ot
                    and (r.get("user_id") is not None or r.get("device_id"))]
            if rows:
                r = rows[-1]
                self._last = (r.get("user_id"), r.get("device_id") or "")
            return

        if s.startswith("insert into iap_transactions"):
            # INSERT ... VALUES (%s,'android',%s,...) → params 顺序见 _insert_tx
            uid, env, txid, otx, pid, exp, raw, dev = params
            key = ("android", txid)
            if key in self.db["tx_keys"]:
                return  # ON CONFLICT (platform, transaction_id) DO NOTHING
            self.db["tx_keys"].add(key)
            self.db["iap_transactions"].append({
                "user_id": uid, "platform": "android", "environment": env,
                "transaction_id": txid, "original_transaction_id": otx,
                "product_id": pid, "expires_at": exp, "device_id": dev or "",
            })
            return

        if s.startswith("insert into user_entitlements"):
            uid, pid, otx, exp = params
            key = (uid, "android", "google_play", otx)
            row = self.db["user_entitlements"].get(key)
            if row:
                row.update(expires_at=exp, product_id=pid, is_active=True)  # DO UPDATE
            else:
                self.db["user_entitlements"][key] = {
                    "user_id": uid, "platform": "android", "source": "google_play",
                    "product_id": pid, "original_transaction_id": otx,
                    "expires_at": exp, "is_active": True,
                }
            return

        if s.startswith("insert into device_entitlements"):
            dev, pid, otx, exp = params
            key = (dev, "android", "google_play", otx)
            row = self.db["device_entitlements"].get(key)
            if row:
                row.update(expires_at=exp, product_id=pid, is_active=True)
            else:
                self.db["device_entitlements"][key] = {
                    "device_id": dev, "platform": "android", "source": "google_play",
                    "product_id": pid, "original_transaction_id": otx,
                    "expires_at": exp, "is_active": True,
                }
            return
        # UPDATE ... is_active=FALSE 之类的语句：测试不追踪，属正常

    def fetchone(self):
        return self._last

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
        self.db["commits"] += 1

    def close(self):
        pass


def new_db():
    return {
        "log": [], "iap_transactions": [], "tx_keys": set(),
        "user_entitlements": {}, "device_entitlements": {}, "commits": 0,
    }


DB = new_db()


def fake_get_conn():
    return FakeConn(DB)


# 在 import 前 mock 掉 db_config / fastapi / entitlement
db_mod = types.ModuleType("db_config")
db_mod.get_conn = fake_get_conn
sys.modules["db_config"] = db_mod

if "fastapi" not in sys.modules:
    fa = types.ModuleType("fastapi")

    class HTTPException(Exception):
        def __init__(self, status_code, detail=""):
            super().__init__(str(detail))
            self.status_code = status_code
            self.detail = detail

    fa.HTTPException = HTTPException
    fa.Request = type("Request", (), {})
    sys.modules["fastapi"] = fa

ent = types.ModuleType("entitlement")
ent.invalidate_vip_cache = lambda uid: None
ent.invalidate_device_cache = lambda dev: None
sys.modules["entitlement"] = ent

import google_play_iap as gpi  # noqa: E402


def payload(state="SUBSCRIPTION_STATE_ACTIVE",
            product="breezeradio_yearly",
            expiry=None,
            test=False,
            ack="ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"):
    if expiry is None:
        expiry = datetime.now(timezone.utc) + timedelta(days=365)
    return {
        "kind": "androidpublisher#subscriptionPurchaseV2",
        "subscriptionState": state,
        "acknowledgementState": ack,
        "latestOrderId": "GPA.3345-1234-5678-90123",
        "linkedPurchaseToken": None,
        "testPurchase": {"testType": "1"} if test else None,
        "lineItems": [{
            "productId": product,
            "expiryTime": expiry.isoformat().replace("+00:00", "Z"),
        }],
    }


def main():
    print("\n=== 1) 状态判定 ===")
    for state, want in [
        ("SUBSCRIPTION_STATE_ACTIVE", True),
        ("SUBSCRIPTION_STATE_CANCELED", True),          # 未到期仍可用
        ("SUBSCRIPTION_STATE_IN_GRACE_PERIOD", True),
        ("SUBSCRIPTION_STATE_EXPIRED", False),
        ("SUBSCRIPTION_STATE_PENDING", False),
        ("SUBSCRIPTION_STATE_ON_HOLD", False),
        ("SUBSCRIPTION_STATE_PAUSED", False),
        ("SUBSCRIPTION_STATE_UNSPECIFIED", False),
    ]:
        r = gpi.evaluate_subscription(payload(state=state))
        check("状态 %s → %s" % (state.replace("SUBSCRIPTION_STATE_", ""), want),
              r["ok"] is want, r)

    print("\n=== 2) 商品 ID 与到期时间 ===")
    r = gpi.evaluate_subscription(payload(product="some_other_sub"))
    check("别的商品 ID 被拒", r["ok"] is False, r)
    past = datetime.now(timezone.utc) - timedelta(days=1)
    r = gpi.evaluate_subscription(payload(expiry=past))
    check("已过期被拒", r["ok"] is False, r)
    p = payload()
    p["lineItems"][0].pop("expiryTime")
    r = gpi.evaluate_subscription(p)
    check("缺 expiryTime 被拒", r["ok"] is False, r)
    r = gpi.evaluate_subscription(payload(test=True))
    check("测试购买默认允许（联调需要）", r["ok"] is True, r)
    os.environ["BR_GOOGLE_ALLOW_TEST_PURCHASE"] = "0"
    r = gpi.evaluate_subscription(payload(test=True))
    check("关闭开关后测试购买被拒", r["ok"] is False, r)
    os.environ.pop("BR_GOOGLE_ALLOW_TEST_PURCHASE", None)

    print("\n=== 3) 凭据未配置：绝不降级放行 ===")
    os.environ.pop("BR_GOOGLE_SA_JSON_PATH", None)
    r = gpi.verify_google_purchase("any-token")
    check("凭据缺失 → 拒绝", r["ok"] is False, r)
    check("凭据缺失 → definitive=False（可重试）", r.get("definitive") is False, r)
    check("凭据未配置标记正确", gpi.credentials_configured() is False)

    print("\n=== 4) 伪造 token（Google 查不到 / 抛错） ===")
    # 用一个临时存在的假 JSON 文件让 credentials_configured() 为真
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        f.write('{"client_email":"x@y.iam.gserviceaccount.com","private_key":"fake"}')
        fake_path = f.name
    os.environ["BR_GOOGLE_SA_JSON_PATH"] = fake_path

    original_fetch = gpi.fetch_subscription

    def fetch_not_found(token):
        raise gpi.GoogleApiError(
            "Google Play Developer API HTTP 404: token not found", 404)

    gpi.fetch_subscription = fetch_not_found
    r = gpi.verify_google_purchase("forged-token")
    check("伪造 token → 拒绝", r["ok"] is False, r)
    check("API 明确 404 → definitive=True（丢弃交易，不无限重试）",
          r.get("definitive") is True, r)

    def fetch_5xx(token):
        raise gpi.GoogleApiError("Google Play Developer API HTTP 503: unavailable", 503)

    gpi.fetch_subscription = fetch_5xx
    r5 = gpi.verify_google_purchase("valid-token-temp-error")
    check("5xx → definitive=False（保留重试）",
          r5["ok"] is False and r5.get("definitive") is False, r5)

    def fetch_network_error(token):
        raise RuntimeError("connection timed out")

    gpi.fetch_subscription = fetch_network_error
    rn = gpi.verify_google_purchase("valid-token-network-error")
    check("网络异常 → definitive=False（保留重试）",
          rn["ok"] is False and rn.get("definitive") is False, rn)

    print("\n=== 5) 有效订阅校验（打桩 API） ===")
    exp = datetime.now(timezone.utc) + timedelta(days=365)

    def fetch_ok(token):
        return payload(expiry=exp)

    gpi.fetch_subscription = fetch_ok
    r = gpi.verify_google_purchase("valid-token-1")
    check("有效 token → 通过", r["ok"] is True, r)
    check("返回正确商品 ID", r.get("product_id") == "breezeradio_yearly", r)
    check("返回到期时间", bool(r.get("expires_at")), r)
    check("original_token = purchase_token（首次购买）",
          r.get("original_token") == "valid-token-1", r)

    def fetch_linked(token):
        p = payload(expiry=exp)
        p["linkedPurchaseToken"] = "valid-token-1"   # 续订 token 归一
        return p

    gpi.fetch_subscription = fetch_linked
    r2 = gpi.verify_google_purchase("renewal-token")
    check("续订 token 归一到首次购买 token",
          r2.get("original_token") == "valid-token-1", r2)

    print("\n=== 6) 账号级发放 ===")
    DB.clear(); DB.update(new_db())
    gpi.fetch_subscription = fetch_ok
    result = gpi.verify_google_purchase("token-A")
    g = gpi.grant_from_google(1001, result, device_id="dev-A")
    check("账号级发放成功", g["ok"] is True, g)
    rows = list(DB["user_entitlements"].values())
    check("落库 1 条账号权益", len(rows) == 1, rows)
    if rows:
        row = rows[0]
        check("platform='android'", row["platform"] == "android", row)
        check("source='google_play'", row["source"] == "google_play", row)
        check("is_active=True", row["is_active"] is True, row)
    tx = [t for t in DB["iap_transactions"] if t["platform"] == "android"]
    check("交易流水落库", len(tx) == 1, tx)

    print("\n=== 7) 幂等：重复提交不叠加 ===")
    gpi.grant_from_google(1001, result, device_id="dev-A")
    check("重复发放后仍只有 1 条权益", len(DB["user_entitlements"]) == 1,
          DB["user_entitlements"])
    check("重复发放后仍只有 1 条流水",
          len([t for t in DB["iap_transactions"] if t["platform"] == "android"]) == 1)

    print("\n=== 8) 防 token 转播 ===")
    r_other = gpi.grant_from_google(2002, result, device_id="dev-B")
    check("同一 token 换账号被拒", r_other["ok"] is False, r_other)
    r_dev = gpi.grant_device_from_google("dev-C", result)
    check("已绑账号的 token 不能再挂设备", r_dev["ok"] is False, r_dev)

    print("\n=== 9) 设备级发放（未登录购买） ===")
    DB.clear(); DB.update(new_db())
    result2 = gpi.verify_google_purchase("token-D")
    g2 = gpi.grant_device_from_google("dev-D", result2)
    check("设备级发放成功", g2["ok"] is True, g2)
    drows = list(DB["device_entitlements"].values())
    check("落库 1 条设备权益", len(drows) == 1, drows)
    if drows:
        check("设备权益 source 正确", drows[0]["source"] == "google_play", drows[0])
    check("缺 device_id 被拒",
          gpi.grant_device_from_google("", result2)["ok"] is False)
    r_dev2 = gpi.grant_device_from_google("dev-E", result2)
    check("同一 token 换设备被拒", r_dev2["ok"] is False, r_dev2)

    print("\n=== 10) 未通过校验绝不发放 ===")
    DB.clear(); DB.update(new_db())
    bad = {"ok": False, "reason": "订阅已过期"}
    check("校验失败不发放账号权益",
          gpi.grant_from_google(9, bad)["ok"] is False)
    check("校验失败不发放设备权益",
          gpi.grant_device_from_google("dev-X", bad)["ok"] is False)
    check("失败时无任何落库", len(DB["iap_transactions"]) == 0
          and len(DB["user_entitlements"]) == 0)

    # 还原
    gpi.fetch_subscription = original_fetch
    os.environ.pop("BR_GOOGLE_SA_JSON_PATH", None)
    os.unlink(fake_path)

    print("\n结果: %d 通过 / %d 失败" % (len(PASS), len(FAIL)))
    if FAIL:
        print("失败项: " + ", ".join(FAIL))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
