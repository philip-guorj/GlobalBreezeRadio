"""
蜻蜓FM 节目表抓取 Demo v3 - 攻破 rapi.qtfm.cn 节目表 API
=========================================================
输出重定向到文件
"""

import requests
import json
import re
import time
import sys
from datetime import datetime

# 重定向输出到文件
log_file = "d:/Working/Claw/radio-pwa/scripts/qtfm_demo_output.txt"

def section(title):
    line = f"\n{'='*70}\n  {title}\n{'='*70}\n"
    print(line, end='')
    with open(log_file, 'a', encoding='utf-8') as f:
        f.write(line)

def log(msg):
    print(msg)
    with open(log_file, 'a', encoding='utf-8') as f:
        f.write(msg + '\n')

# 清空日志文件
open(log_file, 'w', encoding='utf-8').close()
log("蜻蜓FM API 探测 Demo v3")
log(f"开始时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")

headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.qtfm.cn/",
    "Origin": "https://www.qtfm.cn",
}

BASE = "https://rapi.qtfm.cn"


# ===========================================
# 1. 获取全部频道列表
# ===========================================
section("1. 获取全部频道列表")

all_channels = []
page = 1
while True:
    url = f"{BASE}/channels?page={page}&pagesize=50"
    try:
        resp = requests.get(url, timeout=8, headers=headers)
        data = resp.json()
        channels = data.get("Data", [])
        if not channels:
            break
        all_channels.extend(channels)
        log(f"  第 {page} 页: {len(channels)} 个频道")
        page += 1
        if page > 30:
            break
        time.sleep(0.3)
    except Exception as e:
        log(f"  第 {page} 页错误: {e}")
        break

log(f"\n总共获取 {len(all_channels)} 个频道")

for i, ch in enumerate(all_channels[:10]):
    np = ch.get("nowplaying", {})
    np_text = f"{np.get('name','?')} [{np.get('start_time','?')}-{np.get('end_time','?')}]" if np else "无"
    log(f"  [{ch['content_id']}] {ch['title']} -> {np_text}")


# ===========================================
# 2. 探索 /capi/ 端点
# ===========================================
section("2. 探索 /capi/ 端点")

first_id = all_channels[0]["content_id"] if all_channels else 20500149
log(f"使用第一个频道 ID: {first_id} ({all_channels[0]['title'] if all_channels else '?'})")

capi_endpoints = [
    f"/capi/channel/{first_id}",
    f"/capi/channel/{first_id}?user_id=0",
    f"/capi/channel/{first_id}?user_id={first_id}",
    f"/capi/playbill/{first_id}",
    f"/capi/playbill/{first_id}?user_id=0",
    f"/capi/program/{first_id}",
    f"/capi/schedule/{first_id}",
    f"/capi/schedule/{first_id}?user_id=0",
]

first_ch = all_channels[0] if all_channels else {}
playbill_id = first_ch.get("nowplaying", {}).get("playbill_id", "")
playbill_rid = first_ch.get("nowplaying", {}).get("playbill_rid", "")
log(f"playbill_id={playbill_id}, playbill_rid={playbill_rid}")
if playbill_id:
    capi_endpoints += [
        f"/capi/playbill/{playbill_id}",
        f"/capi/playbill/{playbill_id}?user_id=0",
        f"/capi/playbill/{playbill_id}?date=2026-07-20",
    ]

for ep in capi_endpoints:
    url = f"{BASE}{ep}"
    try:
        resp = requests.get(url, timeout=5, headers=headers)
        text = resp.text[:800]
        if resp.status_code == 200 and len(resp.text) > 5:
            log(f"\n[OK] {url}")
            log(f"    HTTP {resp.status_code}, {len(resp.text)} 字符")
            try:
                data = resp.json()
                log(f"    {json.dumps(data, ensure_ascii=False, indent=2)[:700]}")
            except:
                log(f"    (非 JSON) {text[:400]}")
        else:
            log(f"\n[ ] {url}")
            log(f"    HTTP {resp.status_code}: {text[:200]}")
    except Exception as e:
        log(f"\n[X] {url} -> {e}")


# ===========================================
# 3. playbill 节目表端点
# ===========================================
section("3. 探索 playbill 节目表端点")

playbill_rids = set()
for ch in all_channels:
    np = ch.get("nowplaying", {})
    if np.get("playbill_rid"):
        playbill_rids.add(np["playbill_rid"])
    if np.get("playbill_id"):
        playbill_rids.add(np["playbill_id"])

log(f"找到 {len(playbill_rids)} 个 playbill 引用:")
for rid in list(playbill_rids)[:10]:
    log(f"  playbill_rid/id: {rid}")

for rid in list(playbill_rids)[:3]:
    for base_path in ["/capi/playbill", "/api/playbill", "/playbill", "/capi/schedule", "/api/schedule"]:
        for suffix in [f"/{rid}", f"/{rid}?date=2026-07-20", f"?id={rid}"]:
            url = f"{BASE}{base_path}{suffix}"
            try:
                resp = requests.get(url, timeout=5, headers=headers)
                if resp.status_code == 200 and len(resp.text) > 10:
                    log(f"\n[OK] {url}")
                    try:
                        data = resp.json()
                        log(f"    {json.dumps(data, ensure_ascii=False, indent=2)[:600]}")
                    except:
                        log(f"    {resp.text[:300]}")
            except:
                pass


# ===========================================
# 4. 分析 playbill 字段
# ===========================================
section("4. 分析 nowplaying playbill 数据")

rich_channels = [ch for ch in all_channels if ch.get("nowplaying", {}).get("playbill_id")]
log(f"有 playbill 数据的频道: {len(rich_channels)} / {len(all_channels)}")
for ch in rich_channels[:5]:
    np = ch["nowplaying"]
    log(f"\n  [{ch['content_id']}] {ch['title']}")
    log(f"    nowplaying: {np.get('name')} ({np.get('start_time')}-{np.get('end_time')})")
    log(f"    playbill_id: {np.get('playbill_id')}, playbill_rid: {np.get('playbill_rid')}")

# 尝试其他 playbill API 路径
if rich_channels:
    sample = rich_channels[0]
    pid = sample["nowplaying"]["playbill_id"]
    rid = sample["nowplaying"]["playbill_rid"]

    for path in [f"/playbill/{pid}", f"/playbill/{pid}/{rid}",
                 f"/playbill?pid={pid}", f"/playbill/{pid}?date=2026-07-20",
                 f"/v3/playbill/{pid}", f"/v3/playbill/{pid}?date=2026-07-20",
                 f"/capi/playbill_date?channel_id={rid}&date=2026-07-20",
                 f"/capi/playbill_week?channel_id={rid}",
                 f"/capi/playbill_list?channel_id={rid}"]:
        url = f"{BASE}{path}"
        try:
            resp = requests.get(url, timeout=5, headers=headers)
            log(f"\n[{resp.status_code}] {url}")
            if resp.status_code == 200 and len(resp.text) > 10:
                log(f"    {resp.text[:500]}")
        except:
            pass


# ===========================================
# 5. 深入 JS bundle
# ===========================================
section("5. 深入 JS bundle 提取路由")

log("下载 JS bundle 进行深度分析...")
try:
    resp = requests.get(
        "https://www.qtfm.cn/main.78bf84af80ebb767cea4.js",
        timeout=15, headers=headers
    )
    js = resp.text
    log(f"JS bundle: {len(js)} 字符")

    all_paths = re.findall(r"['\"`](/[a-z]+/[a-zA-Z0-9_/{}[\]?=&.,%-]{5,})['\"`]", js)

    keywords = ['program', 'channel', 'radio', 'schedule', 'playbill', 'live', 'search',
                'capi', 'ondemand', 'bill', 'week', 'plan', 'time', 'tab']
    interesting = [p for p in all_paths if any(k in p.lower() for k in keywords)]

    log(f"\n节目/频道相关路径 ({len(set(interesting))} 个):")
    for p in sorted(set(interesting)):
        log(f"  {p}")

    # 查找 API 调用模式
    api_calls = re.findall(r"(?:get|fetch|request|ajax)\s*\(\s*['\"`]([^'\"`]+)['\"`]", js[:500000], re.IGNORECASE)
    interesting_calls = [c for c in api_calls if any(k in c.lower() for k in keywords)]
    log(f"\nAPI 调用模式 ({len(set(interesting_calls))} 个):")
    for c in sorted(set(interesting_calls)):
        log(f"  {c}")

except Exception as e:
    log(f"分析失败: {e}")


# ===========================================
# 6. 尝试单频道详情
# ===========================================
section("6. 尝试单频道详情")

test_id = first_id
for domain in ["https://rapi.qtfm.cn"]:
    for path in [f"/channels/{test_id}", f"/api/channels/{test_id}",
                 f"/channels/{test_id}/programs", f"/channels/{test_id}/schedule",
                 f"/capi/playbill_week?channel_id={test_id}"]:
        url = f"{domain}{path}"
        try:
            resp = requests.get(url, timeout=5, headers=headers)
            if resp.status_code == 200 and len(resp.text) > 10:
                log(f"\n[OK] {url} -> {resp.status_code}, {len(resp.text)} 字符")
                try:
                    data = resp.json()
                    log(f"    {json.dumps(data, ensure_ascii=False, indent=2)[:500]}")
                except:
                    log(f"    {resp.text[:200]}")
        except:
            pass


# ===========================================
section("最终总结")
log(f"发现的关键 API:")
log(f"  1. rapi.qtfm.cn/channels  -> 频道列表（含 nowplaying 当前节目）")
log(f"  2. playbill_id / playbill_rid  -> 节目表ID")
log("")
log(f"当前结论:")
log(f"  - rapi.qtfm.cn/channels 返回完整频道列表，含当前节目的名称和时间")
log(f"  - 频道 ID 已从旧版数字(如386)变为 content_id(如20500149)")
log(f"  - 总频道数: {len(all_channels)}")
log(f"  - 但完整周节目表(playbill/schedule)的 API 端点仍需进一步寻找")
log(f"  - 可能方案: 用 Playwright 渲染页面后拦截网络请求抓取真实 API 调用")
log(f"\n测试时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
