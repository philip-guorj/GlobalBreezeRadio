// 临时测试脚本：验证分类页语言磁贴双文字显示 + 磁贴展开 12 卡片
// 用法: node tmp/test_cat_tiles.mjs
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = path.resolve(__dirname, '../www/index.html');

const mockStations = [];
for (let i = 0; i < 12; i++) {
    mockStations.push({
        id: i,
        station_uuid: 'mock-u-' + i,
        name: 'Mock Station ' + i,
        url: 'https://example.com/' + i + '.mp3',
        url_resolved: 'https://example.com/' + i + '.mp3',
        favicon: 'app-icon.png',
        countrycode: 'CN',
        country: 'China',
        state: '',
        language: 'Chinese',
        languagecodes: 'zh',
        tags: 'news,chinese',
        codec: 'MP3',
        bitrate: 128,
        delay_ms: (i % 3) * 200,      // 延迟 0/200/400 轮转
        clickcount: 1000 - i * 30,    // 点击量递减
        lastcheckok: true,
        lastchecktime: '2026-01-01'
    });
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS  ' + name); }
    else { fail++; console.log('FAIL  ' + name + '  ' + (detail || '')); }
}

(async () => {
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();

    // 协议层拦截 API，绕过 CORS
    await page.route('https://breezeradio.com.cn/**', (route) => {
        const url = route.request().url();
        const isExplore = url.indexOf('/explore') >= 0;
        route.fulfill({
            status: isExplore ? 200 : 404,
            contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ data: isExplore ? mockStations : [], total: 12 })
        });
    });

    const errors = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

    await page.goto('file:///' + indexHtml.replace(/\\/g, '/'), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);
    await page.evaluate(() => document.body.classList.add('br-authenticated'));
    await page.waitForTimeout(500);

    // ---- 切到分类页 ----
    await page.evaluate(() => window.switchCategory('category', document.querySelector('.category-tab[data-category="category"]')));
    await page.waitForTimeout(600);

    const r1 = await page.evaluate(() => {
        const out = { langTiles: [], hasFlag: false, totalTiles: document.querySelectorAll('.cat-tile').length };
        document.querySelectorAll('.cat-tile').forEach(t => {
            const g = t.getAttribute('data-group');
            if (g === '0') {
                out.langTiles.push({
                    label: (t.querySelector('.cat-tile-label') || {}).textContent,
                    sub: (t.querySelector('.cat-tile-sub') || {}).textContent || null
                });
            }
            if (/[\u{1F1E6}-\u{1F1FF}]/u.test(t.textContent)) out.hasFlag = true;
        });
        return out;
    });
    check('语言磁贴数量 = 11', r1.langTiles.length === 11, 'got ' + r1.langTiles.length);
    check('磁贴总数 = 27', r1.totalTiles === 27, 'got ' + r1.totalTiles);
    check('无国旗 emoji', !r1.hasFlag);

    // 中文界面：中文磁贴 native=中文 无 sub（相同不重复）；English 磁贴有 sub=英文
    const zhTile = r1.langTiles[0];
    const enTile = r1.langTiles[1];
    check('中文磁贴: 中文 (无重复 sub)', zhTile.label === '中文' && zhTile.sub === null, JSON.stringify(zhTile));
    check('English 磁贴: English + 英文', enTile.label === 'English' && enTile.sub === '英文', JSON.stringify(enTile));

    // ---- 点击 English 磁贴展开 ----
    await page.evaluate(() => {
        const tile = document.querySelector('.cat-tile[data-group="0"][data-index="1"]');
        window.toggleCatTile(tile);
    });
    await page.waitForTimeout(1200);

    const r2 = await page.evaluate(() => {
        const panel = document.querySelector('.cat-tile-panel');
        if (!panel) return null;
        return {
            title: (panel.querySelector('.cat-tile-panel-title') || {}).textContent,
            count: (panel.querySelector('.cat-tile-count') || {}).textContent || '',
            cards: panel.querySelectorAll('.category-card').length,
            moreBtn: !!panel.querySelector('.cat-view-more')
        };
    });
    check('面板标题含 English + 英文', !!r2 && r2.title && r2.title.indexOf('English') >= 0 && r2.title.indexOf('英文') >= 0, JSON.stringify(r2 && r2.title));
    check('计数显示 12', !!r2 && /^12/.test(r2.count), JSON.stringify(r2 && r2.count));
    check('展开 12 张卡片', !!r2 && r2.cards === 12, JSON.stringify(r2 && r2.cards));
    check('查看更多按钮存在', !!r2 && r2.moreBtn);

    // ---- 切英文界面，验证中文磁贴 sub=Chinese ----
    await page.evaluate(() => { window.setLanguage('en'); window.switchCategory('category', document.querySelector('.category-tab[data-category="category"]')); });
    await page.waitForTimeout(800);
    const r3 = await page.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll('.cat-tile[data-group="0"]')).map(t => ({
            label: (t.querySelector('.cat-tile-label') || {}).textContent,
            sub: (t.querySelector('.cat-tile-sub') || {}).textContent || null
        }));
        return { zh: tiles[0], en: tiles[1], ja: tiles[2] };
    });
    check('EN界面 中文磁贴: 中文 + Chinese', r3.zh.label === '中文' && r3.zh.sub === 'Chinese', JSON.stringify(r3.zh));
    check('EN界面 English 磁贴: English 无重复 sub', r3.en.label === 'English' && r3.en.sub === null, JSON.stringify(r3.en));
    check('EN界面 日本語 磁贴: 日本語 + Japanese', r3.ja.label === '日本語' && r3.ja.sub === 'Japanese', JSON.stringify(r3.ja));

    // ---- 视觉尺寸检查：磁贴无垂直溢出（双行文字完整显示）----
    const r4 = await page.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll('.cat-tile'));
        let overflowCount = 0;
        const heights = [];
        tiles.forEach(t => {
            heights.push(t.offsetHeight);
            if (t.scrollHeight > t.clientHeight + 1) overflowCount++;
        });
        const langTile = document.querySelector('.cat-tile[data-group="0"][data-index="0"]');
        const sub = langTile.querySelector('.cat-tile-sub');
        const subVisible = sub ? sub.offsetHeight > 0 && sub.offsetParent !== null : false;
        return { overflowCount, minH: Math.min.apply(null, heights), maxH: Math.max.apply(null, heights), subVisible };
    });
    check('无磁贴文字溢出', r4.overflowCount === 0, 'overflow=' + r4.overflowCount);
    check('副标签可见', r4.subVisible);
    check('磁贴高度正常 (100-160px)', r4.minH >= 100 && r4.maxH <= 160, JSON.stringify({ minH: r4.minH, maxH: r4.maxH }));

    await page.screenshot({ path: path.resolve(__dirname, '../tmp/cat_tiles_shot.png') });
    console.log('screenshot saved: tmp/cat_tiles_shot.png');
    if (errors.length) console.log('console errors:', JSON.stringify(errors));

    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    await browser.close();
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
