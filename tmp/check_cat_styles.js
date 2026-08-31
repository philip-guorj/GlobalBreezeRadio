// 验证分类页磁贴关键计算样式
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
        document.body.classList.add('br-authenticated');
        window.switchCategory('category');
    });
    await page.waitForTimeout(1200);

    const info = await page.evaluate(() => {
        const app = document.querySelector('.app-container');
        const tile0 = document.querySelector('.cat-tile');
        const layout = {
            appRect: app ? JSON.stringify(app.getBoundingClientRect()) : 'N/A',
            tileRect: tile0 ? JSON.stringify(tile0.getBoundingClientRect()) : 'N/A',
            gridRect: document.querySelector('.cat-tiles-grid') ? JSON.stringify(document.querySelector('.cat-tiles-grid').getBoundingClientRect()) : 'N/A'
        };
        const grid = document.querySelector('.cat-tiles-grid');
        const tile = document.querySelector('.cat-tile');
        const emoji = tile ? tile.querySelector('.cat-tile-emoji') : null;
        const label = tile ? tile.querySelector('.cat-tile-label') : null;
        const arrow = tile ? tile.querySelector('.cat-tile-arrow') : null;
        const g = (el, p) => el ? getComputedStyle(el)[p] : 'N/A';
        return {
            layout,
            gridTemplateColumns: g(grid, 'gridTemplateColumns'),
            gridGap: g(grid, 'gap'),
            tileMinHeight: g(tile, 'minHeight'),
            tileBg: g(tile, 'backgroundColor'),
            tileColor: g(tile, 'color'),
            tilePadding: g(tile, 'padding'),
            tileRadius: g(tile, 'borderRadius'),
            tileShadow: g(tile, 'boxShadow'),
            emojiBgImage: g(emoji, 'backgroundImage'),
            emojiSize: emoji ? emoji.getBoundingClientRect().width + 'x' + emoji.getBoundingClientRect().height : 'N/A',
            emojiRadius: g(emoji, 'borderRadius'),
            labelSize: g(label, 'fontSize'),
            labelWeight: g(label, 'fontWeight'),
            labelTextShadow: g(label, 'textShadow'),
            subOpacity: tile && tile.querySelector('.cat-tile-sub') ? g(tile.querySelector('.cat-tile-sub'), 'opacity') : 'none',
            arrowColor: g(arrow, 'color'),
            arrowOpacity: g(arrow, 'opacity'),
            groupCount: document.querySelectorAll('.cat-tiles-group-title').length,
            tileCount: document.querySelectorAll('.cat-tile').length
        };
    });
    console.log('=== 浅色模式 (390x844) ===');
    console.log(JSON.stringify(info, null, 2));

    // 深色模式（正确切换：先移除 br-light-mode）
    await page.evaluate(() => {
        document.documentElement.classList.remove('br-light-mode');
        document.documentElement.classList.add('br-dark-mode');
    });
    await page.waitForTimeout(400);
    const dark = await page.evaluate(() => {
        const tile = document.querySelector('.cat-tile');
        return {
            tileBg: tile ? getComputedStyle(tile).backgroundColor : 'N/A',
            tileColor: tile ? getComputedStyle(tile).color : 'N/A',
            labelColor: tile && tile.querySelector('.cat-tile-label') ? getComputedStyle(tile.querySelector('.cat-tile-label')).color : 'N/A',
            arrowColor: tile && tile.querySelector('.cat-tile-arrow') ? getComputedStyle(tile.querySelector('.cat-tile-arrow')).color : 'N/A',
            tileRect: tile ? JSON.stringify(tile.getBoundingClientRect()) : 'N/A',
            appRect: document.querySelector('.app-container') ? JSON.stringify(document.querySelector('.app-container').getBoundingClientRect()) : 'N/A'
        };
    });
    console.log('=== 深色模式 ===');
    console.log(JSON.stringify(dark, null, 2));

    // 桌面端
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
    const d = await pageD.evaluate(() => {
        const tile = document.querySelector('.cat-tile');
        const label = tile ? tile.querySelector('.cat-tile-label') : null;
        return {
            gridTemplateColumns: document.querySelector('.cat-tiles-grid') ? getComputedStyle(document.querySelector('.cat-tiles-grid')).gridTemplateColumns : 'N/A',
            tileMinHeight: tile ? getComputedStyle(tile).minHeight : 'N/A',
            labelSize: label ? getComputedStyle(label).fontSize : 'N/A'
        };
    });
    console.log('=== 桌面端 (1280x800) ===');
    console.log(JSON.stringify(d, null, 2));

    await browser.close();
    console.log('DONE');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
