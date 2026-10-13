"""
蜻蜓FM 节目表抓取 - Playwright 网络请求拦截方案
==============================================
使用 Playwright 渲染 qtfm.cn 电台页面，拦截所有 XHR/Fetch 请求，
找到加载节目表的真实 API 端点。
"""

import asyncio
import json
import os
import time
from datetime import datetime


async def intercept_qingting():
    """使用 Playwright 拦截 qtfm.cn 的网络请求"""

    report_file = "d:/Working/Claw/radio-pwa/scripts/qtfm_playwright_report.txt"

    def log(msg):
        print(msg)
        with open(report_file, 'a', encoding='utf-8') as f:
            f.write(msg + '\n')

    def log_json(data):
        text = json.dumps(data, ensure_ascii=False, indent=2)[:1000]
        log(text)

    # 清空报告文件
    open(report_file, 'w', encoding='utf-8').close()
    log(f"蜻蜓FM Playwright 请求拦截 Demo")
    log(f"开始时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    log("="*70)

    try:
        from playwright.async_api import async_playwright
    except ImportError:
        log("需要安装: pip install playwright && playwright install chromium")
        return

    # 收集的 API 请求
    api_requests = []
    api_responses = {}
    page_loaded = asyncio.Event()

    async def handle_response(response):
        url = response.url
        # 只拦截 JSON 请求和 API 调用
        if any(k in url.lower() for k in ['api', 'json', 'channel', 'program', 'radio',
                                            'schedule', 'playbill', 'capi', 'rapi',
                                            'data', 'nowplaying']):
            try:
                body = await response.text()
                if body and body.startswith('{'):
                    data = json.loads(body)
                    api_responses[url] = data
                    log(f"\n[请求] {response.status} {url}")
                    log(f"  响应: {json.dumps(data, ensure_ascii=False, indent=2)[:800]}")
            except:
                pass

    async def handle_request(request):
        url = request.url
        if any(k in url.lower() for k in ['api', 'json', 'channel', 'program', 'radio',
                                            'schedule', 'playbill', 'capi', 'rapi',
                                            'data', 'nowplaying', 'qtfm']):
            if url not in api_requests:
                api_requests.append(url)

    log("\n启动浏览器...")

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            viewport={"width": 1280, "height": 800},
        )
        page = await context.new_page()
        page.on("response", handle_response)
        page.on("request", handle_request)

        # 导航到第一个频道页面
        target_url = "https://www.qtfm.cn/radios/20500149"
        log(f"\n导航到: {target_url}")
        try:
            await page.goto(target_url, wait_until="networkidle", timeout=30000)
            log("页面加载完成 (networkidle)")
        except Exception as e:
            log(f"页面加载超时/错误: {e}")
            # 继续，可能部分加载

        await asyncio.sleep(2)
        await page.wait_for_timeout(2000)

        # 获取页面文本，看看有什么
        page_text = await page.inner_text("body")
        log(f"\n页面文本长度: {len(page_text)} 字符")

        # 搜索页面中的节目表相关文本
        if '节目' in page_text:
            log("页面包含「节目」关键词")
            # 定位节目表位置
            idx = page_text.find('节目')
            log(f"  上下文: {page_text[max(0,idx-50):idx+100]}")

        if '节目表' in page_text:
            log("页面包含「节目表」关键词")
            idx = page_text.find('节目表')
            log(f"  上下文: {page_text[max(0,idx-50):idx+100]}")

        # 尝试找到并点击"节目表"标签
        schedule_tab = await page.query_selector('text=节目表')
        if schedule_tab:
            log("\n找到「节目表」标签，点击...")
            await schedule_tab.click()
            await asyncio.sleep(2)
            await page.wait_for_timeout(2000)
            log("点击后页面文本 (节目表区域):")
            schedule_text = await page.inner_text("body")
            log(schedule_text[:2000])
        else:
            log("\n未找到「节目表」按钮，尝试其他选择器...")

            # 尝试各种选择器
            selectors = [
                'text=节目单', 'text=回听', 'text=节目',
                '[class*="tab"]', '[class*="schedule"]', '[class*="program"]',
                '[class*="playbill"]', 'a:has-text("节目")', 'div:has-text("节目")',
                'span:has-text("节目表")', 'li:has-text("节目")'
            ]
            for sel in selectors:
                try:
                    el = await page.query_selector(sel)
                    if el:
                        text = await el.inner_text()
                        log(f"  找到元素: {sel} -> {text[:100]}")
                        tag = await el.get_attribute("class")
                        log(f"    class: {tag}")
                except:
                    pass

        # 总结所有发现的 API
        log("\n" + "="*70)
        log("发现的 API 请求:")
        for req in sorted(set(api_requests)):
            log(f"  {req}")

        log("\n\n【结论】")
        log(f"API 请求总数: {len(set(api_requests))}")
        log(f"JSON 响应数: {len(api_responses)}")

        # 寻找节目表相关端点
        program_endpoints = [u for u in set(api_requests) if any(k in u for k in ['program', 'schedule', 'playbill', 'capi'])]
        if program_endpoints:
            log(f"\n节目表相关端点: {len(program_endpoints)}")
            for ep in program_endpoints:
                log(f"  {ep}")

        await browser.close()
        log(f"\n完成时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")


if __name__ == "__main__":
    asyncio.run(intercept_qingting())
