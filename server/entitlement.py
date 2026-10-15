#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BR 会员权益（entitlement）模块 —— 方案 B

策略（方案 B）：
  - iOS + Web：完整门控（搜索/分类限量、收藏云同步、AI 需 VIP）
  - Android：暂不门控搜索/分类/云同步，但 AI 走每日配额（控推理成本）
  - 权益绑定「账号」而非设备/平台：iOS 购买的会员，在 Web / Android 同样有效

对外接口:
  resolve_access(request, platform_q)   -> 当前请求的权益上下文
  require_vip(access, feature)          -> 非会员且在受限平台则抛 402
  check_and_consume_ai_quota(...)       -> AI 配额/门控
  verify_apple_receipt(receipt, secret) -> 校验 Apple 收据
  grant_from_apple(user_id, result, env)-> 写入权益

环境变量:
  BR_APPLE_SHARED_SECRET   App Store Connect 的「共享密钥」（自动续订订阅必填）
"""

import base64
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException, Request

from db_config import get_conn

logger = logging.getLogger("entitlement")

# ============ 免费额度（可按运营数据调整） ============
FREE_LIMITS = {
    "search": 20,     # 搜索结果免费上限（条）
    "category": 12,   # 分类页免费展示条数
    "ai_daily": 5,    # 非会员在豁免平台（Android）的每日 AI 次数
}

# 豁免平台：暂不执行完整门控
EXEMPT_PLATFORMS = {"android"}

APPLE_PRODUCTION_URL = "https://buy.itunes.apple.com/verifyReceipt"
APPLE_SANDBOX_URL = "https://sandbox.itunes.apple.com/verifyReceipt"

# ============ VIP 状态短缓存（降低 DB 压力） ============
_VIP_CACHE = {}
_VIP_CACHE_TTL = 30  # 秒
_CACHE_LOCK = threading.Lock()


def _cache_get(user_id):
    now = time.time()
    with _CACHE_LOCK:
        item = _VIP_CACHE.get(user_id)
        if item and now < item[1]:
            return item[0]
        _VIP_CACHE.pop(user_id, None)
    return None


def _cache_set(user_id, value):
    with _CACHE_LOCK:
        _VIP_CACHE[user_id] = (value, time.time() + _VIP_CACHE_TTL)


def invalidate_vip_cache(user_id):
    """权益变更后立即失效缓存。"""
    with _CACHE_LOCK:
        _VIP_CACHE.pop(user_id, None)


# ============ 平台识别 ============
def get_client_platform(request: Request, platform_q: Optional[str] = None) -> str:
    """识别客户端平台。

    优先级：显式 query 参数 > X-Client-Platform 头 > User-Agent 猜测 > unknown
    注意：query 参数形式会参与 @_api_ttl_cache 的缓存 key，
    因此未登录请求的缓存结果才不会在 iOS / Android 之间串味。
    """
    p = (platform_q or "").strip().lower()
    if not p and request is not None:
        p = (request.headers.get("X-Client-Platform") or "").strip().lower()
    if not p and request is not None:
        ua = (request.headers.get("User-Agent") or "").lower()
        if "android" in ua:
            p = "android"
        elif ("iphone" in ua or "ipad" in ua or "cfnetwork" in ua
              or "capacitor" in ua or "darwin" in ua and "mobile" in ua):
            p = "ios"
    return p or "unknown"


def vip_gate_enabled() -> bool:
    """门控总开关（环境变量 BR_VIP_GATE_ENABLED，默认关闭）。

    存在的意义：代码可以先上线，但门控不生效；等「App Store 订阅商品 +
    客户端购买流程」都就绪后，再把开关打开。

    ⚠️ 千万不要在用户还无法购买时就打开门控：那等于把搜索深度、分类深挖、
    收藏云同步、AI 等功能对全体用户锁死，且没有付费出口 —— 属于线上事故。
    """
    return os.getenv("BR_VIP_GATE_ENABLED", "0").strip().lower() in (
        "1", "true", "yes", "on")


def is_enforced(platform: str) -> bool:
    """该平台是否执行完整 VIP 门控。

    条件：总开关已打开 且 平台非豁免（方案B：Android 豁免）。
    """
    if not vip_gate_enabled():
        return False
    return (platform or "unknown").lower() not in EXEMPT_PLATFORMS


# ============ 用户与权益 ============
def get_vip_expire(user_id: Optional[int]):
    """返回 (到期时间 datetime|None, 是否永久会员 bool)。

    - 有任一「永久」权益（expires_at IS NULL）→ 视为永久会员，(None, True)
    - 否则返回最晚的一条有效权益到期时间 (dt, False)
    - 无有效权益 / 未登录 → (None, False)
    """
    if not user_id:
        return (None, False)
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT BOOL_OR(expires_at IS NULL), MAX(expires_at)
                    FROM user_entitlements
                    WHERE user_id = %s AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    """,
                    (user_id,),
                )
                row = cur.fetchone()
                if not row:
                    return (None, False)
                has_permanent = bool(row[0])
                latest = row[1]
                if has_permanent:
                    return (None, True)
                return (latest, False)
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning("get_vip_expire 查询失败: %s", exc)
        return (None, False)


def get_user_id_from_request(request) -> Optional[int]:
    """从 Authorization 头解析 user_id；未登录/过期返回 None（不抛 401）。"""
    if request is None:
        return None
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not token:
        return None
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM users WHERE token=%s AND token_exp > NOW()",
                (token,),
            )
            row = cur.fetchone()
            return row[0] if row else None
    except Exception as exc:  # noqa: BLE001
        logger.warning("get_user_id_from_request 失败: %s", exc)
        return None
    finally:
        conn.close()


def has_vip(user_id: Optional[int]) -> bool:
    """账号是否为有效会员（任一未过期权益即算 VIP）。"""
    if not user_id:
        return False
    cached = _cache_get(user_id)
    if cached is not None:
        return cached
    vip = False
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT 1 FROM user_entitlements
                    WHERE user_id = %s AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    LIMIT 1
                    """,
                    (user_id,),
                )
                vip = cur.fetchone() is not None
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        # 表未建或 DB 异常时按非会员处理，避免整个接口 500
        logger.warning("has_vip 查询失败（按非会员处理）: %s", exc)
        vip = False
    _cache_set(user_id, vip)
    return vip


def resolve_access(request: Request, platform_q: Optional[str] = None) -> dict:
    """返回当前请求的权益上下文。"""
    platform = get_client_platform(request, platform_q)
    uid = get_user_id_from_request(request)
    exp, permanent = get_vip_expire(uid)
    return {
        "user_id": uid,
        "platform": platform,
        "logged_in": uid is not None,
        "vip": has_vip(uid),
        "enforced": is_enforced(platform),
        "free_limits": dict(FREE_LIMITS),
        # 会员到期时间（ISO 字符串；永久会员为 None，用 vip_permanent 区分）
        "expires_at": exp.isoformat() if exp else None,
        "vip_permanent": permanent,
    }


def require_vip(access: dict, feature: str = "该功能") -> None:
    """非会员在受限平台调用 VIP 功能时抛 402。"""
    if access.get("vip"):
        return
    raise HTTPException(
        status_code=402,
        detail={
            "code": "VIP_REQUIRED",
            "feature": feature,
            "message": f"{feature}为 VIP 会员功能，请开通后使用",
        },
    )


# ============ AI 配额（Android 等豁免平台的成本控制） ============
def _ai_quota_key(access: dict, device_id: Optional[str] = None) -> str:
    uid = access.get("user_id")
    if uid:
        return f"user:{uid}"
    return f"dev:{device_id or 'anon'}"


def check_and_consume_ai_quota(access: dict, device_id: Optional[str] = None) -> dict:
    """AI 访问判定：
    - 会员：放行
    - 受限平台（ios/web）非会员：直接 402（需 VIP）
    - 豁免平台（android）非会员：每日 FREE_LIMITS['ai_daily'] 次
    """
    if access.get("vip"):
        return {"allowed": True, "remaining": None, "limited_by": None}

    if access.get("enforced"):
        require_vip(access, "AI 智能搜索")

    key = _ai_quota_key(access, device_id)
    today = date.today()
    daily = FREE_LIMITS["ai_daily"]
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT used FROM ai_daily_usage WHERE user_key=%s AND day=%s",
                    (key, today),
                )
                row = cur.fetchone()
                used = row[0] if row else 0
                if used >= daily:
                    return {
                        "allowed": False,
                        "remaining": 0,
                        "limited_by": "daily_quota",
                        "message": f"今日 AI 次数已用完（{daily} 次/天）",
                    }
                cur.execute(
                    """
                    INSERT INTO ai_daily_usage (user_key, day, used, updated_at)
                    VALUES (%s, %s, 1, NOW())
                    ON CONFLICT (user_key, day) DO UPDATE
                       SET used = ai_daily_usage.used + 1, updated_at = NOW()
                    """,
                    (key, today),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        # 配额表异常时不阻断使用，仅记日志
        logger.warning("AI 配额写入失败（放行）: %s", exc)
        return {"allowed": True, "remaining": None, "limited_by": None}

    return {"allowed": True, "remaining": daily - used - 1, "limited_by": "daily_quota"}


# ============ App Store Server Notifications V2（续订 / 退款 / 撤销） ============
# 只靠客户端上报 receipt 是"有 receipt 就发"，无法感知：
#   · 用户退款（REFUND / REVOKE）→ 必须撤销，否则白嫖
#   · 自动续订成功（DID_RENEW）→ 必须续期，否则到期即掉会员（误伤付费用户）
# 因此必须接入 Apple 的服务端通知。
#
# ⚠️ 安全底线：通知**必须验签**。不校验就信任 = 任何人都能 POST 一条 REFUND
#    撤销任意用户的会员。验签失败一律拒绝处理（fail closed）。

# Apple App Store Server Notifications 专用证书扩展 OID（Apple 官方文档推荐校验项）
APPLE_ASN_CERT_OID = "1.2.840.113635.100.6.11.1"

# 收到即视为"有效订阅延续/开始"的通知
NOTIFY_GRANT_TYPES = {
    "SUBSCRIVED",        # 首次订阅或订阅恢复生效
    "DID_RENEW",         # 自动续订成功（含 BILLING_RECOVERY 宽限期恢复）
    "RENEWAL",           # 续订（历史兼容）
    "RENEWAL_EXTENSION",  # 续期延长
    "OFFER_REDEEMED",    # 兑换了推介优惠（如首年折扣）
    "BILLING_RECOVERY",
}

# 收到即撤销会员的通知
NOTIFY_REVOKE_TYPES = {
    "REFUND",                # Apple 退款
    "REVOKE",                # 撤销（含家庭共享移除 / 退款）
    "EXPIRED",               # 订阅过期
    "GRACE_PERIOD_EXPIRED",  # 宽限期结束仍未付款
}

# 明确忽略（不改变权益）
NOTIFY_IGNORE_TYPES = {
    "DID_FAIL_TO_RENEW",         # 扣款失败但仍在宽限期 → 先保留
    "DID_CHANGE_RENEWAL_PREF",   # 换档位
    "DID_CHANGE_RENEWAL_STATUS",  # 关闭自动续订 → 到期后由 EXPIRED 处理
    "PRICE_INCREASE",
    "REFUND_DECLINED",
    "CONSUMPTION_REQUEST",
    "TEST",
}


def _b64url_decode(seg: str) -> bytes:
    """base64url 解码，自动补齐 padding。"""
    pad = "=" * (-len(seg) % 4)
    import base64
    return base64.urlsafe_b64decode(seg + pad)


def verify_and_decode_jws(token: str) -> dict:
    """校验并解码 Apple 的 JWS（App Store Server Notifications V2）。

    校验项：
      1) x5c 证书链内部自洽（每张证书由后一张签发）
      2) 用叶子证书公钥验证 ES256 签名
      3) 叶子证书含 Apple ASN 专用扩展 OID 1.2.840.113635.100.6.11.1
      4) 链顶证书的 Subject/Issuer 含 Apple 标识

    依赖 cryptography（服务器上需 pip3 install cryptography）。
    缺失或任一校验失败均抛异常 —— 调用方必须拒绝处理。
    """
    try:
        import base64
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            "缺少 cryptography，无法校验 Apple 通知签名。"
            "请在服务器执行: pip3 install cryptography"
        ) from exc

    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("不是合法的 JWS（应为三段）")

    header = json.loads(_b64url_decode(parts[0]))
    alg = header.get("alg")
    if alg != "ES256":
        raise ValueError(f"不支持的签名算法: {alg}")

    x5c = header.get("x5c") or []
    if not x5c:
        raise ValueError("JWS header 缺少 x5c 证书链")

    certs = []
    for der_b64 in x5c:
        try:
            certs.append(x509.load_der_x509_certificate(base64.b64decode(der_b64)))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"x5c 证书解析失败: {exc}") from exc

    # 1) 证书链内部自洽：cert[i] 由 cert[i+1] 签发
    for i in range(len(certs) - 1):
        child, parent = certs[i], certs[i + 1]
        try:
            parent.public_key().verify(
                child.signature, child.tbs_certificate_bytes,
                ec.ECDSA(child.signature_hash_algorithm),
            )
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"证书链校验失败（第 {i} 级）: {exc}") from exc

    leaf = certs[0]

    # 3) Apple ASN 专用扩展
    oids = []
    try:
        for ext in leaf.extensions:
            oids.append(ext.oid.dotted_string)
    except Exception:  # noqa: BLE001
        pass
    if APPLE_ASN_CERT_OID not in oids:
        raise ValueError(
            f"叶子证书缺少 Apple ASN 扩展 OID {APPLE_ASN_CERT_OID}，疑似伪造"
        )

    # 4) 链顶证书应来自 Apple
    top = certs[-1]
    top_txt = (top.subject.rfc4514_string() + " " + top.issuer.rfc4514_string()).lower()
    if "apple" not in top_txt:
        raise ValueError(f"证书链顶端不是 Apple 证书: {top_txt}")

    # 2) 用叶子证书公钥验证签名
    signing_input = (parts[0] + "." + parts[1]).encode("ascii")
    try:
        leaf.public_key().verify(
            _b64url_decode(parts[2]), signing_input, ec.ECDSA(hashes.SHA256())
        )
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"JWS 签名校验失败: {exc}") from exc

    return json.loads(_b64url_decode(parts[1]))


def _decode_signed_payload(signed: str) -> dict:
    """解码内层 signedTransactionInfo / signedRenewalInfo（外层已验签，内层仅解码）。"""
    if not signed:
        return {}
    try:
        return json.loads(_b64url_decode(signed.split(".")[1]))
    except Exception:  # noqa: BLE001
        return {}


def revoke_by_original_tx(original_tx: str, reason: str = "") -> int:
    """按 original_transaction_id 撤销权益（退款 / 过期 / 撤销）。返回影响行数。"""
    if not original_tx:
        return 0
    conn = get_conn()
    affected = 0
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT DISTINCT user_id FROM user_entitlements WHERE original_transaction_id = %s",
                (original_tx,),
            )
            user_ids = [r[0] for r in cur.fetchall()]
            cur.execute(
                """
                UPDATE user_entitlements
                   SET is_active = FALSE, updated_at = NOW()
                 WHERE original_transaction_id = %s AND is_active = TRUE
                """,
                (original_tx,),
            )
            affected = cur.rowcount or 0
        conn.commit()
        for uid in user_ids:
            invalidate_vip_cache(uid)
        if affected:
            logger.warning("撤销权益 original_tx=%s 影响 %s 行 原因=%s",
                           original_tx, affected, reason or "未注明")
    except Exception as exc:  # noqa: BLE001
        logger.error("撤销权益失败 original_tx=%s: %s", original_tx, exc)
        return 0
    finally:
        conn.close()
    return affected


def handle_apple_notification(payload: dict) -> dict:
    """处理一条已验签的 ASN V2 通知。幂等：同 notificationUUID 只处理一次。"""
    ntype = payload.get("notificationType") or ""
    subtype = payload.get("subtype") or ""
    nid = payload.get("notificationUUID") or payload.get("notificationId") or ""

    data = payload.get("data") or {}
    signed_tx = data.get("signedTransactionInfo")
    tx = _decode_signed_payload(signed_tx)
    original_tx = (tx.get("originalTransactionId")
                   or data.get("originalTransactionId") or "")
    bid = data.get("bundleId") or ""

    result = {
        "notification_type": ntype,
        "subtype": subtype,
        "original_transaction_id": original_tx,
        "action": "ignored",
        "detail": "",
    }

    # ---- 幂等：已处理过则直接返回 ----
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT action FROM iap_notifications WHERE notification_id = %s", (nid,)
            )
            row = cur.fetchone()
            if row:
                result["action"] = row[0]
                result["detail"] = "重复通知，已跳过"
                return result
    finally:
        conn.close()

    # ---- 分派 ----
    if ntype in NOTIFY_REVOKE_TYPES:
        n = revoke_by_original_tx(original_tx, reason=f"{ntype}/{subtype}")
        result["action"] = "revoked"
        result["detail"] = f"撤销 {n} 条权益记录"
    elif ntype in NOTIFY_GRANT_TYPES:
        if not original_tx:
            result["detail"] = "缺少 originalTransactionId，无法发放"
        else:
            expires_ms = tx.get("expiresDate")
            expires_at = (datetime.fromtimestamp(int(expires_ms) / 1000, tz=timezone.utc)
                          if expires_ms else None)
            product_id = tx.get("productId")
            transaction_id = tx.get("transactionId")
            ok = _grant_or_extend(original_tx, product_id, transaction_id,
                                  expires_at, bid, ntype)
            result["action"] = "granted" if ok else "grant_failed"
            result["detail"] = f"到期时间={expires_at.isoformat() if expires_at else '永久'}"
    else:
        result["detail"] = "无需处理"

    # ---- 落库（幂等记录） ----
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO iap_notifications
                      (notification_id, notification_type, subtype,
                       original_transaction_id, action, payload, received_at)
                    VALUES (%s,%s,%s,%s,%s,%s,NOW())
                    ON CONFLICT (notification_id) DO NOTHING
                    """,
                    (nid, ntype, subtype, original_tx, result["action"],
                     json.dumps(payload, ensure_ascii=False)[:8000]),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning("通知落库失败（不影响处理结果）: %s", exc)

    return result


def _grant_or_extend(original_tx: str, product_id: str, transaction_id: str,
                     expires_at, bundle_id: str, source: str) -> bool:
    """按 original_transaction_id 发放或延长权益（找不到归属用户则只记流水）。

    通知里没有 user_id，只能靠 original_transaction_id 反查已有权益记录；
    查不到说明这笔订阅尚未与账号关联（例如用户还没登录就购买），
    此时仅记录交易，后续客户端上报 receipt 时会补发权益。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT user_id FROM user_entitlements WHERE original_transaction_id = %s LIMIT 1",
                (original_tx,),
            )
            row = cur.fetchone()
            user_id = row[0] if row else None

            cur.execute(
                """
                INSERT INTO iap_transactions
                  (user_id, platform, environment, transaction_id, original_transaction_id,
                   product_id, expires_date, raw, created_at)
                VALUES (%s,'ios',%s,%s,%s,%s,%s,%s,NOW())
                ON CONFLICT (platform, transaction_id) DO NOTHING
                """,
                (user_id, source, transaction_id, original_tx, product_id,
                 expires_at, json.dumps({"bundleId": bundle_id})),
            )

            if user_id is None:
                logger.info("通知 %s: original_tx=%s 尚未关联用户，仅记流水", source, original_tx)
                conn.commit()
                return False

            cur.execute(
                """
                UPDATE user_entitlements
                   SET expires_at = %s, product_id = %s,
                       is_active = TRUE, updated_at = NOW()
                 WHERE user_id = %s AND original_transaction_id = %s
                """,
                (expires_at, product_id, user_id, original_tx),
            )
            if (cur.rowcount or 0) == 0:
                cur.execute(
                    """
                    INSERT INTO user_entitlements
                      (user_id, platform, source, product_id, original_transaction_id,
                       expires_at, is_active, created_at, updated_at)
                    VALUES (%s,'ios','apple_iap',%s,%s,%s,TRUE,NOW(),NOW())
                    ON CONFLICT (user_id, platform, source, original_transaction_id) DO NOTHING
                    """,
                    (user_id, product_id, original_tx, expires_at),
                )
        conn.commit()
        invalidate_vip_cache(user_id)
        return True
    except Exception as exc:  # noqa: BLE001
        logger.error("发放/续期失败 original_tx=%s: %s", original_tx, exc)
        return False
    finally:
        conn.close()


# ============ App Store Server API（用 API 密钥主动查订阅状态） ============
# 与「客户端上报收据」和「Apple 推送通知」互补的第三条路：
# 服务端可主动问 Apple 这笔订阅现在到底有效吗。用途：
#   · 用户说"我买了但没会员"→ 自助校正
#   · 通知丢失时的兜底对账
#   · 不信任客户端收据，以 Apple 为准
#
# 需要 3 个信息：Key ID、Issuer ID、.p8 私钥文件路径（均走环境变量）。
# 私钥是敏感文件：不要入库、权限设 600。

APP_STORE_API_PROD = "https://api.storekit.itunes.apple.com"
APP_STORE_API_SANDBOX = "https://api.storekit-sandbox.itunes.apple.com"

# App Store Server API 的订阅状态
SUB_ACTIVE = 1
SUB_EXPIRED = 2
SUB_BILLING_RETRY = 3
SUB_GRACE_PERIOD = 4
SUB_REVOKED = 5


def _b64url_no_pad(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _apple_api_token() -> str:
    """用 .p8 私钥签出 App Store Server API 的 JWT（ES256）。"""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import load_pem_private_key

    key_id = os.getenv("BR_APPLE_KEY_ID", "").strip()
    issuer = os.getenv("BR_APPLE_ISSUER_ID", "").strip()
    key_path = os.getenv("BR_APPLE_PRIVATE_KEY_PATH", "").strip()
    bundle_id = os.getenv("BR_APPLE_BUNDLE_ID", "com.globalbreeze.radio").strip()

    missing = [n for n, v in (("BR_APPLE_KEY_ID", key_id),
                              ("BR_APPLE_ISSUER_ID", issuer),
                              ("BR_APPLE_PRIVATE_KEY_PATH", key_path)) if not v]
    if missing:
        raise RuntimeError("缺少 App Store API 配置: " + ", ".join(missing))
    if not os.path.exists(key_path):
        raise RuntimeError(f"私钥文件不存在: {key_path}")

    with open(key_path, "r", encoding="utf-8") as f:
        key = load_pem_private_key(f.read().encode("utf-8"), password=None)

    now = int(time.time())
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {"iss": issuer, "iat": now, "exp": now + 3000,
               "aud": "appstoreconnect-v1", "bid": bundle_id}
    signing_input = (
        _b64url_no_pad(json.dumps(header, separators=(",", ":")).encode())
        + "." + _b64url_no_pad(json.dumps(payload, separators=(",", ":")).encode())
    )
    sig = key.sign(signing_input.encode("ascii"), ec.ECDSA(hashes.SHA256()))
    return signing_input + "." + _b64url_no_pad(sig)


def _apple_api_get(path: str, sandbox: bool = False):
    token = _apple_api_token()
    base = APP_STORE_API_SANDBOX if sandbox else APP_STORE_API_PROD
    req = urllib.request.Request(base + path,
                                 headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        # 沙盒交易打到生产(或反之)会返回 404，自动换环境重试一次
        if e.code == 404 and not sandbox:
            return _apple_api_get(path, sandbox=True)
        raise RuntimeError(f"App Store API HTTP {e.code}: {body[:300]}")


def fetch_subscription_status(original_tx: str) -> dict:
    """查询某笔订阅的当前状态（以 Apple 为准）。"""
    if not original_tx:
        return {"found": False, "message": "缺少 originalTransactionId"}
    try:
        data = _apple_api_get(f"/inApps/v1/subscriptions/{original_tx}")
    except Exception as exc:  # noqa: BLE001
        logger.error("查询订阅状态失败 original_tx=%s: %s", original_tx, exc)
        return {"found": False, "message": str(exc)}

    groups = (data or {}).get("data") or []
    if not groups:
        return {"found": False, "message": "Apple 未返回订阅数据"}

    last = (groups[0].get("lastTransactions") or [{}])[0]
    info = last.get("transactionInfo") or {}
    renewal = last.get("renewalInfo") or {}
    exp_ms = info.get("expiresDate")
    return {
        "found": True,
        "status": last.get("status"),
        "expires_at": (datetime.fromtimestamp(int(exp_ms) / 1000, tz=timezone.utc)
                       if exp_ms else None),
        "product_id": info.get("productId") or renewal.get("productId"),
    }


def sync_entitlement_from_app_store(user_id, original_tx: str) -> dict:
    """以 Apple 的权威状态校正本地权益。

    状态映射：1 生效 / 4 宽限期 → 保持会员；2 过期 / 3 扣款重试 / 5 已撤销 → 撤销。
    """
    res = fetch_subscription_status(original_tx)
    if not res.get("found"):
        return {"ok": False, "vip": False, "message": res.get("message", "查不到订阅")}

    status = res.get("status")
    if status in (SUB_ACTIVE, SUB_GRACE_PERIOD):
        ok = _grant_or_extend(original_tx, res.get("product_id") or "", "",
                              res.get("expires_at"), "", "app_store_api")
        return {
            "ok": ok, "vip": bool(ok), "status": status,
            "expires_at": res["expires_at"].isoformat() if res.get("expires_at") else None,
        }

    n = revoke_by_original_tx(original_tx, reason=f"app_store_api_status_{status}")
    return {"ok": True, "vip": False, "status": status, "revoked": n}


# ============ Apple IAP 校验与发放 ============
def _post_json(url: str, payload: dict, timeout: int = 15) -> dict:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def verify_apple_receipt(receipt_data: str, shared_secret: str = ""):
    """校验 Apple 收据；沙盒收据（21007）自动回落到沙盒环境。"""
    payload = {"receipt-data": receipt_data, "exclude-old-transactions": True}
    if shared_secret:
        payload["password"] = shared_secret

    result = _post_json(APPLE_PRODUCTION_URL, payload)
    env = "production"
    if result.get("status") == 21007:
        result = _post_json(APPLE_SANDBOX_URL, payload)
        env = "sandbox"
    return result, env


def grant_from_apple(user_id: int, result: dict, env: str) -> dict:
    """从 Apple 校验结果中提取最新订阅交易并写入账号级权益。"""
    status = result.get("status")
    if status != 0:
        return {"ok": False, "status": status, "message": f"Apple 校验失败 status={status}"}

    latest = result.get("latest_receipt_info") or []
    if isinstance(latest, dict):
        latest = [latest]

    best = None
    for item in latest:
        exp_ms = item.get("expires_date_ms")
        exp = int(exp_ms) / 1000 if exp_ms else None
        if best is None or (exp or 0) > (best.get("_exp") or 0):
            best = dict(item)
            best["_exp"] = exp or 0

    if not best:
        return {"ok": False, "status": status, "message": "收据中没有订阅交易记录"}

    product_id = best.get("product_id")
    transaction_id = best.get("transaction_id")
    original_tx = best.get("original_transaction_id") or transaction_id
    expires_at = (
        datetime.fromtimestamp(best["_exp"], tz=timezone.utc) if best.get("_exp") else None
    )

    # 加固：收据里的最新订阅已过期 → 不发放，并撤销历史权益。
    # 否则用户拿一份旧收据反复上报就能"续命"（has_vip 判的是 expires_at > NOW，
    # 但仍需显式撤销，避免别的路径残留 is_active=TRUE）。
    if expires_at is not None and expires_at <= datetime.now(timezone.utc):
        revoke_by_original_tx(original_tx, reason="receipt_expired")
        return {
            "ok": False, "status": status, "vip": False,
            "message": "订阅已过期，请续订后重新校验",
        }

    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO iap_transactions
                      (user_id, platform, environment, transaction_id, original_transaction_id,
                       product_id, expires_date, raw, created_at)
                    VALUES (%s,'ios',%s,%s,%s,%s,%s,%s,NOW())
                    ON CONFLICT (platform, transaction_id) DO NOTHING
                    """,
                    (
                        user_id, env, transaction_id, original_tx, product_id, expires_at,
                        json.dumps(result, ensure_ascii=False)[:8000],
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO user_entitlements
                      (user_id, platform, source, product_id, original_transaction_id,
                       expires_at, is_active, created_at, updated_at)
                    VALUES (%s,'ios','apple_iap',%s,%s,%s,TRUE,NOW(),NOW())
                    ON CONFLICT (user_id, platform, source, original_transaction_id)
                    DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                  product_id = EXCLUDED.product_id,
                                  is_active  = TRUE,
                                  updated_at = NOW()
                    """,
                    (user_id, product_id, original_tx, expires_at),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("发放权益失败: %s", exc)
        return {"ok": False, "status": status, "message": f"写入权益失败: {exc}"}

    invalidate_vip_cache(user_id)
    return {
        "ok": True,
        "vip": True,
        "product_id": product_id,
        "expires_at": expires_at.isoformat() if expires_at else None,
        "environment": env,
    }


def redeem_invite_code(user_id: int, code: str, request: Optional[Request] = None) -> dict:
    """用邀请码兑换免费 VIP（服务端真实发放，账号级）。

    流程：原子认领邀请码（used_count+1，仅当有效/启用/未超额/未过期）
    → 计算到期时间（不缩短用户已有的有效会员，已永久会员保持永久）
    → UPSERT user_entitlements(is_active=TRUE) → 失效 VIP 缓存。
    返回 {ok, vip, expires_at, message}。
    """
    code = (code or "").strip().upper()
    if not code:
        return {"ok": False, "message": "请输入邀请码"}
    try:
        platform = get_client_platform(request) if request is not None else "web"
    except Exception:  # noqa: BLE001
        platform = "web"

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1) 原子认领：仅当 code 有效、启用、未超额、未过期时才递增
            cur.execute(
                """
                UPDATE invite_codes
                SET used_count = used_count + 1
                WHERE code = %s
                  AND active = TRUE
                  AND used_count < quota
                  AND (expires_at IS NULL OR expires_at > NOW())
                RETURNING vip_days
                """,
                (code,),
            )
            row = cur.fetchone()
            if not row:
                cur.execute("SELECT 1 FROM invite_codes WHERE code = %s", (code,))
                if not cur.fetchone():
                    return {"ok": False, "message": "邀请码无效"}
                return {"ok": False, "message": "邀请码已被使用完毕"}

            vip_days = int(row[0] or 30)

            # 2) 计算新到期时间：不缩短已有的有效会员
            cur.execute(
                "SELECT 1 FROM user_entitlements "
                "WHERE user_id=%s AND is_active=TRUE AND expires_at IS NULL LIMIT 1",
                (user_id,),
            )
            is_permanent = cur.fetchone() is not None
            if is_permanent:
                expires_at = None  # 已永久会员，保持永久
            else:
                cur.execute(
                    "SELECT MAX(expires_at) FROM user_entitlements "
                    "WHERE user_id=%s AND is_active=TRUE AND expires_at > NOW()",
                    (user_id,),
                )
                r2 = cur.fetchone()
                latest = r2[0] if r2 and r2[0] else None
                now = datetime.now(timezone.utc)
                base = latest if latest and latest > now else now
                expires_at = base + timedelta(days=vip_days)

            # 3) 写入/续期账号级权益（original_transaction_id 用邀请码，保证唯一索引不冲突）
            cur.execute(
                """
                INSERT INTO user_entitlements
                  (user_id, platform, source, product_id, original_transaction_id,
                   ref_code, expires_at, is_active, created_at, updated_at)
                VALUES (%s, %s, 'invite_code', %s, %s, %s, %s, TRUE, NOW(), NOW())
                ON CONFLICT (user_id, platform, source, original_transaction_id)
                DO UPDATE SET expires_at = EXCLUDED.expires_at,
                              ref_code   = EXCLUDED.ref_code,
                              is_active  = TRUE,
                              updated_at = NOW()
                """,
                (user_id, platform, code, "invite:" + code, code, expires_at),
            )
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        logger.error("兑换邀请码失败: %s", exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return {"ok": False, "message": f"兑换失败: {exc}"}
    finally:
        conn.close()

    invalidate_vip_cache(user_id)
    return {
        "ok": True,
        "vip": True,
        "expires_at": expires_at.isoformat() if expires_at else None,
    }
