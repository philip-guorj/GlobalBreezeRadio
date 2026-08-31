// 用 Playwright 实测线上 globalbreezeradio.com 的"我的"页面自动播放卡片
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 400, height: 800 } });

    // 捕获 console 错误
    page.on('console', m => {
        if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 300));
    });
    page.on('pageerror', e => console.log('[pageerror]', e.message));

    await page.goto('https://globalbreezeradio.com/', { waitUntil: 'networkidle', timeout: 30000 }).catch(e => console.log('goto err', e.message));
    await page.waitForTimeout(3000);

    // 找"我的"tab
    const tabs = await page.$$eval('[data-tab], .tab, [class*="tab"]', els => els.map(e => ({ cls: e.className, text: (e.textContent || '').trim().slice(0, 20), id: e.id })));
    console.log('tabs:', JSON.stringify(tabs).slice(0, 800));

    // 尝试点击"我的"
    const clicked = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('*'));
        const mine = els.find(e => (e.textContent || '').trim() === '我的' && e.children.length === 0);
        if (mine) { mine.click(); return true; }
        const mine2 = els.find(e => (e.textContent || '').includes('我的') && e.children.length < 3 && e.offsetWidth > 0);
        if (mine2) { mine2.click(); return true; }
        return false;
    });
    console.log('点击我的 tab:', clicked);
    await page.waitForTimeout(2500);

    // 检查自动播放卡片
    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        const info = document.getElementById('mineAutoPlayInfo');
        const toggle = document.getElementById('mineAutoPlayToggle');
        return {
            cardExists: !!card,
            cardVisible: card ? getComputedStyle(card).display !== 'none' && card.offsetParent !== null : false,
            cardTitle: card ? (card.querySelector('.mine-card-title') || {}).textContent : null,
            infoExists: !!info,
            infoHTML: info ? info.innerHTML.slice(0, 500) : null,
            toggleExists: !!toggle,
            toggleChecked: toggle ? toggle.checked : null,
            isAutoPlayEnabled: typeof window.isAutoPlayEnabled === 'function' ? window.isAutoPlayEnabled() : 'not-a-function',
        };
    });
    console.log('========== 我的页面自动播放卡片 ==========');
    console.log(JSON.stringify(result, null, 2));

    // 截图
    await page.screenshot({ path: 'tmp/mine_page.png', fullPage: false });
    console.log('screenshot saved: tmp/mine_page.png');

    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
