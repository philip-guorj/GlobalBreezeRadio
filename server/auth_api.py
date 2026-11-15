#!/usr/bin/env python3
"""
BR 用户认证 API
POST /auth/login    — 邮箱登录（自动注册），绑定设备，返回 token
GET  /auth/check    — 校验 token
POST /auth/logout   — 退出登录
"""

import hashlib
import logging
import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

import psycopg2
import psycopg2.extras
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from db_config import get_db_config, get_conn

app = FastAPI(title="BR Auth API", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

TOKEN_DAYS = 365  # token 有效期
logger = logging.getLogger("auth_api")

# ========== 内存监控 ==========
MEMORY_MB_LIMIT = 256


def _start_memory_monitor():
    def _check():
        while True:
            try:
                with open("/proc/self/status") as f:
                    for line in f:
                        if line.startswith("VmRSS:"):
                            rss_mb = int(line.split()[1]) // 1024
                            if rss_mb > MEMORY_MB_LIMIT:
                                logger.warning(f"[memmon] RSS {rss_mb}MB > {MEMORY_MB_LIMIT}MB，主动退出")
                                os._exit(0)
                            break
            except Exception:
                pass
            time.sleep(60)
    t = threading.Thread(target=_check, daemon=True)
    t.start()
    logger.info(f"[memmon] 已启动，阈值 {MEMORY_MB_LIMIT}MB")


@app.on_event("startup")
def _on_startup():
    _start_memory_monitor()


class LoginRequest(BaseModel):
    name: str = ""
    email: str
    device_id: str = ""
    platform: str = ""   # 客户端平台 ios/android/web（entitlement.js 探测后传入）；空则按 device_id 里的 UA 推断


class TokenCheck(BaseModel):
    token: str


def make_token():
    return secrets.token_hex(32)


def hash_email(email):
    return hashlib.sha256(email.lower().strip().encode()).hexdigest()[:16]


# ============ 7天免费 VIP 体验（注册登录自动发放） ============
TRIAL_DAYS = 7  # 可配：如需调整试用天数改这里（前端倒计时/文案用 getVipRemainingDays 自动适配）


def _infer_platform(device_id):
    """客户端没显式传 platform 时，从 device_id（= 'web-' + UA 前 60 字符）里推断平台。"""
    d = (device_id or "").lower()
    if "iphone" in d or "ipad" in d or "ipod" in d:
        return "ios"
    if "android" in d:
        return "android"
    return "web"


def _activate_pending_xianyu_vip(cur, user_id):
    """闲鱼渠道库存号：买家首次登录时启动 VIP 计时（整 N 天从登录当天起算）。

    开号脚本（scripts/xianyu_batch_open.py）以 product_id='xianyu_account_pending'
    + expires_at=NULL 挂权益：待激活期间「永久兜底」，囤货多久都不掉会员；
    买家首次登录 → 此处把 pending 行转正为 product_id='xianyu_account'，
    expires_at = 现在 + vip_orders.vip_days（缺省 365）。

    幂等：转正后 product_id 变更，不会二次触发；整段 SAVEPOINT 降级，
    失败只记日志，绝不影响登录。返回激活后的到期时间（datetime）或 None。
    """
    try:
        cur.execute("SAVEPOINT sp_xianyu")
        cur.execute(
            "SELECT id, original_transaction_id FROM user_entitlements "
            "WHERE user_id=%s AND product_id='xianyu_account_pending' "
            "AND source='manual' AND is_active=TRUE FOR UPDATE",
            (user_id,))
        rows = cur.fetchall()
        if not rows:
            cur.execute("RELEASE SAVEPOINT sp_xianyu")
            return None
        days = 365
        otid = rows[0]["original_transaction_id"]
        cur.execute(
            "SELECT vip_days FROM vip_orders WHERE order_no=%s AND user_id=%s "
            "ORDER BY id DESC LIMIT 1", (otid, user_id))
        orow = cur.fetchone()
        if orow and orow["vip_days"] and int(orow["vip_days"]) > 0:
            days = int(orow["vip_days"])
        expires_at = datetime.now(timezone.utc) + timedelta(days=days)
        for r in rows:
            cur.execute(
                "UPDATE user_entitlements SET product_id='xianyu_account', "
                "expires_at=%s, updated_at=NOW() WHERE id=%s",
                (expires_at, r["id"]))
            cur.execute(
                "UPDATE vip_orders SET vip_expires_at=%s WHERE order_no=%s AND user_id=%s",
                (expires_at, otid, user_id))
        cur.execute("RELEASE SAVEPOINT sp_xianyu")
        logger.info("闲鱼号首次登录激活 VIP: user=%s days=%s expires=%s",
                    user_id, days, expires_at.isoformat())
        return expires_at
    except psycopg2.Error as exc:
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_xianyu")
        except psycopg2.Error:
            pass
        logger.warning("闲鱼号 VIP 激活失败（登录不受影响）: %s", exc)
        return None


def _grant_trial(cur, user_id, email, device_id, platform):
    """新用户首次登录 → 免费 7 天 VIP。仅对 Android 原生发放：iOS 走 App Store IAP trial
    （3.1.1 拒审），web / 桌面浏览器一律不发放。

    防薅三重门：
      ① 平台过滤：仅 android 发放（ios/web/桌面/未知 → 不发）
      ② 一次性/匿名邮箱域名黑名单（trial_blocked_domains）
      ③ 设备指纹限 1 次（trial_grants.device_id 主键）
    另有 ④ 该账号已有生效 trial 权益则幂等跳过。

    整段包在 SAVEPOINT 里：迁移未建表（trial_grants / trial_blocked_domains）时静默降级，
    登录照常成功，只是不发试用。
    返回 dict：{granted, reason, expires_at(ISO|None)}。
    """
    plat = (platform or _infer_platform(device_id)).lower()
    if plat != "android":
        # 仅 Android 原生发放 7 天试用：iOS 走 App Store IAP（3.1.1），web/桌面一律不发
        return {"granted": False, "reason": "non_android_no_trial", "expires_at": None}

    try:
        cur.execute("SAVEPOINT sp_trial")
    except psycopg2.Error:
        return {"granted": False, "reason": "savepoint_unavailable", "expires_at": None}

    try:
        # ② 域名黑名单
        domain = email.split("@", 1)[-1]
        cur.execute("SELECT 1 FROM trial_blocked_domains WHERE domain=%s", (domain,))
        if cur.fetchone():
            cur.execute("RELEASE SAVEPOINT sp_trial")
            return {"granted": False, "reason": "blocked_domain", "expires_at": None}

        # ③ 设备指纹限 1 次（同 device_id 只能领 1 次试用）
        if device_id:
            cur.execute("SELECT 1 FROM trial_grants WHERE device_id=%s", (device_id,))
            if cur.fetchone():
                cur.execute("RELEASE SAVEPOINT sp_trial")
                return {"granted": False, "reason": "device_already_granted", "expires_at": None}

        # ④ 幂等：该账号已有生效 trial 权益则不重发（正常新号不会命中，防御性）
        cur.execute(
            "SELECT 1 FROM user_entitlements WHERE user_id=%s AND source='trial' "
            "AND is_active=TRUE LIMIT 1", (user_id,))
        if cur.fetchone():
            cur.execute("RELEASE SAVEPOINT sp_trial")
            return {"granted": False, "reason": "already_has_trial", "expires_at": None}

        # 发放：expires_at = 现在 + 7 天（新号无既有会员，不需顺延）
        expires_at = datetime.now(timezone.utc) + timedelta(days=TRIAL_DAYS)
        otid = "trial:%d" % user_id
        cur.execute(
            """INSERT INTO user_entitlements
               (user_id, platform, source, product_id, original_transaction_id,
                expires_at, is_active, created_at, updated_at)
               VALUES (%s, %s, 'trial', %s, %s, %s, TRUE, NOW(), NOW())
               ON CONFLICT (user_id, platform, source, original_transaction_id) DO NOTHING""",
            (user_id, plat, "trial:%dd" % TRIAL_DAYS, otid, expires_at),
        )
        cur.execute(
            "SELECT id FROM user_entitlements WHERE user_id=%s AND source='trial' "
            "AND original_transaction_id=%s", (user_id, otid))
        row = cur.fetchone()
        # cur 是 RealDictCursor → fetchone() 返回 dict，用键取而非 row[0]
        ent_id = row.get("id") if row else None

        # ③ 记录设备台账（device_id 为空则跳过——web 匿名可无 device_id，仅按 is_new 发放）
        if device_id:
            cur.execute(
                "INSERT INTO trial_grants (device_id, user_id, email, entitlement_id, granted_at) "
                "VALUES (%s, %s, %s, %s, NOW()) ON CONFLICT (device_id) DO NOTHING",
                (device_id, user_id, email, ent_id),
            )

        cur.execute("RELEASE SAVEPOINT sp_trial")
        return {"granted": True, "reason": "ok",
                "expires_at": expires_at.isoformat()}
    except psycopg2.Error as exc:
        # 迁移未建表 / DB 异常 → 回滚到 savepoint，登录不受影响
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_trial")
        except psycopg2.Error:
            pass
        logger.warning("trial 发放降级（表未建或 DB 异常）: %s", exc)
        return {"granted": False, "reason": "db_degraded", "expires_at": None}


@app.get("/auth/ping")
def ping():
    return {"status": "ok", "timestamp": int(time.time())}


@app.post("/auth/login")
def login(req: LoginRequest):
    email = req.email.lower().strip()
    name = req.name.strip() if req.name else ""
    if not email or "@" not in email:
        raise HTTPException(400, "请输入有效的邮箱地址")

    conn = get_conn()
    xianyu_exp = None
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE email = %s", (email,))
            user = cur.fetchone()

            if user:
                # 已有用户 → 更新 token + device + name（如果提供了名字）
                token = make_token()
                if name:
                    cur.execute(
                        "UPDATE users SET token=%s, token_exp=%s, device_id=%s, name=%s, last_login=NOW() WHERE id=%s",
                        (token, datetime.now() + timedelta(days=TOKEN_DAYS), req.device_id, name, user["id"]),
                    )
                else:
                    cur.execute(
                        "UPDATE users SET token=%s, token_exp=%s, device_id=%s, last_login=NOW() WHERE id=%s",
                        (token, datetime.now() + timedelta(days=TOKEN_DAYS), req.device_id, user["id"]),
                    )
                user_id = user["id"]
                # 取数据库中的名字（优先新名字，fallback 旧名字）
                final_name = name or user.get("name", "")
            else:
                # 新用户 → 自动注册
                token = make_token()
                cur.execute(
                    "INSERT INTO users (name, email, device_id, token, token_exp, created_at, last_login) VALUES (%s,%s,%s,%s,%s,NOW(),NOW()) RETURNING id",
                    (name, email, req.device_id, token, datetime.now() + timedelta(days=TOKEN_DAYS)),
                )
                user_id = cur.fetchone()["id"]
                final_name = name

            # 多设备登录：额外写 user_tokens（users.token 继续照写，兼容老客户端）。
            # 用 SAVEPOINT 包裹：迁移尚未执行时登录照常成功（退化为单 token），不至于 500。
            try:
                cur.execute("SAVEPOINT sp_tok")
                cur.execute(
                    "INSERT INTO user_tokens (token, user_id, device_id, expires_at) "
                    "VALUES (%s,%s,%s,%s)",
                    (token, user_id, req.device_id, datetime.now() + timedelta(days=TOKEN_DAYS)),
                )
                # 顺手清理过期很久的行，省掉一个定时任务
                cur.execute("DELETE FROM user_tokens WHERE expires_at < NOW() - INTERVAL '30 days'")
            except psycopg2.Error as exc:
                cur.execute("ROLLBACK TO SAVEPOINT sp_tok")
                logger.warning("user_tokens 写入失败（迁移未执行？）: %s", exc)

            # 闲鱼渠道库存号 → 首次登录启动 VIP 计时（pending 转正为整 N 天）
            xianyu_exp = _activate_pending_xianyu_vip(cur, user_id)

            # 新用户（首次登录）→ 免费 7 天 VIP 体验（Android/Web；iOS 走 IAP trial）。
            # SAVEPOINT 内降级：迁移未建表时不影响登录。
            trial_res = None
            if not user:
                trial_res = _grant_trial(cur, user_id, email, req.device_id, req.platform)

        conn.commit()

        # 闲鱼号激活后清一次 VIP 缓存（买家可能先在匿名态查过会员状态）
        if xianyu_exp:
            try:
                from entitlement import invalidate_vip_cache

                invalidate_vip_cache(user_id)
            except Exception:  # noqa: BLE001
                pass

        # 查询 created_at 和 last_login（新用户 created_at 由数据库 DEFAULT 生成）
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur2:
            cur2.execute("SELECT created_at, last_login FROM users WHERE id=%s", (user_id,))
            dates = cur2.fetchone() or {}

        return {
            "status": "ok",
            "token": token,
            "user_id": user_id,
            "name": final_name,
            "is_new": not user,
            # 7天免费 VIP 体验发放结果（仅新用户；iOS 恒为 granted=false/reason=ios_iap_trial）
            "trial": ({
                "granted": bool(trial_res and trial_res.get("granted")),
                "reason": (trial_res or {}).get("reason"),
                "expires_at": (trial_res or {}).get("expires_at"),
                "days": TRIAL_DAYS,
            } if trial_res is not None else {
                "granted": False, "reason": "not_new_user", "expires_at": None, "days": TRIAL_DAYS,
            }),
            "created_at": dates.get("created_at").isoformat() if dates.get("created_at") else None,
            "last_login": dates.get("last_login").isoformat() if dates.get("last_login") else None,
        }
    finally:
        conn.close()


@app.post("/auth/check")
def check(req: TokenCheck):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            try:
                cur.execute("SAVEPOINT sp_chk")
                cur.execute(
                    "SELECT u.id, u.email, u.device_id, u.name, u.created_at, u.last_login "
                    "FROM users u JOIN br_active_tokens t ON t.user_id = u.id "
                    "WHERE t.token=%s",
                    (req.token,),
                )
                user = cur.fetchone()
            except psycopg2.Error:
                # 迁移未执行 → 回退到单 token，保证 /auth/check 不因建表缺失而失败
                cur.execute("ROLLBACK TO SAVEPOINT sp_chk")
                cur.execute(
                    "SELECT id, email, device_id, name, created_at, last_login FROM users "
                    "WHERE token=%s AND token_exp > NOW()",
                    (req.token,),
                )
                user = cur.fetchone()
            if not user:
                return {"status": "invalid"}
            return {
                "status": "ok",
                "user_id": user["id"],
                "email": user["email"],
                "name": user.get("name", ""),
                "created_at": user["created_at"].isoformat() if user.get("created_at") else None,
                "last_login": user["last_login"].isoformat() if user.get("last_login") else None,
            }
    finally:
        conn.close()


@app.post("/auth/logout")
def logout(req: TokenCheck):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 多设备：只作废当前这一个 token（同账号的其它设备继续有效）
            try:
                cur.execute("SAVEPOINT sp_out")
                cur.execute("DELETE FROM user_tokens WHERE token=%s", (req.token,))
            except psycopg2.Error:
                cur.execute("ROLLBACK TO SAVEPOINT sp_out")
            cur.execute("UPDATE users SET token=NULL, token_exp=NULL WHERE token=%s", (req.token,))
        conn.commit()
        return {"status": "ok"}
    finally:
        conn.close()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("auth_api:app", host="0.0.0.0", port=8200, reload=False)
