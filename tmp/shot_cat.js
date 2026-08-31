// 强制截图分类页（不看可见性），输出真实渲染
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
        localStorage.setItem('brUserToken', 'local-verify-token');
        localStorage.setItem('brUserInfo', JSON.stringify({ id: 'verify', name: '本地验证' }));
        localStorage.setItem('brLoginSkipped', '1');
        localStorage.setItem('brFirstVisit', '1');
    });
    await page.goto('http://localhost:8118/', { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(3500);
    await page.evaluate(() => {
        document.querySelectorAll('.br-auth-overlay, #splash, .loading-screen').forEach(el => el.remove());
        // 模拟已认证（本地无后端 API，body 无法自动获得 br-authenticated）
        document.body.classList.add('br-authenticated');
        window.switchCategory('category');
    });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: 'tmp/shot_cat_mobile.png' });
    console.log('mobile shot saved');

    // 深色模式
    await page.evaluate(() => document.documentElement.classList.add('br-dark-mode'));
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'tmp/shot_cat_mobile_dark.png' });
    console.log('dark shot saved');

    const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageD = await ctxD.newPage();
    await pageD.addInitScript(() => {
        localStorage.setItem('brUserToken', 'local-verify-token');
        localStorage.setItem('brUserInfo', JSON.stringify({ id: 'verify', name: '本地验证' }));
        localStorage.setItem('brLoginSkipped', '1');
        localStorage.setItem('brFirstVisit', '1');
    });
    await pageD.goto('http://localhost:8118/', { waitUntil: 'load', timeout: 30000 });
    await pageD.waitForTimeout(3500);
    await pageD.evaluate(() => {
        document.querySelectorAll('.br-auth-overlay, #splash, .loading-screen').forEach(el => el.remove());
        document.body.classList.add('br-authenticated');
        window.switchCategory('category');
    });
    await pageD.waitForTimeout(1200);
    await pageD.screenshot({ path: 'tmp/shot_cat_desktop.png' });
    console.log('desktop shot saved');
    await browser.close();
    console.log('DONE');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
