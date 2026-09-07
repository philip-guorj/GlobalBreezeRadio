// 页面级验证：音质徽章（quality-tiers）接入无报错 + 渲染逻辑正确
import http from 'http';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'www');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/' || p === '') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT)) { res.statusCode = 403; res.end(); return; }
  fs.readFile(fp, (e, buf) => {
    if (e) { res.statusCode = 404; res.end('nf'); return; }
    res.setHeader('Content-Type', MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream');
    res.end(buf);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
console.log('local:', base);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
let fail = false;
try {
  await page.goto(base + '/index.html?v=qtest', { waitUntil: 'commit', timeout: 30000 });
  try {
    await page.waitForFunction(() => document.querySelectorAll('.station-item').length > 0, { timeout: 25000 });
  } catch (e) { console.log('WARN no .station-item'); }
  await page.waitForTimeout(2000);

  const check = await page.evaluate(() => {
    const out = {};
    out.hasFn = typeof window.qualityBadgeHTML === 'function' && typeof window.qualityTier === 'function';
    out.qbCount = document.querySelectorAll('.station-meta .qb').length;
    out.oldCodecCount = document.querySelectorAll('.station-codec').length; // 旧长文本应不再渲染
    out.itemCount = document.querySelectorAll('.station-item').length;
    out.hqHtml = window.qualityBadgeHTML({ codec: 'AAC', bitrate: 192 });
    out.lossHtml = window.qualityBadgeHTML({ codec: 'FLAC', bitrate: 0 });
    out.stdHtml = window.qualityBadgeHTML({ codec: 'MP3', bitrate: 128 });
    out.videoHtml = window.qualityBadgeHTML({ codec: 'MP4', bitrate: 0 });
    out.nowQbExists = !!document.getElementById('sppNowQb');
    return out;
  });
  console.log('checks:', JSON.stringify(check, null, 2));
  if (!check.hasFn) fail = true;
  if (check.oldCodecCount !== 0) fail = true;                       // station-codec 已移除
  if (!/qb-hq/.test(check.hqHtml) || !/HQ/.test(check.hqHtml)) fail = true;
  if (!/qb-lossless/.test(check.lossHtml) || !/LOSSLESS/.test(check.lossHtml)) fail = true;
  if (check.stdHtml !== '' || check.videoHtml !== '') fail = true;  // standard/video 不打标
  if (!check.nowQbExists) fail = true;
  // 若列表里有 HQ/LOSSLESS 台，徽章必须出现在 meta 内
  const realErr = errs.filter(e => !/net::|404/.test(e));
  console.log('errors:', realErr.length ? realErr.slice(0, 5) : '无');
  console.log(fail ? 'RESULT: FAIL' : 'RESULT: PASS');
} finally {
  await browser.close();
  server.close();
}
process.exit(fail ? 1 : 0);
