/* 分类页视觉截图验证 */
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const www = path.resolve(__dirname, '..', 'www');
const outDir = path.resolve(__dirname, '..', '_test_screenshots');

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
await new Promise(r => staticServer.listen(18924, r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // 手机尺寸

// mock explore 请求
const mockStations = [];
for (let i = 0; i < 12; i++) {
    mockStations.push({
        id: i + 1, station_uuid: 'uuid-' + i, name: '测试电台 Station ' + i,
        url: 'http://example.com/' + i, url_resolved: 'http://example.com/' + i,
        favicon: '', country: 'China', countrycode: 'CN', state: '', language: 'chinese',
        tags: 'news,test', codec: 'mp3', bitrate: 128, delay_ms: 200 + i * 50,
        clickcount: 1000 - i * 10, lastcheckok: true, lastchecktime: null
    });
}
await page.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
await page.route('**/api/v1/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [], count: 0 }) }));
await page.route('**/api/v1/stats*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { total: 37562, online: 30000 } }) }));
await page.route('**/api/v1/stations*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: mockStations, count: 12 }) }));
await page.route('**/api/v1/explore*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ total: 100, count: 12, data: mockStations }) }));

await page.goto('http://127.0.0.1:18924/index.html', { waitUntil: 'domcontentloaded', timeout: 15000 });
await page.waitForTimeout(800);

// 模拟已登录：body 加 br-authenticated 类，否则 .app-container 被 CSS 隐藏
await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
});
await page.waitForTimeout(200);

// 切到分类 tab
await page.evaluate(() => {
    document.querySelector('.category-tab[data-category="category"]').click();
});
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, 'cat-page-tiles.png'), fullPage: false });

// 点第一个磁贴展开
await page.evaluate(() => {
    window.toggleCatTile(document.querySelector('.cat-tile'));
});
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(outDir, 'cat-page-expanded.png'), fullPage: false });

// 滚动到底部查看查看更多按钮
await page.evaluate(() => {
    const panel = document.getElementById('catTilePanel');
    if (panel) panel.scrollIntoView({ block: 'end' });
});
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, 'cat-page-more.png'), fullPage: false });

console.log('[OK] 截图已保存到 _test_screenshots/');
await browser.close();
staticServer.close();
