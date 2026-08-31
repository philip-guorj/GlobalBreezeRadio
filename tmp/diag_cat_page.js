// 诊断：页面加载后 DOM 状态
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    page.on('pageerror', e => errors.push('PAGEERROR: ' + String(e).slice(0, 300)));

    await page.goto('http://localhost:8118/', { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(4000);

    const info = await page.evaluate(() => {
        const vis = el => el ? getComputedStyle(el).display + '/' + getComputedStyle(el).visibility : 'N/A';
        return {
            title: document.title,
            tabs: Array.from(document.querySelectorAll('.category-tab')).map(t => t.dataset.category + '=>' + vis(t)),
            bodyChildren: Array.from(document.body.children).slice(0, 12).map(c => c.tagName + '.' + (c.className || '').toString().slice(0, 40)),
            splash: document.querySelector('#splash, .splash, #loading, .loading-screen') ? 'exists' : 'none',
            mainView: document.querySelector('.main-view, #mainView, #appView') ? vis(document.querySelector('.main-view, #mainView, #appView')) : 'none',
            url: location.href
        };
    });
    console.log(JSON.stringify(info, null, 2));
    console.log('--- console errors ---');
    errors.forEach(e => console.log(e));
    await browser.close();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
