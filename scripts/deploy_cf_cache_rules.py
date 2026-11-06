#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CF 缓存规则一键部署 —— Page Rules 老格式版（Free 套餐 API 实测可用，2026-11-06 落地）

背景：breezeradio.com.cn 为 Free 套餐，新版 cache_rules API 不存在（404 10404）；
老 Page Rules API 可用，但 body 必须用**老格式**（targets/actions 数组），
新 expression 格式一律 400 1003。

Free 套餐实测约束（2026-11-06 逐条验证）：
  - 上限 3 条规则；每条规则 targets **恰好 1 个** url（多 target 直接 400）
  - edge_cache_ttl 最小 **7200 秒**（2 小时）；60s/600s 设计在 Free 上不可实现
  - 可用 action 白名单实测：cache_level / edge_cache_ttl（browser_ttl 被拒 1005）
  - 新建规则默认 **disabled**，需 PATCH status=active 才生效
  - **查询串计入缓存键**（实测不同 ?v= 各建独立缓存条目）
    → 版本键 ?v=<versionName> 与沙箱键 &sb=<token> 天然分键，安全
  - dev.breezeradio.com.cn 沙箱不走 CF 边缘缓存（响应无 cf-cache-status），
    规则对它无影响（也无需影响：沙箱直连源站，天然最新）
  - sw.js 源站头 no-cache → 即使被 *.js 规则命中也每次都回源再验证
    （cf-cache-status: REVALIDATED），对 SW 更新流程是理想行为
  - 根路径 / 在无任何规则时是 DYNAMIC（自然不缓存），
    需 cache_level=cache_everything 强制才能边缘缓存
  - Free 套餐实际 TTL 下限 14400s（4h）：源站 public,max-age=60 会被改写为
    14400 并缓存（如 /api/v1/stations，既有行为）；规则值 7200s 也实际按 4h 生效

当前 3 条规则（priority 1→3，首条命中即生效）：
  1  *breezeradio.com.cn/*.js  → Cache Everything + edge TTL 30d（覆盖 sw.js；?v= 分键安全）
  2  *breezeradio.com.cn/*.css → Cache Everything + edge TTL 30d
  3  *breezeradio.com.cn/      → Cache Everything + edge TTL 7200s（首页 TTFB；Free 最小值）

无需规则（源站头实测安全，保持 DYNAMIC/自然缓存）：
  - /api/ /auth/ /proxy/：无缓存头 → DYNAMIC
  - /app-version.json：源站 no-cache → DYNAMIC（热更清单必须新鲜）
  - /web-updates/：源站 public max-age=3600 → 自然 1h 边缘缓存，?h=md5 指纹双保险
  - 其余 .png/.jpg/.webmanifest/.ico/.woff2/.mjs：源站自然缓存（1h/1d）

用法:
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py             # 部署（幂等：同 target+actions 跳过，不一致则 PATCH）
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --dry-run   # 仅打印将执行的变更
    CF_API_TOKEN=xxx python3 scripts/deploy_cf_cache_rules.py --verify    # 验证清单（cf-cache-status 探测）

token 权限：Zone:Read + Page Rules:Edit（pagerules scope）即可。
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error

API = "https://api.cloudflare.com/client/v4"
TARGET_ZONE = "breezeradio.com.cn"
TTL_30D = 30 * 24 * 3600

RULES = [
    {"priority": 1, "name": "JS（含 sw.js）30 天边缘缓存", "value": "*breezeradio.com.cn/*.js", "ttl": TTL_30D},
    {"priority": 2, "name": "CSS 30 天边缘缓存", "value": "*breezeradio.com.cn/*.css", "ttl": TTL_30D},
    {"priority": 3, "name": "首页 / 边缘缓存（TTFB 优化；规则值 7200s，Free 实际窗口 4h）", "value": "*breezeradio.com.cn/", "ttl": 7200},
]


def _body(rule):
    return {
        "targets": [{"target": "url",
                     "constraint": {"operator": "matches", "value": rule["value"]}}],
        "actions": [
            {"id": "cache_level", "value": "cache_everything"},
            {"id": "edge_cache_ttl", "value": rule["ttl"], "mode": "override_origin"},
        ],
        "priority": rule["priority"],
    }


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


def _sig(rule):
    """幂等签名：target 值 + 动作 + 优先级"""
    return (rule["value"], rule["ttl"], rule["priority"])


def _existing_map(j):
    m = {}
    for r in j.get("result", []):
        targets = r.get("targets") or []
        if not targets:
            continue
        val = targets[0].get("constraint", {}).get("value", "")
        ttl = next((a.get("value") for a in r.get("actions", []) if a.get("id") == "edge_cache_ttl"), None)
        m[val] = {"id": r.get("id"), "ttl": ttl, "priority": r.get("priority"), "status": r.get("status")}
    return m


def _cf_status(url, tries=2):
    out = []
    for i in range(tries):
        req = urllib.request.Request(url, method="GET")
        req.add_header("User-Agent", "breezeradio-cf-verify/1.0")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                out.append(resp.headers.get("cf-cache-status", "NONE"))
        except Exception as e:
            out.append("ERR:" + str(e)[:60])
        if i < tries - 1:
            time.sleep(1)
    return out


def _current_version():
    try:
        for line in open(os.path.join(os.path.dirname(__file__), "..", "android", "version.properties")):
            if line.startswith("versionName="):
                return line.strip().split("=", 1)[1]
    except Exception:
        pass
    return "unknown"


def verify():
    v = _current_version()
    base = "https://breezeradio.com.cn"
    checks = [
        ("首页 /（第 2 次期望 HIT，2h TTL）", f"{base}/"),
        (f"JS 带版本键（期望 MISS/HIT→HIT，30d TTL）", f"{base}/i18n-manager.js?v={v}"),
        (f"CSS 带版本键（期望 HIT，30d TTL）", f"{base}/styles.css?v={v}"),
        (f"sw.js 带版本键（期望 HIT/REVALIDATED——源站 no-cache 每次再验证，属正常）", f"{base}/sw.js?v={v}"),
        ("app-version.json（期望 DYNAMIC/NONE——热更清单不缓存）", f"{base}/app-version.json"),
        ("/health（期望 DYNAMIC/NONE——动态接口不缓存）", f"{base}/health"),
        ("/api/v1/stations（已知行为：MISS→HIT——源站 60s 被 Free 下限抬到 4h）", f"{base}/api/v1/stations?limit=1"),
    ]
    print("== CF 缓存规则验证清单 ==")
    for label, url in checks:
        print(f"  {label}: {' / '.join(_cf_status(url))}")
    print("（沙箱 dev.breezeradio.com.cn 不走 CF 边缘缓存，无 cf-cache-status 属正常）")


def main():
    mode = "deploy"
    for a in sys.argv[1:]:
        if a in ("--verify", "--dry-run"):
            mode = a.lstrip("-")
    if mode == "verify":
        verify()
        return

    token = os.getenv("CF_API_TOKEN", "")
    if not token:
        print("❌ 未提供 CF_API_TOKEN 环境变量")
        sys.exit(1)

    code, j = _req("GET", API + f"/zones?per_page=50&name={TARGET_ZONE}", token)
    if code != 200:
        print(f"❌ 取 zone 失败 HTTP {code}: {j.get('errors', j)}")
        sys.exit(1)
    zones = j.get("result", [])
    if not zones:
        print(f"❌ token 可见 zones 中无 {TARGET_ZONE}")
        sys.exit(1)
    zid = zones[0]["id"]
    print(f"zone: {TARGET_ZONE} ({zid})")

    code, j = _req("GET", f"{API}/zones/{zid}/pagerules?per_page=50", token)
    if code != 200:
        print(f"❌ 取现有规则失败 HTTP {code}: {j.get('errors', j)}")
        sys.exit(1)
    existing = _existing_map(j)

    created = skipped = patched = 0
    for rule in RULES:
        body = _body(rule)
        cur = existing.get(rule["value"])
        if cur and (cur["ttl"], cur["priority"]) == (rule["ttl"], rule["priority"]):
            if cur["status"] != "active":
                if mode != "dry-run":
                    code, j2 = _req("PATCH", f"{API}/zones/{zid}/pagerules/{cur['id']}", token, {"status": "active"})
                    if code == 200:
                        print(f"  ✅ 已启用: {rule['name']} (id={cur['id']})")
                        patched += 1
                    else:
                        print(f"  ❌ 启用失败 {rule['name']}: HTTP {code} {j2.get('errors')}")
                        sys.exit(1)
                else:
                    print(f"  (dry-run) 将启用: {rule['name']} (id={cur['id']})")
            else:
                print(f"  ✅ 已存在且一致，跳过: {rule['name']} (id={cur['id']})")
                skipped += 1
            continue
        if cur:
            if mode != "dry-run":
                code, j2 = _req("PATCH", f"{API}/zones/{zid}/pagerules/{cur['id']}", token, dict(body, status="active"))
                if code == 200:
                    print(f"  🔧 已更新: {rule['name']} (id={cur['id']})")
                    patched += 1
                else:
                    print(f"  ❌ 更新失败 {rule['name']}: HTTP {code} {j2.get('errors', j2)}")
                    sys.exit(1)
            else:
                print(f"  (dry-run) 将更新: {rule['name']} (id={cur['id']})")
            continue
        if mode != "dry-run":
            code, j2 = _req("POST", f"{API}/zones/{zid}/pagerules", token, body)
            if code not in (200, 201):
                print(f"  ❌ 创建失败 {rule['name']}: HTTP {code} {j2.get('errors', j2)}")
                sys.exit(1)
            rid = (j2.get("result") or {}).get("id")
            # 新建规则默认 disabled → 必须显式启用
            code, j3 = _req("PATCH", f"{API}/zones/{zid}/pagerules/{rid}", token, {"status": "active"})
            if code == 200:
                print(f"  ✅ 创建并启用: {rule['name']} (id={rid})")
                created += 1
            else:
                print(f"  ❌ 创建成功但启用失败 {rule['name']} (id={rid}): HTTP {code} {j3.get('errors')}")
                sys.exit(1)
        else:
            print(f"  (dry-run) 将创建+启用: {rule['name']} → {json.dumps(body, ensure_ascii=False)}")
    print(f"== {TARGET_ZONE}: 新建 {created} / 更新 {patched} / 跳过 {skipped} ==")
    if mode != "dry-run":
        print("== 部署完成（边缘传播约 1 分钟），跑 --verify 验证 ==")


if __name__ == "__main__":
    main()
