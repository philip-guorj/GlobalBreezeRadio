import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pageUrl = 'file:///' + path.join(ROOT, 'www', 'index.html').replace(/\\/g, '/');

let passed = 0, failed = 0;
function check(name, ok, detail) {
    if (ok) { passed++; console.log('  ✅ ' + name); }
    else { failed++; console.log('  ❌ ' + name + (detail !== undefined ? '  → ' + detail : '')); }
}

const mockStations = Array.from({ length: 12 }, (_, i) => ({
    id: 9000 + i,
    name: '测试电台 ' + (i + 1),
    url: 'https://example.com/stream' + i + '.mp3',
    url_resolved: 'https://example.com/stream' + i + '.mp3',
    favicon: '',
    countrycode: 'CN',
    country: 'China',
    tags: 'rock,music',
    tags_enriched: '',
    delay_ms: 100 + i * 50,
    clickcount: 100 - i,
    languagecodes: 'zho',
    language: 'Chinese',
    is_active: true
}));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const infiniteLogs = [];
const errors = [];

page.on('console', msg => {
    const t = msg.text();
    if (t.indexOf('[infinite-scroll]') >= 0) infiniteLogs.push(t);
});
page.on('pageerror', e => errors.push(e.message));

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

await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);

// 切到分类页
await page.evaluate(() => {
    const tab = document.querySelector('.category-tab[data-category="category"]');
    if (tab && window.switchCategory) window.switchCategory('category', tab);
});
await page.waitForTimeout(800);

// ---- 断言 1：四组结构 ----
const r1 = await page.evaluate(() => {
    const titles = Array.from(document.querySelectorAll('.cat-tiles-group-title')).map(e => e.textContent.trim());
    const grids = Array.from(document.querySelectorAll('.cat-tiles-grid'));
    return {
        titles,
        counts: grids.map(g => g.querySelectorAll('.cat-tile').length),
        contentTiles: Array.from(document.querySelectorAll('.cat-tiles-grid'))[2]
            ? Array.from(document.querySelectorAll('.cat-tiles-grid')[2].querySelectorAll('.cat-tile-label')).map(e => e.textContent.trim())
            : []
    };
});
check('四组标题: 语言/音乐/内容/区域', r1.titles.length === 4, JSON.stringify(r1.titles));
check('音乐组为第 2 组', r1.titles[1] === '音乐', JSON.stringify(r1.titles[1]));
check('音乐组 10 个磁贴', r1.counts[1] === 10, 'count=' + r1.counts[1]);

// ---- 断言 2：音乐组磁贴标签 ----
const r2 = await page.evaluate(() => {
    const musicGrid = document.querySelectorAll('.cat-tiles-grid')[1];
    return Array.from(musicGrid.querySelectorAll('.cat-tile-label')).map(e => e.textContent.trim());
});
const expectMusic = ['摇滚', '古典', '流行', '蓝调', '怀旧', '器乐', '爵士', '放松', '催眠', '音乐'];
const okMusic = expectMusic.every((v, i) => r2[i] === v);
check('音乐磁贴顺序: ' + expectMusic.join('/'), okMusic, JSON.stringify(r2));
check('内容组不含「音乐」磁贴', !r1.contentTiles.includes('音乐'), JSON.stringify(r1.contentTiles));

// ---- 断言 3：展开摇滚磁贴 → 12 卡片 ----
const r3 = await page.evaluate(() => {
    const musicGrid = document.querySelectorAll('.cat-tiles-grid')[1];
    const btn = musicGrid.querySelector('.cat-tile');
    if (btn && window.toggleCatTile) window.toggleCatTile(btn);
    return true;
});
await page.waitForTimeout(1200);
const r3b = await page.evaluate(() => {
    const panel = document.getElementById('catTilePanel');
    if (!panel) return { title: '', cards: 0 };
    return {
        title: (panel.querySelector('.cat-tile-panel-title') || {}).textContent || '',
        cards: panel.querySelectorAll('.category-card').length
    };
});
check('展开摇滚磁贴显示 12 卡片', r3b.cards === 12, JSON.stringify(r3b));
check('面板标题含「摇滚」', r3b.title.indexOf('摇滚') >= 0, r3b.title);

// ---- 断言 4：滚动到底部面板不收起（本次修复核心）----
infiniteLogs.length = 0;
await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
});
await page.waitForTimeout(1500);
const r4 = await page.evaluate(() => {
    const panel = document.getElementById('catTilePanel');
    const body = document.body.scrollHeight;
    const atBottom = window.innerHeight + window.scrollY >= body - 20;
    return { panelStill: !!panel, cards: panel ? panel.querySelectorAll('.category-card').length : 0, atBottom };
});
check('滚动到底部后面板仍在', r4.panelStill, JSON.stringify({ bottom: r4.atBottom }));
check('面板卡片仍为 12', r4.cards === 12, 'cards=' + r4.cards);
check('未触发无限滚动加载', infiniteLogs.length === 0, JSON.stringify(infiniteLogs));
const realErrors = errors.filter(e => e.indexOf('ServiceWorkerRegistration') < 0);
check('无页面 JS 错误', realErrors.length === 0, JSON.stringify(realErrors));

await browser.close();
console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
