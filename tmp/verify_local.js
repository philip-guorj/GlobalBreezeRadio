// 综合验证：本地起静态服务，验证 4 项修复
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'www');
const PORT = 8181;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let filePath = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('[PASS] ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; console.log('[FAIL] ' + name + (extra ? '  (' + extra + ')' : '')); }
}

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  console.log('静态服务: http://127.0.0.1:' + PORT + '\n');

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();

  const errors = [];
  page.on('pageerror', (e) => errors.push('[PAGEERROR] ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[CONSOLE] ' + m.text().slice(0, 150)); });

  await page.goto('http://127.0.0.1:' + PORT, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForTimeout(4000);

  // 验证 3：recording-manager 修复
  ok('recording-manager 无 _selectByDate ReferenceError', !errors.some((e) => e.includes('_selectByDate')));
  const exports = await page.evaluate(() => ({
    hasBatchDelete: typeof window._confirmBatchDelete === 'function',
    hasBatchExport: typeof window._batchExportSelected === 'function',
    hasClearSel: typeof window._clearBatchSelection === 'function'
  }));
  ok('后续导出恢复 (_confirmBatchDelete/_batchExportSelected/_clearBatchSelection)', exports.hasBatchDelete && exports.hasBatchExport && exports.hasClearSel);

  // 模拟登录 + 进 explore
  await page.evaluate(() => document.body.classList.add('br-authenticated'));
  await page.evaluate(() => window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]')));
  await page.waitForTimeout(800);

  // 验证 1：国家 overlay 位置
  await page.evaluate(() => window._openCountryPicker());
  await page.waitForTimeout(1500);
  const pos = await page.evaluate(() => {
    const btn = document.getElementById('exploreCountryBtn');
    const ov = document.querySelector('.explore-overlay');
    const list = document.getElementById('exploreCountryList');
    const br = btn ? btn.getBoundingClientRect() : null;
    const or = ov ? ov.getBoundingClientRect() : null;
    return {
      gap: (br && or) ? Math.round(or.top - br.bottom) : null,
      itemCount: list ? list.querySelectorAll('.explore-picker-item').length : 0,
      inViewport: or ? (or.top < window.innerHeight && or.bottom > 0) : false
    };
  });
  ok('国家下拉紧贴按钮下方 (gap<=8)', pos.gap !== null && pos.gap <= 8, 'gap=' + pos.gap + 'px');
  ok('国家列表渲染', pos.itemCount > 200, pos.itemCount + ' 项');
  ok('国家下拉在视口内', pos.inViewport === true);

  // 验证 2：国家搜索缓存过滤
  let reqCount = 0;
  page.on('request', (r) => { if (r.url().includes('/api/v1/countries')) reqCount++; });
  const t0 = Date.now();
  await page.evaluate(() => {
    const input = document.getElementById('exploreCountrySearch');
    if (input) { input.value = 'ch'; input.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await page.waitForTimeout(400);
  const tFilter = Date.now() - t0;
  const filtered = await page.evaluate(() => {
    const list = document.getElementById('exploreCountryList');
    const items = list ? Array.from(list.querySelectorAll('.explore-picker-name')).map((n) => n.textContent) : [];
    return { first: items.slice(1, 6), count: items.length };
  });
  ok('过滤不再发起 /countries 请求', reqCount === 0, reqCount + ' 次');
  const allCh = filtered.first.length > 0 && filtered.first.every((n) => n.toLowerCase().includes('ch'));
  ok('过滤结果匹配关键词', allCh, filtered.first.join(','));

  // 验证 4：Côte d'Ivoire 点击
  await page.evaluate(() => {
    const input = document.getElementById('exploreCountrySearch');
    if (input) { input.value = 'côte'; input.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await page.waitForTimeout(300);
  const clickRes = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('#exploreCountryList .explore-picker-item'));
    const item = items.find((i) => (i.textContent || '').toLowerCase().includes('côte'));
    if (!item) return { found: false };
    item.click();
    return { found: true, btnText: document.getElementById('exploreCountryBtn') ? document.getElementById('exploreCountryBtn').textContent : null, overlayClosed: !document.querySelector('.explore-overlay') };
  });
  ok('Côte d\'Ivoire 可点击', clickRes.found === true);
  ok('按钮显示正确名称', clickRes.found && clickRes.btnText === "Côte d'Ivoire", 'btnText=' + clickRes.btnText);
  ok('选择后 picker 自动关闭', clickRes.overlayClosed === true);

  // 验证 5：关键词搜索回归
  await page.evaluate(() => { const kw = document.getElementById('exploreKeyword'); if (kw) kw.value = 'bbc'; window._doExploreSearch(); });
  await page.waitForTimeout(2000);
  const sr = await page.evaluate(() => {
    const grid = document.querySelector('#exploreResults .category-grid');
    return { cards: grid ? grid.querySelectorAll('.category-card').length : 0 };
  });
  ok('关键词搜索返回结果', sr.cards > 0, sr.cards + ' 卡片');

  // 验证 6：语言选择器位置（先确保无残留 overlay）
  await page.evaluate(() => window._openLangPicker());
  await page.waitForTimeout(300);
  const lpos = await page.evaluate(() => {
    const btn = document.getElementById('exploreLangBtn');
    const ov = document.querySelector('.explore-overlay');
    const br = btn ? btn.getBoundingClientRect() : null;
    const or = ov ? ov.getBoundingClientRect() : null;
    return { gap: (br && or) ? Math.round(or.top - br.bottom) : null, count: document.querySelectorAll('#exploreLangList .explore-picker-item').length };
  });
  ok('语言下拉紧贴按钮下方', lpos.gap !== null && lpos.gap <= 8, 'gap=' + lpos.gap + 'px');
  ok('语言列表渲染', lpos.count > 10, lpos.count + ' 项');

  // 验证 7：省/州选择器位置（选国家后打开）
  await page.evaluate(() => window._openStatePicker());
  await page.waitForTimeout(1000);
  const spos = await page.evaluate(() => {
    const btn = document.getElementById('exploreStateBtn');
    const ov = document.querySelector('.explore-overlay');
    const br = btn ? btn.getBoundingClientRect() : null;
    const or = ov ? ov.getBoundingClientRect() : null;
    return { gap: (br && or) ? Math.round(or.top - br.bottom) : null, count: document.querySelectorAll('#exploreStateList .explore-picker-item').length };
  });
  ok('省/州下拉紧贴按钮下方', spos.gap !== null && spos.gap <= 8, 'gap=' + spos.gap + 'px');
  ok('省/州列表渲染', spos.count > 0, spos.count + ' 项');

  console.log('\n===== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 =====');
  if (errors.length) {
    console.log('\n页面错误:');
    errors.forEach((e) => console.log('  ' + e));
  }
  await browser.close();
  server.close();
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error('FATAL:', e); server.close(); process.exit(1); });
