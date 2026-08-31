// 强制点击 + 检查真实可见性（含 rect），并截图看页面
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 400, height: 800 } });

    const errors = [];
    page.on('pageerror', e => errors.push('[pageerror] ' + e.message));
    page.on('console', m => {
        if (m.type() === 'error') errors.push('[console.error] ' + m.text().slice(0, 200));
    });

    await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => console.log('goto err', e.message));
    await page.waitForTimeout(4000);

    // 检查页面初始状态：pageMine、navMine 的可见性
    const init = await page.evaluate(() => {
        const nav = document.getElementById('navMine');
        const navRect = nav ? nav.getBoundingClientRect() : null;
        const pageMine = document.getElementById('pageMine');
        return {
            navDisplay: nav ? getComputedStyle(nav).display : 'missing',
            navRect: navRect ? { x: navRect.x, y: navRect.y, w: navRect.width, h: navRect.height } : null,
            navText: nav ? nav.textContent.trim() : null,
            pageMineDisplay: pageMine ? getComputedStyle(pageMine).display : 'missing',
            pageMineClass: pageMine ? pageMine.className : 'missing',
        };
    });
    console.log('初始状态:', JSON.stringify(init, null, 2));

    // 强制点击 navMine（dispatch click 事件直接触发 onclick）
    const clicked = await page.evaluate(() => {
        const nav = document.getElementById('navMine');
        if (!nav) return 'no navMine';
        nav.click();
        return 'clicked';
    });
    console.log('dispatch click navMine:', clicked);
    await page.waitForTimeout(2000);

    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        const info = document.getElementById('mineAutoPlayInfo');
        const toggle = document.getElementById('mineAutoPlayToggle');
        const pageMine = document.getElementById('pageMine');
        const cardRect = card ? card.getBoundingClientRect() : null;
        return {
            currentPage: window.getCurrentPage ? window.getCurrentPage() : 'n/a',
            pageMineClass: pageMine ? pageMine.className : 'missing',
            cardExists: !!card,
            cardRect: cardRect ? { x: Math.round(cardRect.x), y: Math.round(cardRect.y), w: Math.round(cardRect.width), h: Math.round(cardRect.height) } : null,
            infoHTML: info ? info.innerHTML.slice(0, 200) : null,
            toggleExists: !!toggle,
            toggleChecked: toggle ? toggle.checked : null,
            toggleLabelClass: toggle && toggle.parentElement ? toggle.parentElement.className : null,
        };
    });
    console.log('========== 点击 navMine 后 ==========');
    console.log(JSON.stringify(result, null, 2));

    console.log('========== 页面错误 ==========');
    errors.slice(0, 10).forEach(e => console.log(e));
    if (errors.length === 0) console.log('(无)');

    await page.screenshot({ path: 'tmp/mine_page4.png' });
    console.log('screenshot: tmp/mine_page4.png');

    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
