// 诊断分类视图容器可见性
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
    await page.waitForTimeout(4000);
    await page.evaluate(() => {
        document.querySelectorAll('.br-auth-overlay, #splash, .loading-screen').forEach(el => el.remove());
        const app = document.querySelector('.app-container');
        if (app) app.style.display = 'block';
        window.switchCategory('category');
    });
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => {
        const out = {};
        out.switchCategoryType = typeof window.switchCategory;
        // 找所有包含 cat-tiles-grid 的祖先容器链
        const grid = document.querySelector('.cat-tiles-grid');
        if (grid) {
            out.gridDisplay = getComputedStyle(grid).display;
            const chain = [];
            let el = grid;
            while (el) {
                const cs = getComputedStyle(el);
                chain.push({ tag: el.tagName, cls: String(el.className).slice(0, 50), display: cs.display, visibility: cs.visibility, opacity: cs.opacity, rect: JSON.stringify(el.getBoundingClientRect()) });
                el = el.parentElement;
            }
            out.ancestorChain = chain;
        }
        // 所有可能的 view 容器
        out.views = Array.from(document.querySelectorAll('[id*="view" i], [class*="view" i]')).slice(0, 15).map(v => ({
            id: v.id, cls: String(v.className).slice(0, 40), display: getComputedStyle(v).display,
            opacity: getComputedStyle(v).opacity
        }));
        // 第一个 tile 的几何信息
        const tile0 = document.querySelector('.cat-tile');
        if (tile0) {
            const r = tile0.getBoundingClientRect();
            out.firstTileRect = JSON.stringify(r);
            out.firstTileVisible = !!(r.width && r.height && getComputedStyle(tile0).visibility !== 'hidden' && getComputedStyle(tile0).opacity !== '0');
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            out.elementAtTileCenter = at ? at.tagName + '.' + String(at.className).slice(0, 60) : 'null';
            // 找是否有遮挡 tile 的兄弟元素
            const page = tile0.closest('.page-container');
            out.pageContainerCls = page ? String(page.className) : 'none';
        }
        // 顶层遮挡元素检查：点击点（grid 中心）
        if (grid) {
            const r = grid.getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const top = document.elementFromPoint(cx, cy);
            out.elementAtGridCenter = top ? top.tagName + '.' + String(top.className).slice(0, 60) : 'null';
            out.gridRect = JSON.stringify(r);
        }
        return out;
    });
    console.log(JSON.stringify(r, null, 2));
    await browser.close();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
