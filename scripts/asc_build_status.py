#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
asc_build_status.py — 查询 App Store Connect 上最近提交的 build 状态
（ES256 JWT 使用 raw R‖S 签名，修复了旧 upload_asc.py 用 DER 的 401 问题）
用法: python scripts/asc_build_status.py
"""
import base64
import json
import os
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

ENV_PATH = os.path.join(ROOT, ".env")


def _env(key):
    with open(ENV_PATH, "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith(key + "="):
                val = line.split("=", 1)[1].strip().strip('"\'')
                # 支持值内联注释
                return val.split()[0] if key.endswith("_ID") else val
    return ""


KEY_ID = _env("BR_APPLE_KEY_ID") or "95S8VNN67G"
ISSUER = _env("BR_APPLE_ISSUER_ID")
P8 = _env("BR_APPLE_PRIVATE_KEY_PATH")
P8 = P8 if P8.startswith("/") else os.path.join(ROOT, P8)


def b64u(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def es256_sign(msg, p8_path):
    """openssl 签名 → DER ECDSA → raw R‖S（64 字节）"""
    import subprocess
    der = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", p8_path, "-binary"],
        input=msg, capture_output=True, check=True).stdout
    assert der[0] == 0x30, "openssl 输出不是 ECDSA-Sig DER 结构"   # SEQUENCE头
    # 先正确跳过 SEQUENCE 总长字段（短/长形式都可能）
    i = 1
    if der[i] & 0x80:
        i += 1 + (der[i] & 0x7F)      # 形如 0x81 0x45
    else:
        i += 1
    # 接下来是两个 INTEGER：0x02 rLen r | 0x02 sLen s
    def _read_int(buf, p):
        assert buf[p] == 0x02, "非 INTEGER tag"
        l = buf[p + 1]; p += 2
        v = buf[p:p + l]; p += l
        return int.from_bytes(v.lstrip(b"\x00"), "big"), p
    r, i = _read_int(der, i)
    s, i = _read_int(der, i)
    if i != len(der):
        raise ValueError("DER 解析不齐: %d != %d" % (i, len(der)))
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def build_jwt():
    now = int(time.time())
    header = b64u(json.dumps({"alg": "ES256", "kid": KEY_ID, "typ": "JWT"}).encode())
    payload = b64u(json.dumps({"iss": ISSUER, "exp": now + 20 * 60, "aud": "appstoreconnect-v1"}).encode())
    sig = es256_sign(f"{header}.{payload}".encode(), P8)
    return f"{header}.{payload}.{b64u(sig)}"


def main():
    if not (KEY_ID and ISSUER and os.path.exists(P8)):
        sys.exit("❌ 缺 ASC 凭据（BR_APPLE_* / .p8 文件）")
    token = build_jwt()
    req = urllib.request.Request(
        "https://api.appstoreconnect.apple.com/v1/builds"
        "?sort=-uploadedDate&limit=3"
        "&fields[builds]=version,uploadedDate,processingState,usesNonExemptEncryption,app"
        "&fields[apps]=name,bundleId"
        "&include=app",
        headers={"Authorization": "Bearer " + token, "User-Agent": "br-local/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    print(f"{'Build':>6}  {'处理状态':<12}  上传时间  App")
    print("-" * 58)
    for b in data.get("data", []):
        a = next((x for x in data.get("included", [])
                  if x["type"] == "apps" and x["id"] == b["relationships"]["app"]["data"]["id"]), {})
        print(f"{b['attributes'].get('version'):>6}  "
              f"{b['attributes'].get('processingState'):<12}  "
              f"{b['attributes'].get('uploadedDate')}  "
              f"{a.get('attributes', {}).get('name')}")


if __name__ == "__main__":
    main()
