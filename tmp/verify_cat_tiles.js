// 本地验证分类页磁贴列表样式（轻量列表风格）
// 打开 localhost:8118，点击「分类」tab，截图并输出 DOM 信息
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    // 预置登录态，绕过本地无 API 时的登录遮罩
    const fakeAuth = async (page) => {
        await page.addInitScript(() => {
            localStorage.setItem('brUserToken', 'local-verify-token');
            localStorage.setItem('brUserInfo', JSON.stringify({ id: 'verify', name: '本地验证' }));
            localStorage.setItem('brLoginSkipped', '1');
            localStorage.setItem('brFirstVisit', '1');
        });
    };
    // 手机视口（主要使用场景）
    const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const pageM = await ctxM.newPage();
    await fakeAuth(pageM);
    await pageM.goto('http://localhost:8118/', { waitUntil: 'load', timeout: 30000 });
    // 等待应用初始化完成（去掉启动遮罩），最多等 15s
    await pageM.waitForSelector('.category-tab[data-category="category"]:visible', { timeout: 15000 }).catch(() => {});
    await pageM.waitForTimeout(3000);
    // 本地无后端 API，强制显示应用容器并切换到分类页（仅本地验证用）
    await pageM.evaluate(() => {
        document.querySelectorAll('.br-auth-overlay, #splash, .loading-screen').forEach(el => el.remove());
        const st = document.createElement('style');
        st.textContent = '.app-container { display: block !important; }';
        document.head.appendChild(st);
        window.switchCategory('category');
    });
    await pageM.waitForSelector('.cat-tile', { timeout: 10000 });
    await pageM.waitForTimeout(800);
    await pageM.screenshot({ path: 'tmp/verify_cat_mobile.png', fullPage: false });

    // 输出磁贴信息
    const infoM = await pageM.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll('.cat-tile'));
        const grid = document.querySelector('.cat-tiles-grid');
        return {
            tileCount: tiles.length,
            gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns : 'N/A',
            firstTile: tiles[0] ? {
                height: tiles[0].getBoundingClientRect().height,
                bg: getComputedStyle(tiles[0]).backgroundColor,
                color: getComputedStyle(tiles[0]).color,
                emojiBg: tiles[0].querySelector('.cat-tile-emoji') ? getComputedStyle(tiles[0].querySelector('.cat-tile-emoji')).backgroundImage : 'N/A',
                emojiSize: tiles[0].querySelector('.cat-tile-emoji') ? tiles[0].querySelector('.cat-tile-emoji').getBoundingClientRect().width + 'x' + tiles[0].querySelector('.cat-tile-emoji').getBoundingClientRect().height : 'N/A'
            } : null,
            groupTitles: Array.from(document.querySelectorAll('.cat-tiles-group-title')).map(g => g.textContent)
        };
    });
    console.log('=== 手机视口 (390x844) ===');
    console.log(JSON.stringify(infoM, null, 2));

    // 桌面视口
    const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageD = await ctxD.newPage();
    await fakeAuth(pageD);
    await pageD.goto('http://localhost:8118/', { waitUntil: 'load', timeout: 30000 });
    await pageD.waitForSelector('.category-tab[data-category="category"]:visible', { timeout: 15000 }).catch(() => {});
    await pageD.waitForTimeout(3000);
    await pageD.evaluate(() => {
        document.querySelectorAll('.br-auth-overlay, #splash, .loading-screen').forEach(el => el.remove());
        const st = document.createElement('style');
        st.textContent = '.app-container { display: block !important; }';
        document.head.appendChild(st);
        window.switchCategory('category');
    });
    await pageD.waitForSelector('.cat-tile', { timeout: 10000 });
    await pageD.waitForTimeout(800);
    await pageD.screenshot({ path: 'tmp/verify_cat_desktop.png' });

    const infoD = await pageD.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll('.cat-tile'));
        const grid = document.querySelector('.cat-tiles-grid');
        return {
            tileCount: tiles.length,
            gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns : 'N/A',
            firstTile: tiles[0] ? {
                height: tiles[0].getBoundingClientRect().height,
                bg: getComputedStyle(tiles[0]).backgroundColor
            } : null
        };
    });
    console.log('=== 桌面视口 (1280x800) ===');
    console.log(JSON.stringify(infoD, null, 2));

    // 测试深色模式
    await pageM.evaluate(() => { document.documentElement.classList.add('br-dark-mode'); });
    await pageM.waitForTimeout(500);
    const darkBg = await pageM.evaluate(() => {
        const t = document.querySelector('.cat-tile');
        return t ? getComputedStyle(t).backgroundColor : 'N/A';
    });
    console.log('=== 深色模式 tile 背景 ===');
    console.log(darkBg);
    await pageM.screenshot({ path: 'tmp/verify_cat_dark.png' });

    await browser.close();
    console.log('DONE');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
