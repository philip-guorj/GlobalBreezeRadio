// 直接调用 switchPage('mine')，捕获 refreshMinePage 内部异常
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 400, height: 800 } });

    const errors = [];
    page.on('pageerror', e => errors.push('[pageerror] ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 3).join('\n')));
    page.on('console', m => {
        if (m.type() === 'error' && !m.text().includes('ERR_CONNECTION') && !m.text().includes('404') && !m.text().includes('400'))
            errors.push('[console.error] ' + m.text().slice(0, 300));
    });

    await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => console.log('goto err', e.message));
    await page.waitForTimeout(4000);

    // 捕获 window.switchPage 前记录 refreshMinePage 是否存在
    const preCheck = await page.evaluate(() => ({
        refreshMinePageType: typeof window.refreshMinePage,
        switchPageType: typeof window.switchPage,
        minePageExists: !!document.getElementById('pageMine'),
        minePageClass: (document.getElementById('pageMine') || {}).className,
        currentVer: (document.querySelector('meta[name="version"]') || {}).content,
    }));
    console.log('预检查:', JSON.stringify(preCheck, null, 2));

    // 直接调用 switchPage('mine')
    const swResult = await page.evaluate(() => {
        try {
            window.switchPage('mine');
            return 'ok';
        } catch (e) {
            return 'ERROR: ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 4).join('\n');
        }
    });
    console.log('switchPage 结果:', swResult);
    await page.waitForTimeout(1500);

    // 再次手动调用 refreshMinePage 捕获异常
    const rmResult = await page.evaluate(() => {
        try {
            window.refreshMinePage();
            return 'ok';
        } catch (e) {
            return 'ERROR: ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 6).join('\n');
        }
    });
    console.log('refreshMinePage 结果:', rmResult);
    await page.waitForTimeout(500);

    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        const info = document.getElementById('mineAutoPlayInfo');
        const toggle = document.getElementById('mineAutoPlayToggle');
        return {
            cardExists: !!card,
            cardVisible: card ? getComputedStyle(card).display !== 'none' && card.offsetParent !== null : false,
            infoHTML: info ? info.innerHTML.slice(0, 400) : null,
            toggleExists: !!toggle,
            toggleChecked: toggle ? toggle.checked : null,
        };
    });
    console.log('========== 我的页面自动播放卡片 ==========');
    console.log(JSON.stringify(result, null, 2));

    // 检查所有 console 错误
    console.log('========== 页面错误 ==========');
    errors.slice(0, 15).forEach(e => console.log(e));
    if (errors.length === 0) console.log('(无页面错误)');

    await page.screenshot({ path: 'tmp/mine_page2.png' });
    console.log('screenshot: tmp/mine_page2.png');

    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
