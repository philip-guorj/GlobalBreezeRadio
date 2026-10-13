"""
蜻蜓FM 节目表抓取可行性 Demo
============================
探索从 qtfm.cn 网页端获取电台节目表的多种方法
"""

import requests
import re
import json
import time
from urllib.parse import urlparse, urljoin
from datetime import datetime, date, timedelta


def section(title):
    print(f"\n{'='*70}")
    print(f"  {title}")
    print(f"{'='*70}")


# ===========================================
# 1. 获取原始页面 HTML 源码，寻找 API 端点
# ===========================================
section("1. 获取 qtfm.cn 电台页面原始 HTML 源码")

# KNOWN_ID = 386  # 安阳交通广播 (网页验证)
# 中国之声在蜻蜓FM中 ID 可能是 1
known_ids = [1, 386, 461, 409, 315, 3]
found_endpoints = set()

for radio_id in known_ids:
    url = f"https://www.qtfm.cn/radios/{radio_id}"
    print(f"\n[+] 尝试 {url} ...")
    try:
        resp = requests.get(url, timeout=10, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        })
        html = resp.text
        print(f"    HTTP {resp.status_code}, HTML 长度: {len(html)} 字符")

        # 查找所有 script 标签内容
        scripts = re.findall(r'<script[^>]*>([^<]+)</script>', html)
        api_urls = set()
        for script in scripts:
            # 查找 API 端点 URL 模式
            urls = re.findall(r'https?://[a-zA-Z0-9.-]+(?:/api/[a-zA-Z0-9/_.?=&%-]+|/v[0-9]+/[a-zA-Z0-9/_.?=&%-]+)', script)
            for u in urls:
                api_urls.add(u)

        # 查找 data-* 属性中的 API URL
        data_apis = re.findall(r'data-api=[\'"]([^\'"]+)[\'"]', html)
        for u in data_apis:
            if u.startswith('/'):
                u = urljoin(url, u)
            api_urls.add(u)

        if api_urls:
            print(f"    发现 {len(api_urls)} 个可能的 API 端点:")
            for u in sorted(api_urls):
                print(f"      - {u}")
                found_endpoints.add(u)
        else:
            print(f"    未在 HTML 中找到显式 API 端点")

        # 提取页面标题
        title_match = re.search(r'<title>(.*?)</title>', html, re.DOTALL)
        if title_match:
            print(f"    页面标题: {title_match.group(1)}")

    except Exception as e:
        print(f"    错误: {e}")


# ===========================================
# 2. 探测已知/猜测的 API 端点
# ===========================================
section("2. 探测可能的 API 端点")

# 常见蜻蜓FM API 域名
api_domains = [
    "https://i.qingting.fm",      # 旧版
    "https://api.open.qtfm.cn",   # 开放平台新版
    "https://api.qtfm.cn",
    "https://data.qingting.fm",
    "https://api.qingting.fm",
    "https://www.qtfm.cn",
]

# 测试各种可能的端点
test_endpoints = []

for domain in api_domains:
    for radio_id in [386, 1, 461]:
        test_endpoints.extend([
            f"{domain}/wapi/channels/{radio_id}",
            f"{domain}/wapi/channels/{radio_id}/programs",
            f"{domain}/wapi/programs/channel/{radio_id}",
            f"{domain}/v3/radio/program/schedule?radio_id={radio_id}",
            f"{domain}/v6/radio/program/schedule?radio_id={radio_id}",
            f"{domain}/api/v3/radio/program/schedule?radio_id={radio_id}",
            f"{domain}/api/v6/radio/program/schedule?radio_id={radio_id}",
            f"{domain}/api/radio/schedule?channel_id={radio_id}",
            f"{domain}/api/radio/programs?channel_id={radio_id}",
            f"{domain}/api/radio/{radio_id}/programs",
            f"{domain}/api/channel/{radio_id}/programs",
            f"{domain}/media/v7/channellives/{radio_id}/programs",
        ])

# 去重
test_endpoints = list(set(test_endpoints))

for endpoint in test_endpoints:
    try:
        resp = requests.get(endpoint, timeout=5, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://www.qtfm.cn/",
        })
        text = resp.text[:300]  # 只取前300字符
        if resp.status_code == 200 and text:
            try:
                # 尝试解析 JSON
                data = resp.json()
                print(f"\n[OK] {endpoint}")
                print(f"    状态: {resp.status_code}, JSON 响应")
                print(f"    键: {list(data.keys())}")
                if isinstance(data, dict):
                    # 检查是否有节目表数据
                    if 'data' in data:
                        print(f"    data 类型: {type(data['data']).__name__}")
                    if 'errcode' in data:
                        print(f"    errcode: {data['errcode']}, errmsg: {data.get('errmsg','')}")
            except:
                print(f"\n[?] {endpoint}")
                print(f"    状态: {resp.status_code}, 非 JSON: {text[:150]}")
        elif resp.status_code == 200 and not text:
            print(f"\n[?] {endpoint}")
            print(f"    状态: 200, 但响应为空")
        elif resp.status_code != 404:
            print(f"\n[?] {endpoint}")
            print(f"    状态: {resp.status_code}, 长度: {len(text)}")
    except Exception as e:
        pass  # 超时/连接失败，忽略


# ===========================================
# 3. 从旧版 wapi 排查（已知已被废弃）
# ===========================================
section("3. 测试旧版 i.qingting.fm wapi 端点")

for radio_id in [386, 1, 461]:
    url = f"https://i.qingting.fm/wapi/channels/{radio_id}"
    print(f"\n[+] GET {url}")
    try:
        resp = requests.get(url, timeout=5, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        })
        print(f"    HTTP {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"    响应: {json.dumps(data, ensure_ascii=False, indent=2)[:500]}")
        else:
            print(f"    失败: {resp.text[:200]}")
    except Exception as e:
        print(f"    错误: {e}")


# ===========================================
# 4. 测试 qtfm.cn 自身的 AJAX 端点
# ===========================================
section("4. 测试 qtfm.cn 自身 AJAX 端点")

today = date.today()
date_str = today.strftime("%Y-%m-%d")

# 尝试爬取 qtfm.cn 上实际的节目表渲染页面
for radio_id in known_ids:
    # 访问标准电台页面, 看是否有 schedule 子页面
    for path in [f"/radios/{radio_id}/schedule", f"/radios/{radio_id}?tab=schedule"]:
        url = f"https://www.qtfm.cn{path}"
        print(f"\n[+] GET {url}")
        try:
            resp = requests.get(url, timeout=8, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            })
            html = resp.text
            # 查找关键词确定页面类型
            has_schedule = "schedule" in html.lower() or "节目" in html
            title_m = re.search(r'<title>(.*?)</title>', html, re.DOTALL)
            title = title_m.group(1) if title_m else "N/A"
            print(f"    HTTP {resp.status_code}, 长度: {len(html)}, 标题: {title}")
            if has_schedule:
                print(f"    包含 [节目/schedule] 关键词!")

            # 提取可能的 API 端点
            apis = re.findall(r'(?:fetch|axios|get|ajax)\s*\(\s*[\'"]([^\'"]+api[^\'"]+)[\'"]', html, re.IGNORECASE)
            for a in apis:
                print(f"    发现 API: {a[:200]}")
        except Exception as e:
            print(f"    错误: {e}")


# ===========================================
# 5. 尝试获取 qtfm 前端 JS bundle 中的路由
# ===========================================
section("5. 尝试获取前端 JS 文件中的 API 路由")

# 先获取主页的 HTML，寻找 JS 入口文件
try:
    resp = requests.get("https://www.qtfm.cn/", timeout=10, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    })
    html = resp.text
    # 查找所有 .js 文件引用
    js_files = re.findall(r'(?:src|href)=[\'"]([^\'"]+\.js[^\'"]*)[\'"]', html)
    print(f"主页 JS 文件引用:")
    for jsf in js_files:
        if jsf.startswith('/'):
            jsf = "https://www.qtfm.cn" + jsf
        print(f"  - {jsf}")

    # 取前几个 JS 文件搜索 API 端点
    for jsf in list(set(js_files))[:5]:
        if jsf.startswith('/'):
            jsf = "https://www.qtfm.cn" + jsf
        elif not jsf.startswith('http'):
            continue
        try:
            resp2 = requests.get(jsf, timeout=5, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            })
            content = resp2.text
            # 查找 API URL 模式
            apis = re.findall(r'https?://[a-zA-Z0-9.-]+/(?:api|v[0-9])/[a-zA-Z0-9/_.?=&%-]+', content)
            if apis:
                print(f"\n  JS: {jsf.split('/')[-1][:60]} ({len(content)} 字符)")
                for api in list(set(apis))[:10]:
                    print(f"    -> {api}")
                    found_endpoints.add(api)
        except Exception:
            pass
except Exception as e:
    print(f"获取主页失败: {e}")


# ===========================================
# 总结
# ===========================================
section("总结")

print(f"发现的所有潜在 API 端点:")
for ep in sorted(found_endpoints):
    print(f"  {ep}")

print("\n重要提示:")
print("- 蜻蜓FM开放平台API要求 client_id + access_token (需商务合作)")
print("- 旧版 wapi (i.qingting.fm) 已废弃，返回版本过期")
print("- 网页版是 SPA(React/Vue)，节目表数据通过 AJAX 异步加载")
print("- 即使获取了原始 HTML，核心数据也不在 HTML 中，而是在 JS bundle 里")
print("- 可行路径如下:")
print("  1. 反向代理 qtfm.cn 的 API，通过拦截前端请求抓取(需要认证)")
print("  2. 使用 Playwright/Selenium 渲染页面后提取 DOM 节目表")
print("  3. 申请蜻蜓FM开放平台的商务合作，获取正式 API 接入")
print("  4. 寻找其他来源的中国电台 EPG 数据")
print(f"\n测试时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
