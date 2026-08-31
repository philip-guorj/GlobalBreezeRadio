// 诊断 app-container 为何 rect 为 0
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
        const st = document.createElement('style');
        st.textContent = '.app-container { display: block !important; }';
        st.id = 'force-show';
        document.head.appendChild(st);
        window.switchCategory('category');
    });
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => {
        const app = document.querySelector('.app-container');
        const html = document.documentElement;
        const body = document.body;
        const g = (el, p) => el ? getComputedStyle(el)[p] : 'N/A';
        const page0 = document.querySelector('.page-container.active');
        return {
            appComputedDisplay: g(app, 'display'),
            appInlineDisplay: app ? app.style.display : 'N/A',
            appRect: app ? JSON.stringify(app.getBoundingClientRect()) : 'N/A',
            htmlDisplay: g(html, 'display'),
            bodyDisplay: g(body, 'display'),
            bodyOverflow: g(body, 'overflow'),
            htmlHeight: g(html, 'height'),
            bodyHeight: g(body, 'height'),
            htmlClass: html.className,
            activePageRect: page0 ? JSON.stringify(page0.getBoundingClientRect()) : 'none',
            activePageDisplay: page0 ? g(page0, 'display') : 'N/A',
            catPageRect: document.querySelector('.cat-tiles-page') ? JSON.stringify(document.querySelector('.cat-tiles-page').getBoundingClientRect()) : 'none',
            forceShowExists: !!document.getElementById('force-show')
        };
    });
    console.log(JSON.stringify(r, null, 2));
    await browser.close();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
