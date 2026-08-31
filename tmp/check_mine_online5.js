// 真实点击 navMine，滚动到自动播放卡片，确认可见可交互
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 420, height: 900 } });

    await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => console.log('goto err', e.message));
    await page.waitForTimeout(5000);

    // 点击 navMine
    await page.evaluate(() => document.getElementById('navMine').click());
    await page.waitForTimeout(2000);

    // 滚动到自动播放卡片
    await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        if (card) card.scrollIntoView({ behavior: 'instant', block: 'center' });
    });
    await page.waitForTimeout(1000);

    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        const toggle = document.getElementById('mineAutoPlayToggle');
        const label = toggle ? toggle.closest('label') : null;
        const r = card ? card.getBoundingClientRect() : null;
        const labelRect = label ? label.getBoundingClientRect() : null;
        return {
            currentPage: window.getCurrentPage ? window.getCurrentPage() : 'n/a',
            card: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) } : null,
            cardVisible: card ? card.offsetParent !== null : false,
            toggleExists: !!toggle,
            toggleChecked: toggle ? toggle.checked : null,
            labelClass: label ? label.className : null,
            labelRect: labelRect ? { x: Math.round(labelRect.x), y: Math.round(labelRect.y), w: Math.round(labelRect.width), h: Math.round(labelRect.height) } : null,
            labelVisible: label ? label.offsetParent !== null : false,
            viewportH: window.innerHeight,
            titleText: card && card.querySelector('.mine-card-title') ? card.querySelector('.mine-card-title').textContent : null,
        };
    });
    console.log('========== 滚动后 ==========');
    console.log(JSON.stringify(result, null, 2));

    await page.screenshot({ path: 'tmp/mine_page5.png' });
    console.log('screenshot: tmp/mine_page5.png');
    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
