#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CF 缓存规则一键部署（docs/cf-cache-rules.md 的脚本化落地，P1-① 配套）

2026-11-06 实测修正：breezeradio.com.cn 为 Free 套餐——新版 cache_rules API 在该套餐
不存在（404 10404），故走老 **Page Rules** API（Free 上限 3 条，本方案恰 3 条）。
源站头已天然安全的两档无需占规则名额（2026-11-06 实测）：
  - /api/ /auth/ /proxy/：无缓存头 → CF DYNAMIC 不边缘缓存
  - /app-version.json：源站 no-cache → DYNAMIC

Page Rules（priority 1 最高）:
  1 静态资源 30 天边缘缓存（cache_everything + edge_ttl 30d 覆盖源站；?v= 版本键分新旧）
  2 入口页 / 与 .html / sw.js → 60 秒短缓存（首屏 TTFB 边缘命中；SW 更新延迟 ≤60s）
  3 /web-updates/ 热更包 → edge TTL 10 分钟（压缩旧风险窗口；?h= md5 指纹双保险）

查询串处理：Page Rules 默认查询串全部入缓存键（= 文档要求「Ignore nothing」），无需额外动作。

用法:
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py            # 部署（幂等：同 expression 已存在则跳过）
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --dry-run  # 仅打印
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --verify   # 验证清单（cf-cache-status 探测）

token 权限：模板「Edit Page Rules on Zone」（Zone:Read + Page Rules:Edit）即可。
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error

API = "https://api.cloudflare.com/client/v4"
TARGET_ZONE = "breezeradio.com.cn"

PR_STATIC_EXT = ('ends_with(http.request.uri.path, ".js") or '
                 'ends_with(http.request.uri.path, ".mjs") or '
                 'ends_with(http.request.uri.path, ".css") or '
                 'ends_with(http.request.uri.path, ".png") or '
                 'ends_with(http.request.uri.path, ".svg") or '
                 'ends_with(http.request.uri.path, ".ico") or '
                 'ends_with(http.request.uri.path, ".webmanifest") or '
                 'ends_with(http.request.uri.path, ".woff2")')
PR_HTML_SW = ('http.request.uri.path eq "/" or '
              'ends_with(http.request.uri.path, ".html") or '
              'ends_with(http.request.uri.path, "/sw.js") or '
              'ends_with(http.request.uri.path, "/service-worker.js")')

RULES = [
    {
        "priority": 1,
        "name": "静态资源 30 天边缘缓存",
        "expression": PR_STATIC_EXT,
        "actions": {"cache_level": "cache_everything",
                    "cache_ttl": {"value": 30 * 24 * 3600, "mode": "override_origin"}},
    },
    {
        "priority": 2,
        "name": "入口页+SW 60 秒短缓存",
        "expression": PR_HTML_SW,
        "actions": {"cache_level": "cache_everything",
                    "cache_ttl": {"value": 60, "mode": "override_origin"}},
    },
    {
        "priority": 3,
        "name": "热更包 edge TTL 10 分钟",
        "expression": 'starts_with(http.request.uri.path, "/web-updates/")',
        "actions": {"cache_ttl": {"value": 600, "mode": "override_origin"}},
    },
]

VERIFY_URLS = [
    ("index.html（第 2 次期望 HIT，60s TTL）", "https://breezeradio.com.cn/index.html"),
    ("sw.js（第 2 次期望 HIT，60s TTL）", "https://breezeradio.com.cn/sw.js"),
    ("styles.css（期望 HIT，30d TTL）", "https://breezeradio.com.cn/styles.css"),
    ("app-version.json（期望 DYNAMIC）", "https://breezeradio.com.cn/app-version.json"),
    ("api/health（期望 DYNAMIC）", "https://breezeradio.com.cn/api/v1/health"),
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
            mode = a.lstrip("-")
    token = os.getenv("CF_API_TOKEN", "")
    if mode != "verify" and not token:
        print("❌ 未提供 CF_API_TOKEN 环境变量")
        sys.exit(1)

    if mode == "verify":
        print("== CF 缓存规则验证清单 ==")
        for label, url in VERIFY_URLS:
            statuses = _cf_get_headers(url)
            print(f"  {label}: {' / '.join(statuses)}")
        return

    code, j = _req("GET", API + f"/zones?per_page=50&name={TARGET_ZONE}", token)
    if code != 200:
        print(f"❌ 取 zone 失败 HTTP {code}: {j.get('errors', j)}")
        sys.exit(1)
    zones = j.get("result", [])
    if not zones:
        print(f"❌ token 可见 zones 中无 {TARGET_ZONE}：{[z['name'] for z in _req('GET', API + '/zones?per_page=50', token)[1].get('result', [])]}")
        sys.exit(1)
    zid = zones[0]["id"]
    print(f"zone: {TARGET_ZONE} ({zid})")

    code, j = _req("GET", f"{API}/zones/{zid}/pagerules?per_page=50", token)
    existing = {r.get("expression", ""): r for r in j.get("result", [])} if code == 200 else {}
    created, skipped = 0, 0
    for rule in RULES:
        if rule["expression"] in existing:
            print(f"  ✅ 已存在，跳过: {rule['name']} (id={existing[rule['expression']].get('id')})")
            skipped += 1
            continue
        body = {
            "expression": rule["expression"],
            "priority": rule["priority"],
            "actions": rule["actions"],
        }
        if mode != "dry-run":
            code, j2 = _req("POST", f"{API}/zones/{zid}/pagerules", token, body)
            if code not in (200, 201):
                print(f"  ❌ 创建失败 {rule['name']}: HTTP {code} {j2.get('errors', j2)}")
                sys.exit(1)
            print(f"  ✅ 创建: {rule['name']} (id={j2.get('result', {}).get('id')})")
            created += 1
        else:
            print(f"  (dry-run) 将创建: {rule['name']}")
    print(f"== {TARGET_ZONE}: 新建 {created} / 跳过 {skipped} ==")
    if mode != "dry-run":
        print("== 部署完成，跑 --verify 验证缓存状态 ==")


if __name__ == "__main__":
    main()
