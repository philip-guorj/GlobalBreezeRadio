#!/usr/bin/env python3
"""ASC 元数据补丁/巡检工具（本机 DNS 解析不到 ASC API，固定走 IP 直连 + SNI）。

用法（在仓库根目录）：
  node scripts/py.mjs scripts/asc_meta_patch.py inspect                    # 只看不动
  node scripts/py.mjs scripts/asc_meta_patch.py rename --version 6.7.5     # 被拒版本改名
  node scripts/py.mjs scripts/asc_meta_patch.py descriptions               # 中英描述补 EULA+订阅披露（幂等）
  node scripts/py.mjs scripts/asc_meta_patch.py sub-localizations          # 订阅本地化缺失则补（幂等）

凭据与 scripts/asc_build_status.py 同源（.env 的 BR_APPLE_*）。
"""
import argparse
import importlib.util
import json
import os
import socket
import ssl
import urllib.request
import urllib.error

ASC_HOST = "api.appstoreconnect.apple.com"
ASC_IP = "17.56.138.14"  # 本机 DNS 解析不到时备用地址
APP_ID = "6823221437"  # 寰宇听风 / BreezeRadio
APP_NAME_ZH = "寰宇听风"
EULA_URL = "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"
PRIVACY_URL = "https://breezeradio.com.cn/privacy/"
SUBSCRIPTION_ID = "6823305339"  # BreezeRadio_VIP_Yearly
REJECTED_VERSION_ID = "3ca025b6-1265-43ce-a734-0a24c4be0549"  # 6.2.0 (REJECTED)

SUBSCRIPTION_BLOCK_ZH = f"""
订阅说明：
- 订阅名称：{APP_NAME_ZH} VIP 年度订阅
- 订阅周期：1 年，自动续期
- 价格：¥28.00/年（以 App Store 购买页显示为准）
- 付款：确认购买后从您的 Apple ID 账户扣款
- 自动续期：到期前 24 小时内自动续费；您可随时在当前订阅周期结束前至少 24 小时关闭自动续期
- 管理或取消：设置 → Apple ID → 订阅
- 隐私政策：{PRIVACY_URL}
- 使用条款（EULA）：{EULA_URL}
"""

SUBSCRIPTION_BLOCK_EN = f"""
Subscription:
- Title: GlobalBreezeRadio VIP Yearly
- Length: 1 year, auto-renewing
- Price: ¥28.00/year (as displayed in the App Store)
- Payment: charged to your Apple ID at confirmation of purchase
- Auto-renewal: renews automatically within 24 hours before the period ends; you may turn it off at least 24 hours before the end of the current period
- Manage or cancel: Settings → Apple ID → Subscriptions
- Privacy Policy: {PRIVACY_URL}
- Terms of Use (EULA): {EULA_URL}
"""

SUB_ZH = {
    "name": "VIP 年度订阅",
    "desc": "订阅寰宇听风 VIP（1 年，自动续期）：无限畅听全部电台、智能搜索、收藏云端同步。确认购买后从 Apple ID 扣款，到期前 24 小时内自动续费，可在 设置 → Apple ID → 订阅 中随时取消。",
}
SUB_EN = {
    "name": "VIP Yearly Subscription",
    "desc": "Subscribe to GlobalBreezeRadio VIP (1 year, auto-renewing): unlimited streaming, smart search, and cloud sync for favorites. Charged to your Apple ID at confirmation; auto-renews within 24 hours before expiry; cancel anytime in Settings → Apple ID → Subscriptions.",
}


def patch_dns():
    if socket.getaddrinfo.__module__ != __name__:
        _orig = socket.getaddrinfo
        def _patched(host, *a, **k):
            res = _orig(ASC_IP if host == ASC_HOST else host, *a, **k)
            return res
        _patched.__module__ = __name__
        socket.getaddrinfo = _patched


def load_jwt_builder():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    spec = importlib.util.spec_from_file_location(
        "asc_build_status", os.path.join(root, "scripts", "asc_build_status.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.build_jwt


TOKEN = None


def asc(method, path, body=None):
    global TOKEN
    if TOKEN is None:
        TOKEN = load_jwt_builder()()
    url = f"https://{ASC_HOST}{path}"
    data = None
    headers = {"Authorization": f"Bearer {TOKEN}", "User-Agent": "br-asc-meta/1.0", "Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    patch_dns()
    try:
        with urllib.request.urlopen(req, timeout=40, context=ssl.create_default_context()) as resp:
            raw = resp.read().decode()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"raw": raw[:400]}


def find_version(prefer_state=None):
    st, j = asc("GET", f"/v1/apps/{APP_ID}/appStoreVersions?limit=10")
    data = (j.get("data") or [])
    if prefer_state:
        for v in data:
            if v["attributes"]["appStoreState"] == prefer_state:
                return v
    return data[0] if data else None


def cmd_inspect(args):
    v = find_version()
    if not v:
        print("没有版本记录"); return
    a = v["attributes"]
    print(f"version {v['id']} {a['versionString']} {a['appStoreState']}")
    for vid_name, vid in (("版本", v["id"]),):
        st, j = asc("GET", f"/v1/appStoreVersions/{vid}/appStoreVersionLocalizations")
        for l in (j.get("data") or []):
            at = l["attributes"]
            desc = at.get("description") or ""
            print(f"--- {at['locale']} ({l['id']}) 描述 {len(desc)} 字 ---")
            print(desc[-200:] if len(desc) > 200 else desc)
            print(f"   有EULA链接: {EULA_URL in desc}")
    st, j = asc("GET", f"/v1/subscriptions/{SUBSCRIPTION_ID}/subscriptionLocalizations")
    if j.get("errors"):
        print("subscriptionLocalizations 查询失败:", json.dumps(j["errors"], ensure_ascii=False)[:300])
    else:
        locs = j.get("data") or []
        print(f"订阅本地化: {[l['attributes']['locale'] for l in locs]}")


def cmd_rename(args):
    body = {"data": {"type": "appStoreVersions", "id": REJECTED_VERSION_ID,
                     "attributes": {"versionString": args.version}}}
    st, j = asc("PATCH", f"/v1/appStoreVersions/{REJECTED_VERSION_ID}", body)
    print(st, json.dumps(j.get("attributes", j.get("errors", j)), ensure_ascii=False)[:300])


def ensure_block(desc, block):
    if EULA_URL not in desc:
        if desc and not desc.endswith("\n"):
            desc += "\n"
        desc = (desc + block).strip() + "\n"
    return desc


def cmd_descriptions(args):
    v = find_version()
    if not v:
        print("没有版本记录"); return
    print(f"目标版本 {v['attributes']['versionString']} 状态 {v['attributes']['appStoreState']}")
    st, j = asc("GET", f"/v1/appStoreVersions/{v['id']}/appStoreVersionLocalizations")
    for l in (j.get("data") or []):
        at = l["attributes"]
        locale = at["locale"]
        desc = at.get("description") or ""
        if EULA_URL in desc:
            print(f"{locale}: 已有 EULA 链接，跳过"); continue
        block = SUBSCRIPTION_BLOCK_EN if locale.startswith("en") else SUBSCRIPTION_BLOCK_ZH
        new_desc = ensure_block(desc, block)
        st2, j2 = asc("PATCH", f"/v1/appStoreVersionLocalizations/{l['id']}",
                      {"data": {"type": "appStoreVersionLocalizations", "id": l["id"],
                                "attributes": {"description": new_desc}}})
        print(locale, "->", st2, "OK" if st2 == 200 else json.dumps(j2.get("errors", j2), ensure_ascii=False)[:300])


def cmd_sub_localizations(args):
    st, j = asc("GET", f"/v1/subscriptions/{SUBSCRIPTION_ID}/subscriptionLocalizations")
    if j.get("errors"):
        print("查询失败:", json.dumps(j["errors"], ensure_ascii=False)[:400]); return
    existing = {l["attributes"]["locale"] for l in (j.get("data") or [])}
    print("已存在:", existing or "无")
    want = {"zh-Hans": SUB_ZH, "en-US": SUB_EN}
    for locale, meta in want.items():
        if locale in existing:
            print(locale, "已存在，跳过"); continue
        body = {"data": {"type": "subscriptionLocalizations",
                         "attributes": {"locale": locale, "name": meta["name"], "description": meta["desc"]},
                         "relationships": {"subscription": {"data": {"type": "subscriptions", "id": SUBSCRIPTION_ID}}}}}
        st2, j2 = asc("POST", f"/v1/subscriptions/{SUBSCRIPTION_ID}/subscriptionLocalizations", body)
        print(locale, "->", st2, "OK" if st2 in (200, 201) else json.dumps(j2.get("errors", j2), ensure_ascii=False)[:400])


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("inspect")
    p = sub.add_parser("rename"); p.add_argument("--version", required=True)
    sub.add_parser("descriptions")
    sub.add_parser("sub-localizations")
    args = ap.parse_args()
    {"inspect": cmd_inspect, "rename": cmd_rename,
     "descriptions": cmd_descriptions, "sub-localizations": cmd_sub_localizations}[args.cmd](args)


if __name__ == "__main__":
    main()
