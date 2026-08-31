// 验证分类页底部状态区渲染
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    await page.goto('http://localhost:8118/', { waitUntil: 'load' });

    // 模拟已登录（解除 .app-container 隐藏）
    await page.evaluate(() => {
        document.body.classList.add('br-authenticated');
    });

    // 打开分类页
    await page.evaluate(() => {
        if (window.switchCategory) window.switchCategory('category');
    });
    await page.waitForTimeout(800);

    // 检查渲染结果
    const result = await page.evaluate(() => {
        const container = document.querySelector('#category-page') || document.querySelector('.category-page');
        const status = document.querySelector('.page-footer-status');
        const stats = document.querySelector('.page-footer-stats');
        const tiles = document.querySelectorAll('.cat-tile').length;
        return {
            containerFound: !!container,
            statusFound: !!status,
            statusText: status ? status.textContent : '',
            statsFound: !!stats,
            statsText: stats ? stats.textContent : '',
            tileCount: tiles
        };
    });

    console.log(JSON.stringify(result, null, 2));
    if (errors.length) console.log('ERRORS:', JSON.stringify(errors, null, 2));
    await browser.close();
})();
