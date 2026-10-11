"""
蜻蜓FM 节目表抓取 Demo v2 - 深入探索 rapi.qtfm.cn API
=====================================================
从控制台发现了关键 API 端点: rapi.qtfm.cn/channels/{id}
"""

import requests
import json
import re
from datetime import datetime, date, timedelta


def section(title):
    print(f"\n{'='*70}")
    print(f"  {title}")
    print(f"{'='*70}")

headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.qtfm.cn/",
    "Origin": "https://www.qtfm.cn",
}


# ===========================================
# 1. 测试 rapi.qtfm.cn API
# ===========================================
section("1. 测试 rapi.qtfm.cn API 端点")

# 已知的蜻蜓FM电台ID可能需要从其他渠道获取
# 让我们先探测一下 rapi.qtfm.cn 有哪些端点

endpoints = [
    "/channels",
    "/channels?page=1&pagesize=10",
    "/channels?type=live",
    "/channels/386",
    "/channels/1",
    "/channels/461",
    "/channels/409",
    "/channels/3",
    "/channels/1001",
    "/channels/1002",
    "/channels/1003",
    "/channels/2000",
    "/channels/4130",
    "/channels/4131",
]

for ep in endpoints:
    url = f"https://rapi.qtfm.cn{ep}"
    try:
        resp = requests.get(url, timeout=5, headers=headers)
        text = resp.text[:500]
        print(f"\n[+] {url}")
        print(f"    HTTP {resp.status_code}, {len(resp.text)} 字符")
        if resp.status_code == 200 and resp.text.strip():
            try:
                data = resp.json()
                print(f"    JSON 键: {list(data.keys()) if isinstance(data, dict) else type(data).__name__}")
                print(f"    内容: {json.dumps(data, ensure_ascii=False, indent=2)[:600]}")
            except:
                print(f"    (非 JSON) {text[:300]}")
        else:
            print(f"    响应: {text[:200]}")
    except Exception as e:
        print(f"    错误: {type(e).__name__}: {e}")


# ===========================================
# 2. 探索 rapi.qtfm.cn 的 channels 列表
# ===========================================
section("2. 探索 rapi.qtfm.cn 的渠道列表")

# 尝试获取频道列表
for path in ["/channels", "/channels/list", "/channels/page", "/channels/all"]:
    url = f"https://rapi.qtfm.cn{path}"
    try:
        resp = requests.get(url, timeout=5, headers=headers)
        if resp.status_code == 200 and len(resp.text) > 10:
            print(f"\n[+] {url} -> {resp.status_code}, {len(resp.text)} 字符")
            try:
                data = resp.json()
                print(f"    {json.dumps(data, ensure_ascii=False, indent=2)[:800]}")
            except:
                print(f"    (非 JSON) {resp.text[:300]}")
    except:
        pass


# ===========================================
# 3. 尝试寻找正确的中国之声电台ID
# ===========================================
section("3. 尝试寻找关键频道的正确ID")

# 从 radio-browser 获取中国之声的信息
try:
    resp = requests.get(
        "https://de1.api.radio-browser.info/json/stations/byname/中国之声",
        timeout=10,
        headers={"User-Agent": "radio-pwa/3.0"}
    )
    if resp.status_code == 200:
        stations = resp.json()
        print(f"radio-browser 找到 {len(stations)} 个匹配电台:")
        for s in stations[:3]:
            print(f"  - {s.get('name')} | URL: {s.get('url')[:60]}")
            print(f"    国家: {s.get('country')}, 语言: {s.get('language')}")
            print(f"    首页: {s.get('homepage')}")
except Exception as e:
    print(f"radio-browser 搜索失败: {e}")


# ===========================================
# 4. 尝试搜索 rapi.qtfm.cn 上的电台
# ===========================================
section("4. 搜索 rapi.qtfm.cn 上的频道")

search_terms = ["中国之声", "音乐之声", "交通广播", "News", "CRI"]
for term in search_terms:
    for path in [f"/channels/search?q={term}", f"/search?keyword={term}", f"/channels?keyword={term}"]:
        url = f"https://rapi.qtfm.cn{path}"
        try:
            resp = requests.get(url, timeout=5, headers=headers)
            if resp.status_code == 200 and len(resp.text) > 10:
                print(f"\n[+] {url} -> {resp.status_code}")
                try:
                    data = resp.json()
                    print(f"    {json.dumps(data, ensure_ascii=False, indent=2)[:600]}")
                except:
                    print(f"    {resp.text[:300]}")
        except:
            pass


# ===========================================
# 5. 尝试旧版蜻蜓 FM API（可能需要反向工程前端JS）
# ===========================================
section("5. 从 main JS bundle 中提取 API 路由")

# 下载并分析 JS bundle
print("正在下载 main JS bundle...")
try:
    resp = requests.get("https://www.qtfm.cn/main.78bf84af80ebb767cea4.js", timeout=15, headers=headers)
    js = resp.text
    print(f"JS bundle 大小: {len(js)} 字符")

    # 搜索 rapi.qtfm.cn 或其他 API 域名的所有路径
    apis = re.findall(r'["\'](https?://rapi\.qtfm\.cn[^"\']+)["\']', js)
    print(f"\nrapi.qtfm.cn 相关 URL ({len(set(apis))} 个):")
    for api in sorted(set(apis))[:20]:
        print(f"  {api}")

    # 也搜索 sss.qingting.fm
    apis2 = re.findall(r'["\'](https?://[a-z.]+qingting[a-z.]+[^"\']+)["\']', js)
    print(f"\n其他 qingting 域名 URL ({len(set(apis2))} 个):")
    for api in sorted(set(apis2))[:20]:
        print(f"  {api}")

    # 搜索 /api/ 或 /v(数字)/ 模式（相对路径）
    apis3 = re.findall(r'["\'](/[a-z]+/[a-zA-Z0-9/_{}.?=&%-]{5,})["\']', js)
    api_routes = [a for a in apis3 if any(k in a for k in ['channel', 'program', 'radio', 'schedule', 'live', 'search'])]
    print(f"\n频道/节目相关相对路径 ({len(set(api_routes))} 个):")
    for api in sorted(set(api_routes))[:20]:
        print(f"  {api}")

except Exception as e:
    print(f"下载失败: {e}")


# ===========================================
# 6. 测试 sss.qtfm.cn 上的其他 API
# ===========================================
section("6. 测试 sss.qtfm.cn 相关端点")

for path in ["/v3/backward-red.png", "/qt-web/qt-jssdk/dist/js/qt-jssdk-1.4.69.js"]:
    url = f"https://sss.qtfm.cn{path}"
    try:
        resp = requests.get(url, timeout=5, headers=headers)
        print(f"\n[+] {url} -> {resp.status_code}, {len(resp.content)} 字节")
        if 'js' in path:
            # 搜索 API 端点
            apis = re.findall(r'rapi\.qtfm\.cn[^"\'\\s,;)]+', resp.text)
            for a in set(apis)[:5]:
                print(f"  rapi.qtfm.cn: {a}")
    except Exception as e:
        print(f"  错误: {e}")


section("总结")
print("关键发现:")
print("1. rapi.qtfm.cn 是蜻蜓FM Web 前端当前使用的 API 域名")
print("2. rapi.qtfm.cn/channels/{id} 返回电台详情")
print("3. 旧版 i.qingting.fm/wapi/ 已被废弃（返回版本过期）")
print("4. 需要找到节目表专用的 API 路径（可能在 JS bundle 中）")
print(f"\n测试时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
