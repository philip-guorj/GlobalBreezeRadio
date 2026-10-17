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
from datetime import datetime, timedelta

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


class TokenCheck(BaseModel):
    token: str


def make_token():
    return secrets.token_hex(32)


def hash_email(email):
    return hashlib.sha256(email.lower().strip().encode()).hexdigest()[:16]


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

        conn.commit()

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
