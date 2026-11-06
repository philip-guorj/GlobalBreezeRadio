#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CF 缓存规则一键部署（docs/cf-cache-rules.md 的脚本化落地，P1-① 配套）

用法:
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py            # 部署（幂等：同 description 已存在则跳过）
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --verify   # 仅跑验证清单（cf-cache-status 探测）
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --dry-run  # 仅打印将创建/跳过的规则

token 权限要求：模板「Edit Cache Rules on Zone」（Zone:Read + Cache Rules:Edit），
zone 范围覆盖 breezeradio.com.cn（dev.* 子域同 zone 则一并覆盖）。

规则顺序（priority 1 最高，与文档一致）:
  1 bypass  /api/ /auth/ /proxy/（动态接口 + 电台流代理，绝不能边缘缓存）
  2 bypass  /app-version.json（热更清单必须每次新鲜）
  3 bypass  /web-updates/（热更包防长缓存；?h= 指纹兜底）
  4 30d     静态资源（?v=<版本> 入缓存键，新旧天然分键）
  5 60s     入口页 / 与 .html /sw.js /service-worker.js（短缓存，更新延迟 60s 内）
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error

API = "https://api.cloudflare.com/client/v4"
TARGET_ZONES = ["breezeradio.com.cn", "dev.breezeradio.com.cn"]

RULES = [
    {
        "priority": 1,
        "description": "bypass 动态接口+流代理（/api/ /auth/ /proxy/）",
        "expression": '(starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/auth/") or starts_with(http.request.uri.path, "/proxy/"))',
        "configuration": {"cache_eligibility": "bypass"},
    },
    {
        "priority": 2,
        "description": "bypass 热更清单（/app-version.json 必须每次新鲜）",
        "expression": 'http.request.uri.path eq "/app-version.json"',
        "configuration": {"cache_eligibility": "bypass"},
    },
    {
        "priority": 3,
        "description": "bypass 热更包（/web-updates/ 防边缘长缓存）",
        "expression": 'starts_with(http.request.uri.path, "/web-updates/")',
        "configuration": {"cache_eligibility": "bypass"},
    },
    {
        "priority": 4,
        "description": "静态资源 30 天边缘缓存（?v= 版本键分新旧）",
        "expression": '(ends_with(http.request.uri.path, ".js") or ends_with(http.request.uri.path, ".mjs") or ends_with(http.request.uri.path, ".css") or ends_with(http.request.uri.path, ".png") or ends_with(http.request.uri.path, ".svg") or ends_with(http.request.uri.path, ".ico") or ends_with(http.request.uri.path, ".webmanifest") or ends_with(http.request.uri.path, ".woff2"))',
        "configuration": {"cache_eligibility": "cache_everything", "edge_cache_ttl": 30 * 24 * 3600},
    },
    {
        "priority": 5,
        "description": "入口页+SW 60 秒短缓存（/ 与 .html / sw.js）",
        "expression": '(http.request.uri.path eq "/" or ends_with(http.request.uri.path, ".html") or ends_with(http.request.uri.path, "/sw.js") or ends_with(http.request.uri.path, "/service-worker.js"))',
        "configuration": {"cache_eligibility": "cache_everything", "edge_cache_ttl": 60},
    },
]

VERIFY_URLS = [
    ("index.html（期望第 2 次 HIT）", "https://breezeradio.com.cn/index.html"),
    ("sw.js（期望第 2 次 HIT）", "https://breezeradio.com.cn/sw.js"),
    ("styles.css（期望 HIT）", "https://breezeradio.com.cn/styles.css"),
    ("app-version.json（期望 DYNAMIC/BYPASS）", "https://breezeradio.com.cn/app-version.json"),
]


def _req(method, url, token, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method)
    r.add_header("Authorization", "Bearer " + token)
    r.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def _cf_get_headers(url, tries=2):
    out = []
    for i in range(tries):
        req = urllib.request.Request(url, method="GET")
        req.add_header("User-Agent", "breezeradio-cf-verify/1.0")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                out.append(resp.headers.get("cf-cache-status", "-"))
        except Exception as e:
            out.append("ERR:" + str(e)[:60])
        if i < tries - 1:
            time.sleep(1)
    return out


def main():
    mode = "deploy"
    for a in sys.argv[1:]:
        if a in ("--verify", "--dry-run"):
            mode = a
    token = os.getenv("CF_API_TOKEN", "")
    if mode != "verify" and not token:
        print("❌ 未提供 CF_API_TOKEN 环境变量")
        sys.exit(1)

    # ---- 仅验证模式 ----
    if mode == "verify":
        print("== CF 缓存规则验证清单（docs/cf-cache-rules.md §3）==")
        for label, url in VERIFY_URLS:
            statuses = _cf_get_headers(url)
            print(f"  {label}: {' / '.join(statuses)}")
        return

    # ---- 取 zone ----
    code, j = _req("GET", API + "/zones?per_page=50", token)
    if code != 200:
        print(f"❌ 取 zone 失败 HTTP {code}: {j.get('errors', j)}")
        sys.exit(1)
    zones = [z["name"] for z in j.get("result", [])]
    print(f"CF 账号下 zones: {zones}")
    # dev.* 若是 breezeradio.com.cn 的子域则同 zone，zone 级规则天然覆盖两域
    targets = [z for z in zones if z in TARGET_ZONES]
    if not targets:
        print("❌ 账号下未找到 breezeradio.com.cn（token zone 范围不含目标？）")
        sys.exit(1)

    zone_ids = {z["name"]: z["id"] for z in j.get("result", [])}
    for zname in targets:
        zid = zone_ids[zname]
        code, j = _req("GET", f"{API}/zones/{zid}/cache_rules?per_page=50", token)
        existing = {}
        if code == 200:
            existing = {r.get("description", ""): r for r in j.get("result", [])}
        created, skipped = 0, 0
        for rule in RULES:
            desc = rule["description"]
            if desc in existing:
                print(f"  [{zname}] 已存在，跳过: {desc}")
                skipped += 1
                continue
            body = {
                "description": desc,
                "expression": rule["expression"],
                "configuration": dict(rule["configuration"]),
            }
            if mode != "dry-run":
                code, j2 = _req("POST", f"{API}/zones/{zid}/cache_rules", token, body)
                if code not in (200, 201):
                    print(f"  [{zname}] ❌ 创建失败 {desc}: HTTP {code} {j2.get('errors', j2)}")
                    sys.exit(1)
                print(f"  [{zname}] ✅ 创建: {desc} (id={j2.get('result', {}).get('id')})")
                created += 1
            else:
                print(f"  [{zname}] (dry-run) 将创建: {desc}")
        print(f"== {zname}: 新建 {created} / 跳过 {skipped} ==")
    if mode != "dry-run":
        print("== 部署完成，跑 --verify 验证缓存状态 ==")


if __name__ == "__main__":
    main()
