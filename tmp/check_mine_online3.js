// 真实点击 navMine（底部"设置"按钮），模拟用户操作，检查卡片可见性与开关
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

    // 真实点击底部"设置"导航按钮
    const navMine = await page.$('#navMine');
    if (navMine) {
        await navMine.click();
        console.log('已点击 #navMine');
    } else {
        console.log('[FAIL] 找不到 #navMine');
    }
    await page.waitForTimeout(2000);

    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        const pageMine = document.getElementById('pageMine');
        const toggle = document.getElementById('mineAutoPlayToggle');
        const info = document.getElementById('mineAutoPlayInfo');
        return {
            currentPage: window.getCurrentPage ? window.getCurrentPage() : 'n/a',
            pageMineClass: pageMine ? pageMine.className : 'missing',
            pageMineDisplay: pageMine ? getComputedStyle(pageMine).display : 'n/a',
            cardExists: !!card,
            cardDisplay: card ? getComputedStyle(card).display : 'n/a',
            cardVisible: card ? card.offsetParent !== null : false,
            cardTitle: card && card.querySelector('.mine-card-title') ? card.querySelector('.mine-card-title').textContent : null,
            infoHTML: info ? info.innerHTML.slice(0, 300) : null,
            toggleExists: !!toggle,
            toggleChecked: toggle ? toggle.checked : null,
        };
    });
    console.log('========== 真实点击后 ==========');
    console.log(JSON.stringify(result, null, 2));

    console.log('========== 页面错误 ==========');
    errors.slice(0, 10).forEach(e => console.log(e));
    if (errors.length === 0) console.log('(无)');

    await page.screenshot({ path: 'tmp/mine_page3.png' });
    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
