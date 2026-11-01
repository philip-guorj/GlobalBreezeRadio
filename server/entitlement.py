#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BR 会员权益（entitlement）模块 —— 方案 B

策略（方案 A，全平台门控）：
  - 所有平台（iOS + Android + Web）：完整门控（搜索/分类限量、收藏云同步、AI 需 VIP）
  - 权益有两种归属（App Store 5.1.1(v)：购买不得强制注册）：
      ① 账号级 user_entitlements（已登录购买，多设备同步）
      ② 设备级 device_entitlements（未登录直接购买，本设备有效；
         登录后由 attach_device_subscription_to_user() 迁移到账号）
  - 游客未购买 → 非会员

对外接口:
  resolve_access(request, platform_q, device_id)  -> 当前请求的权益上下文
  require_vip(access, feature)          -> 非会员且在受限平台则抛 402
  check_and_consume_ai_quota(...)       -> AI 配额/门控
  verify_apple_receipt(receipt, secret) -> 校验 Apple 收据
  grant_from_apple(user_id, result, env)-> 写入账号级权益
  grant_device_from_apple(device_id, ...)-> 写入设备级权益
  attach_device_subscription_to_user(...)-> 设备级权益迁移到账号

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
    "ai_daily": 5,    # （保留字段；全平台门控后 AI 由 VIP 直接门控，非会员 402）
}

# 豁免平台：无（全平台统一门控，含 Android）
EXEMPT_PLATFORMS = set()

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

    条件：总开关已打开（方案 A 全平台门控，EXEMPT_PLATFORMS 已清空）。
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


def get_vip_source(user_id: Optional[int]) -> Optional[str]:
    """当前门控「那条」权益的 source（用于前端区分 试用/付费/后台赠送）。

    取值规则：永久会员看永久行的 source；否则看到期最晚（MAX(expires_at)）那条的 source。
    无有效权益 / 未登录 → None。典型：仅试用期 → 'trial'；付费订阅 → 'apple_iap'/'wechat_pay'。
    """
    if not user_id:
        return None
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT source FROM user_entitlements
                    WHERE user_id = %s AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    ORDER BY (expires_at IS NOT NULL) ASC, expires_at DESC NULLS LAST
                    LIMIT 1
                    """,
                    (user_id,),
                )
                row = cur.fetchone()
                return row[0] if row else None
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning("get_vip_source 查询失败: %s", exc)
        return None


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
            try:
                cur.execute("SAVEPOINT sp_uid")
                cur.execute(
                    "SELECT user_id FROM br_active_tokens WHERE token=%s",
                    (token,),
                )
                row = cur.fetchone()
            except Exception:  # noqa: BLE001
                # 迁移未执行 → 回退到单 token（否则 VIP 判定会静默失效）
                cur.execute("ROLLBACK TO SAVEPOINT sp_uid")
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


def resolve_access(request: Request, platform_q: Optional[str] = None,
                   device_id: Optional[str] = None) -> dict:
    """返回当前请求的权益上下文。

    device_id（可选）：未登录用户查询设备级权益用（App Store 5.1.1(v)
    要求允许匿名购买，权益先挂设备，登录后可迁移到账号）。
    """
    platform = get_client_platform(request, platform_q)
    uid = get_user_id_from_request(request)
    exp, permanent = get_vip_expire(uid)

    vip = has_vip(uid)
    vip_source = get_vip_source(uid)
    device_level = False
    if not uid and device_id:
        # 未登录：退回到设备级权益（匿名购买）
        dev_exp, dev_perm = get_device_vip_expire(device_id)
        if dev_perm or dev_exp is not None:
            vip = True
            device_level = True
            exp, permanent = dev_exp, dev_perm
            vip_source = vip_source or "device"

    return {
        "user_id": uid,
        "platform": platform,
        "logged_in": uid is not None,
        "vip": vip,
        "device_level": device_level,
        "device_id": (device_id or "") if device_level else None,
        "enforced": is_enforced(platform),
        "free_limits": dict(FREE_LIMITS),
        # 会员到期时间（ISO 字符串；永久会员为 None，用 vip_permanent 区分）
        "expires_at": exp.isoformat() if exp else None,
        "vip_permanent": permanent,
        # 门控权益来源：'trial'（7天免费体验）/ 'apple_iap' / 'wechat_pay' / 'invite_code' / 'manual' / None
        "vip_source": vip_source,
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


# ============ AI 配额（全平台成本控制兜底） ============
def _ai_quota_key(access: dict, device_id: Optional[str] = None) -> str:
    uid = access.get("user_id")
    if uid:
        return f"user:{uid}"
    return f"dev:{device_id or 'anon'}"


def check_and_consume_ai_quota(access: dict, device_id: Optional[str] = None) -> dict:
    """AI 访问判定（方案 A 全平台门控）：
    - 会员：放行
    - 非会员：直接 402（需 VIP，全平台统一）
    - 配额表仅作成本控制兜底（VIP 已放行；DB 异常时放行不阻断）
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
    # ⚠️ JWS 的 ES256 签名是裸 r||s（各 32 字节），cryptography 的 ECDSA verify
    # 只认 DER 编码 —— 必须 encode_dss_signature(r, s) 转换，否则 InvalidSignature。
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    sig_raw = _b64url_decode(parts[2])
    if sig_raw[:1] == b"\x30":  # 已是 DER（兼容测试用假包）
        der_sig = sig_raw
    else:
        if len(sig_raw) != 64:
            raise ValueError(f"ES256 签名长度异常: {len(sig_raw)}（应为 64 字节 r||s）")
        der_sig = encode_dss_signature(
            int.from_bytes(sig_raw[:32], "big"),
            int.from_bytes(sig_raw[32:], "big"),
        )
    try:
        leaf.public_key().verify(
            der_sig, signing_input, ec.ECDSA(hashes.SHA256())
        )
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"JWS 签名校验失败: {exc!r}") from exc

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
            # 同步撤销设备级权益（5.1.1(v)：匿名购买的设备级权益也须随
            # 退款/过期被撤销；device_entitlements 表未建时忽略）
            try:
                affected += revoke_device_by_original_tx(original_tx, reason)
            except Exception:
                pass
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
                                  expires_at, bid,
                                  (data.get("environment") or "Sandbox"), ntype)
            # 同步延长设备级权益（匿名购买场景：通知里没有 user_id，
            # 若订阅挂在 device_entitlements 上，续期也要落到设备级）
            try:
                _grant_or_extend_device(original_tx, product_id, transaction_id,
                                        expires_at, bid,
                                        (data.get("environment") or "Sandbox"), ntype)
            except Exception:
                pass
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
                     expires_at, bundle_id: str, environment: str, source: str) -> bool:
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
                (user_id, environment, transaction_id, original_tx, product_id,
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


def _grant_or_extend_device(original_tx: str, product_id: str, transaction_id: str,
                            expires_at, bundle_id: str, environment: str,
                            source: str) -> bool:
    """按 original_transaction_id 延长设备级权益（匿名购买场景的续期/退款兜底）。

    通知里没有 device_id，只能靠 original_transaction_id 反查
    device_entitlements；查不到说明该订阅不是设备级购买（账号级），直接返回。
    """
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT device_id FROM device_entitlements
                 WHERE original_transaction_id = %s AND device_id IS NOT NULL
                """,
                (original_tx,),
            )
            devs = [r[0] for r in cur.fetchall()]
            if not devs:
                return False
            cur.execute(
                """
                UPDATE device_entitlements
                   SET expires_at = %s, product_id = %s,
                       is_active = TRUE, updated_at = NOW()
                 WHERE original_transaction_id = %s
                """,
                (expires_at, product_id, original_tx),
            )
        conn.commit()
        for d in devs:
            invalidate_device_cache(d)
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("设备级权益续期失败 original_tx=%s: %s", original_tx, exc)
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
    """校验 Apple 收据；沙盒收据（21007）自动回落到沙盒环境。

    兜底：verifyReceipt 偶发不可达（境外超时）或 status!=0 时，
    本地解码 legacy 收据拿 original_transaction_id，
    再走 App Store Server API（p8 签名，本路径已实测稳定）发放。
    兜底成功时合成一个 verifyReceipt 形状的 result（status=0 + latest_receipt_info），
    上层 grant_from_apple 无需感知差异。
    """
    # 防御：base64 里混入换行/空白会让 verifyReceipt 回 21002
    receipt_data = "".join((receipt_data or "").split())
    logger.info(
        "Apple verify 开始: receipt_len=%s secret_len=%s",
        len(receipt_data), len(shared_secret),
    )
    payload = {"receipt-data": receipt_data, "exclude-old-transactions": True}
    if shared_secret:
        payload["password"] = shared_secret

    result, env = None, "production"
    # 生产 -> 沙盒，各自重试一次（境内云服务器连 Apple 偶发超时）
    for url, e in ((APPLE_PRODUCTION_URL, "production"), (APPLE_SANDBOX_URL, "sandbox")):
        for attempt in (1, 2):
            try:
                result = _post_json(url, payload, timeout=8)
                env = e
                logger.info(
                    "Apple verify 响应(%s 第%s次): status=%s", e, attempt, result.get("status")
                )
                break
            except Exception as exc:  # noqa: BLE001
                logger.warning("Apple verify 请求失败(第%s次, %s): %r", attempt, e, exc)
                result = None
        if result is not None and result.get("status") == 0:
            break
        if result is not None and result.get("status") == 21007:
            continue  # 应去沙盒环境
        if result is not None and result.get("status") not in (0,):
            # 收据确实被拒（非环境问题）——试另一个环境一次，不行就兜底
            continue
        if result is not None:
            break

    if result is not None and result.get("status") == 0:
        return result, env

    # ---------- 兜底：本地解码收据 → App Store Server API ----------
    fb = _grant_via_app_store_api(receipt_data)
    if fb and fb.get("status") == 0:
        logger.info("Apple verify 走 App Store Server API 兜底成功")
        return fb.get("result"), "app_store_api"
    logger.warning(
        "Apple verify 最终失败: 生产/沙盒均未通过，兜底结果=%s", fb
    )
    # 返回最后一次的结果让上层给出明确错误
    return (result or {"status": -1}), env


def _decode_legacy_receipt(receipt_data: str):
    """解码 legacy 收据（base64 plist），提取订阅交易行。不信任其内容，只用于定位交易。"""
    receipt_data = "".join((receipt_data or "").split())
    out = []
    try:
        import base64, plistlib
        raw = base64.b64decode(receipt_data)
        payload = plistlib.loads(raw, fmt=None)
        receipt = payload.get("receipt", payload) if isinstance(payload, dict) else {}
        in_app = receipt.get("in_app") or []
        for it in in_app:
            if not isinstance(it, dict):
                continue
            out.append({
                "transaction_id": str(it.get("transaction_id") or ""),
                "original_transaction_id": str(
                    it.get("original_transaction_id") or it.get("transaction_id") or ""
                ),
                "product_id": it.get("product_id") or "",
            })
    except Exception as exc:  # noqa: BLE001
        logger.warning("本地解码收据失败: %r", exc)
    return out


def _grant_via_app_store_api(receipt_data: str):
    """verifyReceipt 失败时的兜底：收据里拿 original_transaction_id → 查权威状态。

    返回 {"status": 0/其他, "result": <合成 verifyReceipt 形状>} 或 None。
    """
    items = _decode_legacy_receipt(receipt_data)
    logger.info("兜底: 本地解码收据得到 %s 条交易", len(items))
    if not items:
        return None
    best = next((i for i in items if i.get("original_transaction_id")), None)
    if not best:
        logger.warning("兜底: 交易列表无 original_transaction_id: %s", items)
        return None
    try:
        res = fetch_subscription_status(best["original_transaction_id"])
        logger.info(
            "兜底: App Store API 返回 found=%s status=%s", res.get("found"), res.get("status")
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("兜底查询 App Store Server API 失败: %r", exc)
        return {"status": -2}
    if not res.get("found"):
        logger.warning("兜底: Apple 未返回订阅数据 (%s)", res.get("message", ""))
        return {"status": -2}
    exp = res.get("expires_at")
    if exp is None:
        logger.warning("兜底: 订阅数据缺 expires_at: %s", res)
        return {"status": -2}
    info = {
        "product_id": res.get("product_id"),
        "transaction_id": best["original_transaction_id"],
        "original_transaction_id": best["original_transaction_id"],
        "expires_date_ms": str(int(exp.timestamp() * 1000)),
    }
    # status 映射为发放语义：1=有效/2=宽限期 → 视为 status 0 由上层发放；
    # 其余（过期/撤销）返回 Apple 認为 status!=0 的形状让上层 400，保护安全
    if res.get("status") in (SUB_ACTIVE, SUB_GRACE_PERIOD):
        logger.info(
            "兜底成功: product=%s original_tx=%s expires=%s",
            res.get("product_id"), best["original_transaction_id"], exp,
        )
        return {"status": 0, "result": {"status": 0, "latest_receipt_info": [info]}}
    logger.warning("兜底: 订阅状态不放行(status=%s)，撤销历史权益", res.get("status"))
    return {"status": res.get("status")}


def grant_from_apple(user_id: int, result: dict, env: str, device_id: str = "") -> dict:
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
    # ⚠️ 沙箱例外：Apple 沙箱把试用期/续期压缩为分钟级（1 周 = 3 分钟），
    # 开发者每次上报时收据必然"已过期"。沙箱收据对外放行 24h 便于联调；
    # 生产环境不受影响（真实用户收据来自生产 In-App 环境）。
    if env == "sandbox" and expires_at is not None:
        sandbox_min = datetime.now(timezone.utc) + timedelta(hours=24)
        if expires_at < sandbox_min:
            expires_at = sandbox_min
    now_tz = datetime.now(timezone.utc)
    if expires_at is not None and expires_at <= now_tz and env != "sandbox":
        revoke_by_original_tx(original_tx, reason="receipt_expired")
        return {
            "ok": False, "status": status, "vip": False,
            "message": "订阅已过期，请续订后重新校验",
        }

    try:
        conn = get_conn()
        _old_uid = None   # 换绑时记录被转移的旧账号，commit 后清缓存用
        try:
            with conn.cursor() as cur:
                # ==== 订阅绑定（防收据转播）：一笔订阅只属于一个账号 ====
                # 收据可被任意账号重复上报（尤其沙箱收据场景），若不绑定归属，
                # 换账号点「恢复已购」就能白拿会员。
                # 换绑例外：同一台设备（device_id 一致）上切换我们的 App 账号是
                # 合法场景（用户重新注册/换号），允许转移归属；跨设备上报
                # （收据被泄露给他人）仍一律拒绝。
                cur.execute(
                    """
                    SELECT user_id FROM iap_transactions
                     WHERE platform='ios' AND original_transaction_id=%s
                       AND user_id IS NOT NULL LIMIT 1
                    """,
                    (original_tx,),
                )
                r = cur.fetchone()
                if r is not None:
                    _old_uid = r[0]

                if _old_uid is not None and _old_uid != user_id:
                    cur.execute(
                        """
                        SELECT device_id FROM iap_transactions
                         WHERE platform='ios' AND original_transaction_id=%s
                           AND device_id IS NOT NULL AND device_id <> ''
                         ORDER BY created_at DESC LIMIT 1
                        """,
                        (original_tx,),
                    )
                    d = cur.fetchone()
                    bound_dev = d[0] if d else None
                    if (bound_dev and device_id
                            and device_id == bound_dev):
                        # 同设备换绑：旧账号权益立即失效（一笔订阅同时只归属一人）
                        cur.execute(
                            """
                            UPDATE user_entitlements
                               SET is_active=FALSE, updated_at=NOW()
                             WHERE platform='ios' AND original_transaction_id=%s
                               AND user_id=%s
                            """,
                            (original_tx, _old_uid),
                        )
                        logger.info("订阅 %s 换绑：user %s -> %s（同设备）",
                                    original_tx, _old_uid, user_id)
                    else:
                        logger.info(
                            "订阅 %s 拒绝跨账号上报：user %s -> %s（device 不匹配）",
                            original_tx, _old_uid, user_id)
                        return {
                            "ok": False, "status": status, "vip": False,
                            "message": "该订阅已绑定其他账号，如需换绑请联系客服",
                        }
                # ⚠️ raw 只留关键字段：整个 result 里带 ~5KB 的已签名 receipt 串，
                # 截断到 8000 会切在字符串中间 → JSON 畸形 → INSERT 失败（曾导致所有
                # 购买校验都 400 的根因）。
                slim = {
                    "environment": result.get("environment"),
                    "status": result.get("status"),
                    "latest_receipt_info": result.get("latest_receipt_info"),
                    "pending_renewal_info": result.get("pending_renewal_info"),
                }
                cur.execute(
                    """
                    INSERT INTO iap_transactions
                      (user_id, platform, environment, transaction_id, original_transaction_id,
                       product_id, expires_date, raw, device_id, created_at)
                    VALUES (%s,'ios',%s,%s,%s,%s,%s,%s,%s,NOW())
                    ON CONFLICT (platform, transaction_id) DO NOTHING
                    """,
                    (
                        user_id, env, transaction_id, original_tx, product_id, expires_at,
                        json.dumps(slim, ensure_ascii=False)[:8000],
                        (device_id or "")[:64],
                    ),
                )
                # 归属归一：本订阅所有交易行归属当前账号（换绑/补绑匿名行一并处理）；
                # device 只在提供时写入（通知路径没有设备信息，不能清掉已有值）
                cur.execute(
                    """
                    UPDATE iap_transactions
                       SET user_id=%s,
                           device_id=COALESCE(NULLIF(%s,''), device_id)
                     WHERE platform='ios' AND original_transaction_id=%s
                    """,
                    (user_id, (device_id or "")[:64], original_tx),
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
                # 同一时刻一笔订阅只激活一个账号：撤销其他账号的该订阅权益
                cur.execute(
                    """
                    UPDATE user_entitlements
                       SET is_active=FALSE, updated_at=NOW()
                     WHERE platform='ios' AND original_transaction_id=%s
                       AND user_id <> %s
                    """,
                    (original_tx, user_id),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("发放权益失败: %s", exc)
        return {"ok": False, "status": status, "message": f"写入权益失败: {exc}"}

    invalidate_vip_cache(user_id)
    if _old_uid is not None and _old_uid != user_id:
        invalidate_vip_cache(_old_uid)
    return {
        "ok": True,
        "vip": True,
        "product_id": product_id,
        "expires_at": expires_at.isoformat() if expires_at else None,
        "environment": env,
    }


def invite_window_days() -> int:
    """邀请码可用窗口（天）：仅在会员到期前 N 日内允许兑换，默认 3 天。

    运营规则：邀请码是「到期续期福利」，不是「叠加囤时长」的手段，
    故不允许会员在有效期还很远时连续兑换。可用环境变量 BR_INVITE_WINDOW_DAYS 覆盖。

    注意：**付费订阅（Apple IAP / 微信）不受此限制**——那两条发放路径
    （grant_from_apple / 微信支付发放）不经本模块，随时可购买续费。
    """
    raw = os.getenv("BR_INVITE_WINDOW_DAYS", "3").strip()
    try:
        days = int(raw)
    except (TypeError, ValueError):
        days = 3
    return max(0, days)


def _coerce_exp(v):
    """把 ISO 字符串/None 统一成 datetime（解析失败返回 None，交由调用方回退查库）。"""
    if v is None or isinstance(v, datetime):
        return v
    try:
        s = str(v).strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        return datetime.fromisoformat(s)
    except (ValueError, TypeError):
        return None


def get_invite_eligibility(user_id: Optional[int],
                           expires_at=None, permanent: Optional[bool] = None) -> dict:
    """判断该账号当前能否使用邀请码。

    expires_at / permanent 可由调用方传入 resolve_access() 已经查到的结果，
    省掉一次 DB 查询（/me/entitlement 属高频接口）；不传或解析失败则自行查库。

    返回 {eligible, reason, days_left, permanent, message}
      reason: ok            —— 可用（非会员 / 已过期 / 剩余 ≤ 窗口）
              not_logged_in —— 未登录
              permanent     —— 永久会员（无到期日，永远不在窗口内）
              too_early     —— 有效会员但剩余时长 > 窗口
    """
    window = invite_window_days()
    if not user_id:
        return {
            "eligible": False, "reason": "not_logged_in", "days_left": None,
            "permanent": False, "message": "请先登录后再使用邀请码",
        }

    if permanent is None:
        exp, permanent = get_vip_expire(user_id)
    else:
        permanent = bool(permanent)
        exp = _coerce_exp(expires_at)
        # 只有「传了到期时间却解析不出来」才回退查库；
        # (None, False) 是「非会员/已过期」的正常表达，不该多查一次。
        if expires_at is not None and exp is None:
            exp, permanent = get_vip_expire(user_id)
    if permanent:
        return {
            "eligible": False, "reason": "permanent", "days_left": None,
            "permanent": True, "message": "你已是永久会员，无需使用邀请码",
        }
    if exp is None:
        # 非会员 / 会员已过期：随时可用
        return {"eligible": True, "reason": "ok", "days_left": 0.0,
                "permanent": False, "message": ""}

    now = datetime.now(timezone.utc)
    remain = (exp - now).total_seconds() / 86400.0
    if remain <= window:
        return {"eligible": True, "reason": "ok", "days_left": max(remain, 0.0),
                "permanent": False, "message": ""}

    # 向上取整展示，避免「还剩 3.1 天」被说成 3 天
    days_left = int(remain) + (1 if remain % 1 else 0)
    return {
        "eligible": False, "reason": "too_early",
        "days_left": round(remain, 2), "permanent": False,
        "message": f"会员还剩 {days_left} 天到期，"
                   f"到期前 {window} 天内才能使用邀请码续期",
    }


def redeem_invite_code(user_id: int, code: str, request: Optional[Request] = None) -> dict:
    """用邀请码兑换免费 VIP（服务端真实发放，账号级）。

    流程：资格校验（未登录/永久会员/剩余时长超出窗口 → 拒绝，且**不消耗邀请码**）
    → 同一码防重复使用 → 原子认领邀请码（used_count+1，仅当有效/启用/未超额/未过期）
    → 计算到期时间（不缩短用户已有的有效会员，已永久会员保持永久）
    → UPSERT user_entitlements(is_active=TRUE) → 失效 VIP 缓存。
    返回 {ok, vip, expires_at, message, reason}。
    """
    code = (code or "").strip().upper()
    if not code:
        return {"ok": False, "reason": "empty", "message": "请输入邀请码"}
    try:
        platform = get_client_platform(request) if request is not None else "web"
    except Exception:  # noqa: BLE001
        platform = "web"

    # ---- 0) 资格校验必须放在认领邀请码之前 ----
    # 否则「不满足条件」也会把 used_count 加掉，用户白白损失一次额度。
    elig = get_invite_eligibility(user_id)
    if not elig.get("eligible"):
        return {
            "ok": False,
            "reason": elig.get("reason"),
            "days_left": elig.get("days_left"),
            "message": elig.get("message") or "当前不可使用邀请码",
        }

    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 1) 同一邀请码同一用户只能用一次（防「连续使用」的另一面：同码反复刷）
            cur.execute(
                """
                SELECT 1 FROM user_entitlements
                 WHERE user_id = %s AND source = 'invite_code' AND ref_code = %s
                 LIMIT 1
                """,
                (user_id, code),
            )
            if cur.fetchone():
                return {"ok": False, "reason": "already_used_by_you",
                        "message": "该邀请码你已使用过"}

            # 2) 原子认领：仅当 code 有效、启用、未超额、未过期时才递增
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
                    return {"ok": False, "reason": "invalid", "message": "邀请码无效"}
                return {"ok": False, "reason": "exhausted", "message": "邀请码已被使用完毕"}

            vip_days = int(row[0] or 30)

            # 3) 计算新到期时间：不缩短已有的有效会员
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

            # 4) 写入/续期账号级权益（original_transaction_id 用邀请码，保证唯一索引不冲突）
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
        "reason": "ok",
        "vip": True,
        "expires_at": expires_at.isoformat() if expires_at else None,
    }


# ============ 设备级权益（5.1.1(v)：匿名购买支持） ============
# 允许未登录用户在 iOS 上直接购买 IAP，权益先挂在 device_id 上。
# 用户后续注册/登录后可调用 attach_device_subscription() 将设备级权益
# 迁移到账号级，实现多设备同步。

_DEV_CACHE = {}
_DEV_CACHE_TTL = 30
_DEV_LOCK = threading.Lock()


def _dev_cache_get(device_id):
    now = time.time()
    with _DEV_LOCK:
        item = _DEV_CACHE.get(device_id)
        if item and now < item[1]:
            return item[0]
        _DEV_CACHE.pop(device_id, None)
    return None


def _dev_cache_set(device_id, value):
    with _DEV_LOCK:
        _DEV_CACHE[device_id] = (value, time.time() + _DEV_CACHE_TTL)


def invalidate_device_cache(device_id):
    with _DEV_LOCK:
        _DEV_CACHE.pop(device_id, None)


def get_device_vip_expire(device_id):
    """返回设备级 (到期时间 datetime|None, 是否永久 bool)。"""
    if not device_id:
        return (None, False)
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT BOOL_OR(expires_at IS NULL), MAX(expires_at)
                    FROM device_entitlements
                    WHERE device_id = %s AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    """,
                    (device_id,),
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
        logger.warning("get_device_vip_expire 查询失败: %s", exc)
        return (None, False)


def has_device_vip(device_id) -> bool:
    """设备是否为有效会员（任一未过期设备级权益即算 VIP）。"""
    if not device_id:
        return False
    cached = _dev_cache_get(device_id)
    if cached is not None:
        return cached
    vip = False
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT 1 FROM device_entitlements
                    WHERE device_id = %s AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    LIMIT 1
                    """,
                    (device_id,),
                )
                vip = cur.fetchone() is not None
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning("has_device_vip 查询失败（按非会员处理）: %s", exc)
        vip = False
    _dev_cache_set(device_id, vip)
    return vip


def grant_device_from_apple(device_id: str, result: dict, env: str) -> dict:
    """将 Apple 校验结果写入设备级权益（匿名购买路径）。"""
    status = result.get("status")
    if status != 0:
        return {"ok": False, "status": status,
                "message": f"Apple 校验失败 status={status}"}
    if not device_id:
        return {"ok": False, "message": "缺少 device_id，无法发放设备级权益"}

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
        return {"ok": False, "status": status,
                "message": "收据中没有订阅交易记录"}

    product_id = best.get("product_id")
    transaction_id = best.get("transaction_id")
    original_tx = best.get("original_transaction_id") or transaction_id
    expires_at = (
        datetime.fromtimestamp(best["_exp"], tz=timezone.utc)
        if best.get("_exp") else None
    )

    # 沙箱例外同账号路径：沙箱收据 24h 放行
    if env == "sandbox" and expires_at is not None:
        sandbox_min = datetime.now(timezone.utc) + timedelta(hours=24)
        if expires_at < sandbox_min:
            expires_at = sandbox_min
    now_tz = datetime.now(timezone.utc)
    if expires_at is not None and expires_at <= now_tz and env != "sandbox":
        return {
            "ok": False, "status": status, "vip": False,
            "message": "订阅已过期，请续订后重新校验",
        }

    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                # ==== 防收据转播：一笔订阅只归属一个账号/一台设备 ====
                # 收据可能被泄露给他人重复上报；若该订阅已绑定账号或其他设备，拒绝换绑。
                cur.execute(
                    """
                    SELECT user_id, device_id FROM iap_transactions
                     WHERE platform='ios' AND original_transaction_id=%s
                       AND (user_id IS NOT NULL OR COALESCE(device_id,'') <> '')
                     ORDER BY created_at DESC LIMIT 1
                    """,
                    (original_tx,),
                )
                bound = cur.fetchone()
                if bound is not None:
                    bound_uid, bound_dev = bound[0], (bound[1] or "")
                    if bound_uid is not None:
                        logger.info(
                            "设备级上报拒绝：订阅 %s 已绑定账号 uid=%s（device=%s）",
                            original_tx, bound_uid, device_id)
                        return {
                            "ok": False, "status": status, "vip": False,
                            "message": "该订阅已绑定其他账号，如需换绑请联系客服",
                        }
                    if bound_dev and bound_dev != device_id:
                        logger.info(
                            "设备级上报拒绝：订阅 %s 已绑定其他设备 %s（当前 %s）",
                            original_tx, bound_dev, device_id)
                        return {
                            "ok": False, "status": status, "vip": False,
                            "message": "该订阅已绑定其他设备，如需换绑请联系客服",
                        }
                cur.execute(
                    """
                    INSERT INTO iap_transactions
                      (user_id, platform, environment, transaction_id,
                       original_transaction_id, product_id, expires_date,
                       raw, device_id, created_at)
                    VALUES (NULL, 'ios', %s, %s, %s, %s, %s, %s, %s, NOW())
                    ON CONFLICT (platform, transaction_id) DO UPDATE
                    SET device_id = COALESCE(NULLIF(EXCLUDED.device_id, ''),
                                             iap_transactions.device_id),
                        user_id = iap_transactions.user_id
                    """,
                    (env, transaction_id, original_tx, product_id,
                     expires_at,
                     json.dumps({
                         "environment": result.get("environment"),
                         "status": result.get("status"),
                         "latest_receipt_info": result.get("latest_receipt_info"),
                     }, ensure_ascii=False)[:8000],
                     (device_id or "")[:64]),
                )
                cur.execute(
                    """
                    INSERT INTO device_entitlements
                      (device_id, platform, source, product_id,
                       original_transaction_id, expires_at, is_active,
                       created_at, updated_at)
                    VALUES (%s, 'ios', 'apple_iap', %s, %s, %s, TRUE, NOW(), NOW())
                    ON CONFLICT (device_id, platform, source, original_transaction_id)
                    DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                  product_id = EXCLUDED.product_id,
                                  is_active  = TRUE,
                                  updated_at = NOW()
                    """,
                    (device_id, product_id, original_tx, expires_at),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("发放设备级权益失败: %s", exc)
        return {"ok": False, "status": status, "message": f"写入权益失败: {exc}"}

    invalidate_device_cache(device_id)
    return {
        "ok": True,
        "vip": True,
        "device_level": True,
        "product_id": product_id,
        "expires_at": expires_at.isoformat() if expires_at else None,
        "environment": env,
        "original_transaction_id": original_tx,
        "transaction_id": transaction_id,
    }


def revoke_device_by_original_tx(original_tx: str, reason: str = "") -> int:
    """按 original_transaction_id 撤销设备级权益。"""
    if not original_tx:
        return 0
    conn = get_conn()
    affected = 0
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE device_entitlements
                   SET is_active = FALSE, updated_at = NOW()
                 WHERE original_transaction_id = %s AND is_active = TRUE
                """,
                (original_tx,),
            )
            affected = cur.rowcount or 0
        conn.commit()
        if affected:
            logger.warning("撤销设备级权益 original_tx=%s 影响 %s 行 原因=%s",
                           original_tx, affected, reason or "未注明")
    except Exception as exc:  # noqa: BLE001
        logger.error("撤销设备级权益失败 original_tx=%s: %s", original_tx, exc)
        return 0
    finally:
        conn.close()
    return affected


def attach_device_subscription_to_user(device_id: str, user_id: int) -> dict:
    """将设备级权益迁移到账号级（购买后绑定账号，实现多设备同步）。

    流程：
      1. 找出该 device_id 当前所有有效设备级权益（Apple IAP / 微信等所有来源）
      2. 逐条查 user_entitlements 是否已存在（该订阅此前已通过账号购买过）
      3. 若已存在且归属其他账号 → 拒绝（同账号级跨账号防转播策略）
      4. 若不存在 → 从 iap_transactions 取原 original_tx/transaction/product/expires，
         写入 user_entitlements 并失效账号缓存
      5. 设备级记录保留（不清除，供再次打开 App 时判断「已有账号权益」避免重复购买）
      6. 返回 {ok, migrated:[{original_tx, product_id, expires_at}], message}
    """
    device_id = (device_id or "").strip()
    if not device_id:
        return {"ok": False, "migrated": [], "message": "缺少 device_id"}
    if not user_id:
        return {"ok": False, "migrated": [], "message": "请先登录"}

    migrated = []
    try:
        conn = get_conn()
        try:
            with conn.cursor() as cur:
                # 列出该设备所有未过期的设备级权益（含 Apple IAP 与微信通道）
                cur.execute(
                    """
                    SELECT original_transaction_id, product_id, expires_at, source, platform
                    FROM device_entitlements
                    WHERE device_id = %s
                      AND is_active = TRUE
                      AND (expires_at IS NULL OR expires_at > NOW())
                    """,
                    (device_id,),
                )
                rows = cur.fetchall()
                if not rows:
                    return {"ok": True, "migrated": [],
                            "message": "该设备没有待绑定的订阅"}

                for row in rows:
                    orig_tx, product_id, expires_at, src, plat = row[0], row[1], row[2], row[3], row[4]
                    src = src or "apple_iap"
                    plat = plat or "ios"
                    if not orig_tx:
                        continue

                    # 检查该订阅是否已绑定其他账号（防转播）
                    cur.execute(
                        """
                        SELECT user_id FROM user_entitlements
                        WHERE original_transaction_id = %s
                          AND user_id IS NOT NULL
                        LIMIT 1
                        """,
                        (orig_tx,),
                    )
                    r = cur.fetchone()
                    if r is not None and r[0] != user_id:
                        logger.warning(
                            "attach 拒绝跨账号迁移: orig_tx=%s existing_uid=%s target_uid=%s",
                            orig_tx, r[0], user_id)
                        continue  # 跳过该条，继续处理其他条

                    # 从 iap_transactions 取最新 expires（兜底：设备级记录本身已有）
                    cur.execute(
                        """
                        SELECT expires_date FROM iap_transactions
                        WHERE original_transaction_id = %s AND platform = 'ios'
                        ORDER BY created_at DESC LIMIT 1
                        """,
                        (orig_tx,),
                    )
                    tx_row = cur.fetchone()
                    exp_use = (tx_row[0] if tx_row and tx_row[0] else expires_at)

                    # 写入账号级权益
                    cur.execute(
                        """
                        INSERT INTO user_entitlements
                          (user_id, platform, source, product_id,
                           original_transaction_id, expires_at, is_active,
                           created_at, updated_at)
                        VALUES (%s, %s, %s, %s, %s, %s, TRUE, NOW(), NOW())
                        ON CONFLICT (user_id, platform, source, original_transaction_id)
                        DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                      product_id = EXCLUDED.product_id,
                                      is_active  = TRUE,
                                      updated_at = NOW()
                        """,
                        (user_id, plat, src, product_id, orig_tx, exp_use),
                    )
                    # 将 iap_transactions 归属修正为当前账号（补绑）
                    cur.execute(
                        """
                        UPDATE iap_transactions
                           SET user_id = %s
                         WHERE platform = 'ios' AND original_transaction_id = %s
                           AND (user_id IS NULL OR user_id = %s)
                        """,
                        (user_id, orig_tx, user_id),
                    )
                    migrated.append({
                        "original_transaction_id": orig_tx,
                        "product_id": product_id,
                        "expires_at": exp_use.isoformat() if exp_use else None,
                    })

            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.error("attach_device_subscription 失败: %s", exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return {"ok": False, "migrated": migrated,
                "message": f"绑定失败: {exc}"}

    if migrated:
        invalidate_vip_cache(user_id)
        logger.info("设备权益绑定账号成功: device=%s uid=%s 迁移 %d 条",
                    device_id, user_id, len(migrated))
    return {"ok": True, "migrated": migrated,
            "message": f"已绑定 {len(migrated)} 条订阅到账号"}
