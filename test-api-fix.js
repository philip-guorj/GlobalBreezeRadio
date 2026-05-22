/**
 * test-api-fix.js - 验证 API 404 问题是否修复
 * 用法: node test-api-fix.js
 */

const { chromium } = require('playwright');

async function testApiFix() {
    console.log('[测试] 开始验证 API 404 修复...');
    
    const browser = await chromium.launch({
        headless: false,
        args: ['--autoplay-policy=no-user-gesture-required']
    });
    
    const context = await browser.newContext();
    const page = await context.newPage();
    
    // 监听控制台
    page.on('console', msg => {
        const text = msg.text();
        if (text.includes('[loadStationsFromAPI]') || 
            text.includes('API') || 
            text.includes('✅') || 
            text.includes('❌')) {
            console.log('[页面日志]', text);
        }
    });
    
    // 监听网络请求
    page.on('request', req => {
        if (req.url().includes('radio-browser') || req.url().includes('api')) {
            console.log('[网络请求]', req.method(), req.url());
        }
    });
    
    page.on('response', res => {
        if (res.url().includes('radio-browser') || res.url().includes('stations/search')) {
            console.log('[网络响应]', res.status(), res.url());
        }
    });
    
    console.log('\n[测试步骤 1] 访问应用...');
    await page.goto('http://localhost:8080', { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForTimeout(3000);
    
    console.log('\n[测试步骤 2] 检查状态消息...');
    const statusMsg = await page.evaluate(() => {
        const el = document.getElementById('statusMessage');
        return el ? {
            display: el.style.display,
            text: el.textContent.substring(0, 100)
        } : null;
    });
    
    console.log('状态消息:', JSON.stringify(statusMsg, null, 2));
    
    if (statusMsg && statusMsg.text.includes('无法连接')) {
        console.log('\n❌ 测试失败: 仍然显示"无法连接电台服务器"');
        
        // 检查 API 请求是否成功
        const apiTest = await page.evaluate(async () => {
            try {
                const url = window.getApiUrl() + '/stations/search?limit=5&order=clickcount&reverse=true';
                console.log('[手动测试] 请求:', url);
                const res = await window.apiFetch(url, {}, 10000);
                return {
                    ok: res.ok,
                    status: res.status,
                    statusText: res.statusText
                };
            } catch(e) {
                return { error: e.message };
            }
        });
        
        console.log('API 手动测试结果:', apiTest);
        
    } else {
        console.log('\n✅ 测试通过: 状态消息正常（不显示错误）');
    }
    
    console.log('\n[测试步骤 3] 检查电台列表是否加载...');
    const stationCount = await page.evaluate(() => {
        return document.querySelectorAll('.station-item').length;
    });
    
    console.log(`电台数量: ${stationCount}`);
    
    if (stationCount > 0) {
        console.log('✅ 电台列表加载成功！');
    } else {
        console.log('❌ 电台列表未加载');
    }
    
    console.log('\n[测试完成] 浏览器保持打开，可按 Ctrl+C 退出');
    await page.waitForTimeout(60000);
    
    await browser.close();
}

testApiFix().catch(err => {
    console.error('测试失败:', err);
    process.exit(1);
});
