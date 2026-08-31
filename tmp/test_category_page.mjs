/* 分类页功能测试：用 Playwright 无头浏览器验证 */
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const www = path.resolve(__dirname, '..', 'www');

// 1. 静态服务器
const staticServer = http.createServer((req, res) => {
    let p = req.url.split('?')[0];
    if (p === '/') p = '/index.html';
    const file = path.join(www, p);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(file);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});
await new Promise(r => staticServer.listen(18923, r));
console.log('[OK] 静态服务器 18923 启动');

// 2. 浏览器
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', msg => {
    const t = msg.text();
    if (t.includes('cat') || t.includes('explore') || t.includes('API') || t.includes('fetch') || t.includes('error') || t.includes('Error')) {
        console.log('[PAGE]', t.slice(0, 300));
    }
});
page.on('request', req => {
    if (req.url().includes('explore') || req.url().includes('api/v1')) {
        console.log('[REQ]', req.url().slice(0, 150));
    }
});
page.on('response', res => {
    if (res.url().includes('explore')) {
        console.log('[RES]', res.status(), res.url().slice(0, 150));
    }
});

let failures = 0;
function check(name, cond) {
    console.log((cond ? '[PASS] ' : '[FAIL] ') + name);
    if (!cond) failures++;
}

// 拦截 API 调用，返回 mock 数据
const mockStations = [];
for (let i = 0; i < 12; i++) {
    mockStations.push({
        id: i + 1, station_uuid: 'uuid-' + i, name: '测试电台' + i,
        url: 'http://example.com/' + i, url_resolved: 'http://example.com/' + i,
        favicon: '', country: '中国', countrycode: 'CN', state: '', language: 'chinese',
        tags: 'news,test', codec: 'mp3', bitrate: 128, delay_ms: 200 + i * 50,
        clickcount: 1000 - i * 10, lastcheckok: true, lastchecktime: null
    });
}
// 先注册的匹配顺序靠后（Playwright 后注册先匹配）：
// 通用兜底先注册，explore 最后注册 → explore 最优先命中
await page.route('**/api/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
});
await page.route('**/api/v1/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [], count: 0 }) });
});
await page.route('**/api/v1/stats*', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { total: 37562, online: 30000 } }) });
});
await page.route('**/api/v1/stations*', route => {
    // 首页拉取也 mock 成数组格式（前端期望 data 是数组）
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: mockStations, count: 12 }) });
});
await page.route('**/api/v1/explore*', route => {
    const url = new URL(route.request().url());
    const q = url.searchParams;
    console.log('[MOCK] explore 请求参数:', q.get('language') || q.get('category') || q.get('continent'), '| sort=', q.get('sort'), '| limit=', q.get('limit'));
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ total: 100, count: 12, data: mockStations }) });
});

// 3. 打开页面
await page.goto('http://127.0.0.1:18923/index.html', { waitUntil: 'domcontentloaded', timeout: 15000 });
await page.waitForTimeout(800);

// 4. 点击「分类」tab
const catTab = await page.$('.category-tab[data-category="category"]');
check('分类 tab 存在', !!catTab);
if (catTab) {
    // 调试：检查 tab 可见性
    const vis = await page.evaluate(() => {
        const el = document.querySelector('.category-tab[data-category="category"]');
        if (!el) return 'not found';
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const parent = el.parentElement;
        const pr = parent ? parent.getBoundingClientRect() : null;
        return JSON.stringify({ rect: { x: r.x, y: r.y, w: r.width, h: r.height }, display: cs.display, visibility: cs.visibility, parent: pr ? { x: pr.x, y: pr.y, w: pr.width, h: pr.height } : null, bodyScrollW: document.body.scrollWidth, bodyClientW: document.body.clientWidth });
    });
    console.log('[DEBUG] tab 可见性:', vis);
    await page.screenshot({ path: path.join(__dirname, 'step0.png') });
    // 强制 JS 点击
    await page.evaluate(() => {
        document.querySelector('.category-tab[data-category="category"]').click();
    });
    await page.waitForTimeout(400);
}

// 5. 分类页渲染检查
const tiles = await page.$$('.cat-tile');
check('分类磁贴渲染数量 > 20', tiles.length > 20);

const groupTitles = await page.$$eval('.cat-tiles-group-title', els => els.map(e => e.textContent.trim()));
console.log('[INFO] 分组标题:', JSON.stringify(groupTitles));

// 6. 点击第一个语言磁贴（中文）
const tileCount = await page.$$eval('.cat-tile', els => els.length);
check('磁贴存在', tileCount > 0);
if (tileCount > 0) {
    await page.evaluate(() => {
        window.toggleCatTile(document.querySelector('.cat-tile'));
    });
    await page.waitForTimeout(600);
    const cards = await page.$$eval('.cat-tile-panel .category-card', els => els.length);
    check('展开 12 个电台卡片', cards === 12);
    const moreBtn = await page.$('.cat-view-more');
    check('查看更多按钮存在', !!moreBtn);
    const countText = await page.$eval('.cat-tile-count', el => el.textContent.trim()).catch(() => '');
    console.log('[INFO] 电台数文本:', countText);
}

// 7. 再点另一个（验证切换展开）
const tile2Count = await page.$$eval('.cat-tile', els => els.length);
if (tile2Count > 1) {
    await page.evaluate(() => {
        window.toggleCatTile(document.querySelectorAll('.cat-tile')[1]);
    });
    await page.waitForTimeout(600);
    const cards2 = await page.$$eval('.cat-tile-panel .category-card', els => els.length);
    check('切换磁贴后仍展开 12 个', cards2 === 12);
}

// 8. 测试「查看更多」跳转搜索页
const moreBtn2 = await page.$('.cat-view-more');
if (moreBtn2) {
    await page.evaluate(() => {
        window.catGoExplore('category', 'news');
    });
    await page.waitForTimeout(800);
    const exploreVisible = await page.$('.explore-container');
    check('查看更多跳转到搜索页', !!exploreVisible);
    // 检查搜索页语言按钮
    const catBtnText = await page.$eval('#exploreCatBtn', el => el.textContent.trim()).catch(() => '');
    console.log('[INFO] 搜索页分类按钮文本:', catBtnText);
}

await browser.close();
staticServer.close();
console.log(failures === 0 ? '\n[ALL PASS]' : '\n[FAILURES] ' + failures);
process.exit(failures === 0 ? 0 : 1);
