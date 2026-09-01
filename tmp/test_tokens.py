#!/usr/bin/env python3
"""测试两个 token 通过 git HTTP 协议的能力"""
import sys, subprocess, os

TOKEN_NEW = "REVOKED_GITHUB_PAT"
TOKEN_OLD = "REVOKED_GHP"
URL = "https://github.com/philip-guorj/breezeradio.git"

for label, token in [("NEW (fine-grained)", TOKEN_NEW), ("OLD (classic)", TOKEN_OLD)]:
    cmd = f'git -c http.sslVerify=false ls-remote --heads https://philip-guorj:{token}@github.com/philip-guorj/breezeradio.git HEAD'
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    print(f"\n=== {label} ===")
    print(f"  exit={r.returncode}")
    print(f"  out: {r.stdout.strip()[:100]!r}")
    print(f"  err: {r.stderr.strip()[:100]!r}")

# 同时测试直接 API（不通过 git）
print("\n=== Direct API (新 token) ===")
import urllib.request, json
r = urllib.request.urlopen(
    urllib.request.Request("https://api.github.com/user",
        headers={"Authorization": f"Bearer {TOKEN_NEW}"}),
    timeout=10
)
print(f"  HTTP {r.status} -> login: {json.loads(r.read())['login']}")
