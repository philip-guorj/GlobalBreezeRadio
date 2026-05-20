#!/usr/bin/env python3
"""
BR 用户认证 API
POST /auth/login    — 邮箱登录（自动注册），绑定设备，返回 token
GET  /auth/check    — 校验 token
POST /auth/logout   — 退出登录
"""

import hashlib
import logging
import secrets
from datetime import datetime, timedelta

import psycopg2
import psycopg2.extras
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

DB_CONFIG = {
    "host": "127.0.0.1", "port": 5432,
    "dbname": "radiobreeze", "user": "br_admin", "password": "Br@dio2026!",
}

app = FastAPI(title="BR Auth API", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

TOKEN_DAYS = 365  # token 有效期
logger = logging.getLogger("auth_api")


class LoginRequest(BaseModel):
    email: str
    device_id: str = ""


class TokenCheck(BaseModel):
    token: str


def make_token():
    return secrets.token_hex(32)


def hash_email(email):
    return hashlib.sha256(email.lower().strip().encode()).hexdigest()[:16]


@app.post("/auth/login")
def login(req: LoginRequest):
    email = req.email.lower().strip()
    if not email or "@" not in email:
        raise HTTPException(400, "请输入有效的邮箱地址")

    conn = psycopg2.connect(**DB_CONFIG)
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE email = %s", (email,))
            user = cur.fetchone()

            if user:
                # 已有用户 → 更新 token + device
                token = make_token()
                cur.execute(
                    "UPDATE users SET token=%s, token_exp=%s, device_id=%s, last_login=NOW() WHERE id=%s",
                    (token, datetime.now() + timedelta(days=TOKEN_DAYS), req.device_id, user["id"]),
                )
                user_id = user["id"]
            else:
                # 新用户 → 自动注册
                token = make_token()
                cur.execute(
                    "INSERT INTO users (email, device_id, token, token_exp, last_login) VALUES (%s,%s,%s,%s,NOW()) RETURNING id",
                    (email, req.device_id, token, datetime.now() + timedelta(days=TOKEN_DAYS)),
                )
                user_id = cur.fetchone()["id"]

        conn.commit()
        return {"status": "ok", "token": token, "user_id": user_id, "is_new": not user}
    finally:
        conn.close()


@app.post("/auth/check")
def check(req: TokenCheck):
    conn = psycopg2.connect(**DB_CONFIG)
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT id, email, device_id FROM users WHERE token=%s AND token_exp > NOW()",
                (req.token,),
            )
            user = cur.fetchone()
            if not user:
                return {"status": "invalid"}
            return {"status": "ok", "user_id": user["id"], "email": user["email"]}
    finally:
        conn.close()


@app.post("/auth/logout")
def logout(req: TokenCheck):
    conn = psycopg2.connect(**DB_CONFIG)
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET token=NULL, token_exp=NULL WHERE token=%s", (req.token,))
        conn.commit()
        return {"status": "ok"}
    finally:
        conn.close()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("auth_api:app", host="0.0.0.0", port=8200, reload=False)
