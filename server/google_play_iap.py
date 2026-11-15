#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Google Play 订阅校验与权益发放（L1 骨架）。

职责：
  * 用 Service Account 换取 access_token，调 Google Play Developer API
    purchases.subscriptionsv2.get 查询订阅真实状态（绝不信任客户端上报）。
  * 依据 subscriptionState / lineItems[].expiryTime / productId 判定是否发权益。
  * 写入账号级 user_entitlements 或设备级 device_entitlements（未登录购买）。

设计要点（与 Apple 链路对齐，见 entitlement.py）：
  - 权益只由服务端发放；客户端上报的 purchaseToken 仅作为查询凭据。
  - 一笔 purchaseToken 只归属一个账号或设备（防 token 转播，白拿会员）。
  - 重复校验走 ON CONFLICT ... DO UPDATE，幂等、不叠加时长。
  - platform 固定 'android'，source 固定 'google_play'（migrate_entitlement.sql
    的 uq_entitlement 已含这两个维度，无需改表结构）。

环境变量（凭据不入库、不硬编码，遵循 harden-service-env）：
  BR_GOOGLE_SA_JSON_PATH       服务账号 JSON 文件绝对路径（必需）
  BR_GOOGLE_PACKAGE_NAME       默认 com.globalbreeze.radio
  BR_GOOGLE_PRODUCT_ID         默认 breezeradio_yearly
  BR_GOOGLE_ALLOW_TEST_PURCHASE 默认 1；置 0 可在生产拒绝测试购买

官方依据（2026-11-15 核对）：
  - GET https://androidpublisher.googleapis.com/androidpublisher/v3/
        applications/{packageName}/purchases/subscriptionsv2/tokens/{token}
    scope: https://www.googleapis.com/auth/androidpublisher
  - SubscriptionState 有效窗口：ACTIVE / CANCELED(未到期) / IN_GRACE_PERIOD
  - Service Account JWT: RS256, claim {iss,scope,aud,exp,iat},
    POST https://oauth2.googleapis.com/token
    grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=<JWT>

⚠️ 凭据未配置时一律返回失败，绝不降级为「放行」。测试通过替换
   fetch_subscription() 打桩，不提供任何可绕过校验的开关。
"""
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Optional

from db_config import get_conn

logger = logging.getLogger("google_play_iap")

PACKAGE_NAME = "com.globalbreeze.radio"
PRODUCT_ID = "breezeradio_yearly"
OAUTH_TOKEN_URI = "https://oauth2.googleapis.com/token"
ANDROID_PUBLISHER_API = "https://androidpublisher.googleapis.com/androidpublisher/v3"
OAUTH_SCOPE = "https://www.googleapis.com/auth/androidpublisher"
HTTP_TIMEOUT = 15

# 授予权益的订阅状态：ACTIVE 明确有效；CANCELED 保留到 expiryTime；
# IN_GRACE_PERIOD 宽限期内临时保留（官方：宽限期结束转 EXPIRED/ON_HOLD 后撤销）。
GRANTING_STATES = frozenset({
    "SUBSCRIPTION_STATE_ACTIVE",
    "SUBSCRIPTION_STATE_CANCELED",
    "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
})

# access_token 进程内缓存，避免每次校验都签 JWT + 换 token
_token_lock = threading.Lock()
_token_cache = {"value": "", "expire_at": 0.0}


# ==================== 配置 ====================

def _cfg(name: str, default: str = "") -> str:
    return (os.getenv(name, default) or "").strip()


def _package_name() -> str:
    return _cfg("BR_GOOGLE_PACKAGE_NAME", PACKAGE_NAME)


def _product_id() -> str:
    return _cfg("BR_GOOGLE_PRODUCT_ID", PRODUCT_ID)


def _allow_test_purchase() -> bool:
    return _cfg("BR_GOOGLE_ALLOW_TEST_PURCHASE", "1") not in ("0", "false", "False", "no")


def credentials_configured() -> bool:
    """凭据是否已就绪（供健康检查/自检使用，不泄露路径内容）。"""
    path = _cfg("BR_GOOGLE_SA_JSON_PATH")
    return bool(path and os.path.isfile(path))


# ==================== Service Account → access_token ====================

def _b64url(data: bytes) -> str:
    import base64
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _load_service_account() -> dict:
    path = _cfg("BR_GOOGLE_SA_JSON_PATH")
    if not path:
        raise RuntimeError("缺少 BR_GOOGLE_SA_JSON_PATH 配置")
    if not os.path.isfile(path):
        raise RuntimeError("Service Account JSON 文件不存在")
    with open(path, "r", encoding="utf-8") as f:
        sa = json.load(f)
    if not sa.get("client_email") or not sa.get("private_key"):
        raise RuntimeError("Service Account JSON 缺少 client_email / private_key")
    return sa


def _sign_jwt(sa: dict) -> str:
    """用 cryptography 签 RS256 JWT；该依赖已由 entitlement.py 的 Apple p8 签名使用。"""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.serialization import load_pem_private_key

    key = load_pem_private_key(sa["private_key"].encode("utf-8"), password=None)
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    if sa.get("private_key_id"):
        header["kid"] = sa["private_key_id"]
    claims = {
        "iss": sa["client_email"],
        "scope": OAUTH_SCOPE,
        "aud": OAUTH_TOKEN_URI,
        "iat": now,
        "exp": now + 3600,
    }
    signing_input = (
        _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
        + "." + _b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    )
    sig = key.sign(signing_input.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
    return signing_input + "." + _b64url(sig)


def _request_access_token() -> tuple:
    """返回 (access_token, 有效期秒数)。失败抛 RuntimeError。"""
    sa = _load_service_account()
    assertion = _sign_jwt(sa)
    body = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": assertion,
    }).encode("ascii")
    req = urllib.request.Request(
        OAUTH_TOKEN_URI, data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    token = data.get("access_token")
    if not token:
        raise RuntimeError("OAuth 响应缺少 access_token")
    return token, int(data.get("expires_in", 3600))


def _get_access_token() -> str:
    now = time.time()
    with _token_lock:
        if _token_cache["value"] and _token_cache["expire_at"] > now + 60:
            return _token_cache["value"]
        token, ttl = _request_access_token()
        _token_cache["value"] = token
        _token_cache["expire_at"] = now + max(ttl - 60, 60)
        return token


# ==================== Developer API ====================

class GoogleApiError(RuntimeError):
    """Developer API 错误，携带 HTTP 状态码以区分「明确拒绝」与「可重试」。"""

    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


def _api_get_json(url: str) -> dict:
    token = _get_access_token()
    req = urllib.request.Request(
        url, headers={"Authorization": "Bearer " + token, "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        raise GoogleApiError(
            "Google Play Developer API HTTP %s: %s" % (exc.code, body), exc.code
        )


def fetch_subscription(purchase_token: str) -> dict:
    """查询订阅真实状态。测试时可整体替换本函数打桩。"""
    token = (purchase_token or "").strip()
    if not token:
        raise ValueError("purchase_token 为空")
    url = "%s/applications/%s/purchases/subscriptionsv2/tokens/%s" % (
        ANDROID_PUBLISHER_API,
        urllib.parse.quote(_package_name(), safe=""),
        urllib.parse.quote(token, safe=""),
    )
    return _api_get_json(url)


# ==================== 状态判定（纯函数，便于打桩测试） ====================

def _parse_time(value) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None


def evaluate_subscription(payload: dict, now: Optional[datetime] = None) -> dict:
    """把 Google 的 SubscriptionPurchaseV2 响应判定成统一结构。

    返回 {ok, reason, definitive, product_id, expires_at, subscription_state,
          acknowledgement_state, order_id, linked_purchase_token, test_purchase}
    definitive=True 表示业务性明确拒绝，客户端不应无限重试。
    """
    now = now or datetime.now(timezone.utc)
    base = {
        "ok": False, "reason": "", "definitive": True,
        "product_id": None, "expires_at": None,
        "subscription_state": "", "acknowledgement_state": "",
        "order_id": "", "linked_purchase_token": "", "test_purchase": False,
    }
    if not isinstance(payload, dict) or not payload:
        base["reason"] = "Google 未返回订阅数据"
        return base

    state = payload.get("subscriptionState") or ""
    base["subscription_state"] = state
    base["acknowledgement_state"] = payload.get("acknowledgementState") or ""
    base["order_id"] = payload.get("latestOrderId") or ""
    base["linked_purchase_token"] = payload.get("linkedPurchaseToken") or ""
    base["test_purchase"] = bool(payload.get("testPurchase"))

    if state not in GRANTING_STATES:
        base["reason"] = "订阅状态不可授予权益: %s" % (state or "未知")
        return base
    if base["test_purchase"] and not _allow_test_purchase():
        base["reason"] = "生产环境不接受测试购买"
        return base

    # 只认配置的订阅商品 ID，防止用其他商品的 token 换 VIP
    expected = _product_id()
    matched = [
        li for li in (payload.get("lineItems") or [])
        if isinstance(li, dict) and li.get("productId") == expected
    ]
    if not matched:
        base["reason"] = "响应中未找到订阅商品 %s" % expected
        return base

    # 取最晚的有效 expiryTime；无到期时间或已到期 → 拒绝
    expiries = [t for t in (_parse_time(li.get("expiryTime")) for li in matched) if t]
    if not expiries:
        base["reason"] = "订阅缺少有效 expiryTime"
        return base
    expires_at = max(expiries)
    if expires_at <= now:
        base["reason"] = "订阅已过期"
        base["expires_at"] = expires_at.isoformat()
        return base

    base.update({
        "ok": True, "reason": "", "product_id": expected,
        "expires_at": expires_at.isoformat(),
    })
    return base


def verify_google_purchase(purchase_token: str,
                           product_id: str = "",
                           now: Optional[datetime] = None) -> dict:
    """校验 purchaseToken：查 Google 权威状态 → 判定 → 返回统一结构。

    凭据缺失 / API 不可达 → definitive=False（保留交易稍后重试）；
    Google 明确返回无效 → definitive=True（丢弃交易）。
    """
    token = (purchase_token or "").strip()
    if not token:
        return {"ok": False, "reason": "缺少 purchaseToken", "definitive": True}
    if product_id and product_id != _product_id():
        return {"ok": False, "reason": "订阅商品 ID 不匹配", "definitive": True}

    if not credentials_configured():
        logger.warning("Google Play 凭据未配置，拒绝发放权益（不降级放行）")
        return {"ok": False, "reason": "服务端未配置 Google Play 凭据",
                "definitive": False}

    try:
        payload = fetch_subscription(token)
    except GoogleApiError as exc:
        # 与 Apple 客户端约定一致：4xx（非 408/429）= Google 明确拒绝，
        # 交易应结束丢弃；5xx / 超时 / 网络 = 暂时不可用，保留稍后重试。
        definitive = 400 <= exc.status < 500 and exc.status not in (408, 429)
        logger.warning("Google 订阅查询失败 HTTP %s: %s", exc.status, exc)
        return {"ok": False, "reason": "Google 订阅查询失败: %s" % exc,
                "definitive": definitive}
    except Exception as exc:  # noqa: BLE001
        logger.warning("Google 订阅查询失败(网络/配置): %r", exc)
        return {"ok": False, "reason": "Google 订阅查询失败: %s" % exc,
                "definitive": False}

    result = evaluate_subscription(payload, now=now)
    result["purchase_token"] = token
    # 归一化：续订 token 通过 linkedPurchaseToken 指回首次购买 token
    result["original_token"] = result.get("linked_purchase_token") or token
    return result


# ==================== 权益发放 ====================

def _insert_tx(cur, result: dict, user_id: Optional[int], device_id: str) -> None:
    """写交易流水。platform='android' 与 Apple 的 'ios' 互不干扰。"""
    slim = {
        "subscription_state": result.get("subscription_state"),
        "acknowledgement_state": result.get("acknowledgement_state"),
        "order_id": result.get("order_id"),
        "test_purchase": result.get("test_purchase"),
    }
    cur.execute(
        """
        INSERT INTO iap_transactions
          (user_id, platform, environment, transaction_id,
           original_transaction_id, product_id, expires_date, raw,
           device_id, created_at)
        VALUES (%s,'android',%s,%s,%s,%s,%s,%s,%s,NOW())
        ON CONFLICT (platform, transaction_id) DO NOTHING
        """,
        (
            user_id,
            "test" if result.get("test_purchase") else "production",
            result.get("purchase_token"), result.get("original_token"),
            result.get("product_id"), result.get("expires_at"),
            json.dumps(slim, ensure_ascii=False)[:8000],
            (device_id or "")[:64],
        ),
    )


def _check_binding(cur, original_token: str, user_id: Optional[int],
                   device_id: str) -> Optional[dict]:
    """防 token 转播：同一笔订阅只归属一个账号 / 一台设备。"""
    cur.execute(
        """
        SELECT user_id, device_id FROM iap_transactions
         WHERE platform='android' AND original_transaction_id=%s
           AND (user_id IS NOT NULL OR COALESCE(device_id,'') <> '')
         ORDER BY created_at DESC LIMIT 1
        """,
        (original_token,),
    )
    bound = cur.fetchone()
    if not bound:
        return None
    bound_uid, bound_dev = bound[0], (bound[1] or "")
    if bound_uid is not None and bound_uid != user_id:
        return {"ok": False, "message": "该订阅已绑定其他账号，如需换绑请联系客服"}
    if bound_dev and device_id and bound_dev != device_id:
        return {"ok": False, "message": "该订阅已绑定其他设备，如需换绑请联系客服"}
    return None


def grant_from_google(user_id: int, result: dict, device_id: str = "") -> dict:
    """把已校验的 Google 订阅写入账号级权益。"""
    if not result or not result.get("ok"):
        return {"ok": False, "message": (result or {}).get("reason", "校验未通过")}
    if not user_id:
        return {"ok": False, "message": "缺少 user_id"}

    original_token = result.get("original_token") or result.get("purchase_token")
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                rejected = _check_binding(cur, original_token, user_id, device_id)
                if rejected:
                    return rejected
                _insert_tx(cur, result, user_id, device_id)
                cur.execute(
                    """
                    INSERT INTO user_entitlements
                      (user_id, platform, source, product_id,
                       original_transaction_id, expires_at, is_active,
                       created_at, updated_at)
                    VALUES (%s,'android','google_play',%s,%s,%s,TRUE,NOW(),NOW())
                    ON CONFLICT (user_id, platform, source, original_transaction_id)
                    DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                  product_id = EXCLUDED.product_id,
                                  is_active  = TRUE,
                                  updated_at = NOW()
                    """,
                    (user_id, result.get("product_id"), original_token,
                     result.get("expires_at")),
                )
                # 同一笔订阅同时只激活一个账号
                cur.execute(
                    """
                    UPDATE user_entitlements
                       SET is_active=FALSE, updated_at=NOW()
                     WHERE platform='android' AND original_transaction_id=%s
                       AND user_id <> %s
                    """,
                    (original_token, user_id),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("Google 账号级权益发放失败: %s", exc)
        return {"ok": False, "message": "写入权益失败: %s" % exc}

    try:
        import entitlement
        entitlement.invalidate_vip_cache(user_id)
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "vip": True, "scope": "account",
            "product_id": result.get("product_id"),
            "expires_at": result.get("expires_at"),
            "original_token": original_token}


def grant_device_from_google(device_id: str, result: dict) -> dict:
    """未登录购买：权益挂到设备，登录后由后续 attach 端点迁移到账号。"""
    if not result or not result.get("ok"):
        return {"ok": False, "message": (result or {}).get("reason", "校验未通过")}
    if not device_id:
        return {"ok": False, "message": "缺少 device_id，无法发放设备级权益"}

    original_token = result.get("original_token") or result.get("purchase_token")
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                rejected = _check_binding(cur, original_token, None, device_id)
                if rejected:
                    return rejected
                _insert_tx(cur, result, None, device_id)
                cur.execute(
                    """
                    INSERT INTO device_entitlements
                      (device_id, platform, source, product_id,
                       original_transaction_id, expires_at, is_active,
                       created_at, updated_at)
                    VALUES (%s,'android','google_play',%s,%s,%s,TRUE,NOW(),NOW())
                    ON CONFLICT (device_id, platform, source, original_transaction_id)
                    DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                  product_id = EXCLUDED.product_id,
                                  is_active  = TRUE,
                                  updated_at = NOW()
                    """,
                    (device_id, result.get("product_id"), original_token,
                     result.get("expires_at")),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("Google 设备级权益发放失败: %s", exc)
        return {"ok": False, "message": "写入权益失败: %s" % exc}

    try:
        import entitlement
        entitlement.invalidate_device_cache(device_id)
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "vip": True, "device_level": True, "scope": "device",
            "product_id": result.get("product_id"),
            "expires_at": result.get("expires_at"),
            "original_token": original_token}
