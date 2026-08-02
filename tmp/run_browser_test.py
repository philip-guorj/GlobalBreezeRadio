#!/usr/bin/env python3
"""运行 Playwright 测试验证页面加载无 JS 错误"""
import subprocess, os, time, threading, http.server, socketserver, sys

os.chdir(r"d:\Working\Claw\radio-pwa")

# 启动本地 HTTP 服务器
server = socketserver.TCPServer(('127.0.0.1', 8125), http.server.SimpleHTTPRequestHandler)
t = threading.Thread(target=server.serve_forever, daemon=True)
t.start()
time.sleep(0.5)
print(f"HTTP 服务器已启动: http://127.0.0.1:8125/www/")

# 编写 Playwright 测试
test_js = r"""
const { chromium } = require('playwright');
const path = require('path');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36'
    });
    const page = await context.newPage();

    // 收集所有 console 消息
    const logs = [];
    const errors = [];
    page.on('console', msg => logs.push({ type: msg.type(), text: msg.text() }));
    page.on('pageerror', err => errors.push(err.message));

    console.log('正在加载页面...');
    await page.goto('http://127.0.0.1:8125/www/', { 
        waitUntil: 'load', 
        timeout: 15000 
    });
    
    // 等待脚本执行
    await page.waitForTimeout(2000);

    // 检查关键全局变量
    const checks = await page.evaluate(() => {
        const results = {};
        // PlayerCore 模块
        results['window.PlayerCore存在'] = typeof window.PlayerCore !== 'undefined';
        results['PlayerCore.playStation'] = typeof window.PlayerCore?.playStation === 'function';
        results['PlayerCore.playNextStation'] = typeof window.PlayerCore?.playNextStation === 'function';
        results['PlayerCore.playPreviousStation'] = typeof window.PlayerCore?.playPreviousStation === 'function';
        results['PlayerCore.togglePlay'] = typeof window.PlayerCore?.togglePlay === 'function';
        results['PlayerCore.stopPlayback'] = typeof window.PlayerCore?.stopPlayback === 'function';
        results['PlayerCore.reportPlayback'] = typeof window.PlayerCore?.reportPlayback === 'function';

        // 桩函数完整性
        results['sm.playStation'] = typeof window.playStation === 'function';
        results['sm.playNextStation'] = typeof window.playNextStation === 'function';
        results['sm.playPreviousStation'] = typeof window.playPreviousStation === 'function';
        results['sm.togglePlay'] = typeof window.togglePlay === 'function';
        results['sm.stopPlayback'] = typeof window.stopPlayback === 'function';
        results['sm.reportPlayback'] = typeof window.reportPlayback === 'function';
        results['sm.startAutoReport'] = typeof window.startAutoReport === 'function';
        results['sm.startListenSession'] = typeof window.startListenSession === 'function';
        results['sm._tryAutoResume'] = typeof window._tryAutoResume === 'function';

        // HLS 模块
        results['window.initHlsPlayback'] = typeof window.initHlsPlayback === 'function';
        results['window._isCorsRestricted'] = typeof window._isCorsRestricted === 'function';

        // Renderer 模块
        results['window.displayStations'] = typeof window.displayStations === 'function';
        results['window.updateStationHighlight'] = typeof window.updateStationHighlight === 'function';
        results['window.startMarquee'] = typeof window.startMarquee === 'function';

        // 核心数据
        results['window.stations'] = Array.isArray(window.stations);
        results['window.stations.length'] = window.stations?.length || 0;
        results['window.currentStationIndex'] = typeof window.currentStationIndex === 'number';

        // __BR 引用
        results['window.__BR存在'] = typeof window.__BR !== 'undefined';

        return results;
    });

    console.log('\n========== 运行环境检查 ==========');
    let ok = 0, fail = 0;
    for (const [key, val] of Object.entries(checks)) {
        const status = val ? '✅' : '❌';
        if (val) ok++; else fail++;
        console.log(`  ${status} ${key}: ${JSON.stringify(val)}`);
    }

    console.log(`\n检查结果: ${ok} 通过, ${fail} 失败`);

    // 检查 JS 错误
    const ourErrors = errors.filter(e => {
        const ignore = ['_selectByDate', 'Failed to load resource', 'net::ERR_CONNECTION_REFUSED', '404', '400'];
        return !ignore.some(x => e.includes(x));
    });

    console.log('\n========== JS 运行时错误 ==========');
    if (ourErrors.length === 0) {
        console.log('✅ 无新引入的 JS 运行时错误');
    } else {
        for (const e of ourErrors) console.log(`❌ ${e}`);
    }

    // 检查 console.warn/error（忽略已知的外部资源问题）
    console.log('\n========== Console 警告/错误 ==========');
    const relevantErrors = logs.filter(l => 
        (l.type === 'error' || l.type === 'warning') &&
        !l.text.includes('_selectByDate') &&
        !l.text.includes('net::ERR_') &&
        !l.text.includes('Failed to load')
    );
    if (relevantErrors.length === 0) {
        console.log('✅ 无相关 console 错误/警告');
    } else {
        for (const l of relevantErrors) console.log(`  ${l.type}: ${l.text}`);
    }

    // 测试桩函数调用（不会实际播放）
    console.log('\n========== 桩函数调用测试 ==========');
    const stubTest = await page.evaluate(() => {
        try {
            // 这些桩函数应该有 PlayerCore 的引用
            const hasPlayerCoreRef = window.playStation.toString().includes('window.PlayerCore.playStation');
            return { playStation_stub_correct: hasPlayerCoreRef };
        } catch(e) {
            return { error: e.message };
        }
    });
    
    if (stubTest.playStation_stub_correct) {
        console.log('✅ playStation 桩函数正确委托到 window.PlayerCore');
    } else {
        console.log(`⚠️  桩函数检查: ${JSON.stringify(stubTest)}`);
    }

    console.log('\n========== 总结 ==========');
    const passed = fail === 0 && ourErrors.length === 0;
    if (passed) {
        console.log('🎉 全部检查通过！系统可以正常启动。');
    } else {
        console.log(fail > 0 ? `❌ 有 ${fail} 个变量检查失败` : '');
        if (ourErrors.length > 0) console.log(`❌ 有 ${ourErrors.length} 个 JS 错误`);
        process.exit(1);
    }

    await browser.close();
})().catch(e => {
    console.error('测试失败:', e.message);
    process.exit(1);
});
"""

with open("tmp\quick_test.mjs", "w", encoding="utf-8") as f:
    f.write(test_js)

result = subprocess.run(
    ["node", "tmp\quick_test.mjs"],
    capture_output=True, text=True, timeout=60
)

print(result.stdout)
if result.stderr:
    # 过滤掉 Playwright 内部信息
    lines = [l for l in result.stderr.split("\n") if not l.startswith("[") and l.strip()]
    for l in lines:
        print(l)

server.shutdown()
print("\n服务器已关闭")

if result.returncode != 0:
    print("❌ 测试未完全通过")
    sys.exit(result.returncode)
else:
    print("🎉 验证成功！")
