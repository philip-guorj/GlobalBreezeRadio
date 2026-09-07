// 本地 UI 自测：电台卡片不再渲染 tag 标签（.station-tags / .category-card-tag）
import http from 'http';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'www');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg',
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/' || p === '') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT)) { res.statusCode = 403; res.end(); return; }
  fs.readFile(fp, (e, buf) => {
    if (e) { res.statusCode = 404; res.end('not found'); return; }
    res.setHeader('Content-Type', MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(buf);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
console.log('local server:', base);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

let outFail = false;
try {
  await page.goto(base + '/index.html?v=uitest', { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 等列表渲染（内置或 API 任一）
  try {
    await page.waitForFunction(() => document.querySelectorAll('.station-item').length > 0, { timeout: 25000 });
  } catch (e) {
    console.log('WARN: 25s 内未出现 .station-item，打印 body 片段以诊断');
    const body = await page.evaluate(() => document.body ? document.body.innerText.slice(0, 300) : '(no body)');
    console.log('body 片段:', body);
  }
  await page.waitForTimeout(2500);

  const stationItems = await page.locator('.station-item').count();
  const stationTags = await page.locator('.station-item .station-tags').count();
  const cardTags = await page.locator('.category-card-tag').count();
  const allTags = await page.locator('.station-tags').count();

  console.log('===== 断言结果 =====');
  console.log('station-item 数量        :', stationItems);
  console.log('.station-item .station-tags 数量:', stationTags, stationTags === 0 ? 'PASS' : 'FAIL');
  console.log('.category-card-tag 数量       :', cardTags, cardTags === 0 ? 'PASS' : 'FAIL');
  console.log('.station-tags(全页)数量  :', allTags);
  const tileBtns = await page.locator('.category-tile, .tile, .cat-tile').count();
  console.log('分类磁贴元素数量:', tileBtns);

  // 采样第一张卡片的 html，确认无 tags 字样 span
  const firstHtml = await page.locator('.station-item').first().evaluate(el => el.outerHTML.slice(0, 400));
  console.log('首卡 html 片段:', firstHtml.replace(/\n/g, ' '));

  await page.screenshot({ path: path.join(__dirname, '_tmp_uitest_no_tags.png'), fullPage: false });
  outFail = stationTags > 0 || cardTags > 0 || stationItems === 0;
} finally {
  await browser.close();
  server.close();
}
console.log('console/page errors:', errs.length ? errs.slice(0, 5) : '无');
console.log(outFail ? 'RESULT: FAIL' : 'RESULT: PASS');
process.exit(outFail ? 1 : 0);
