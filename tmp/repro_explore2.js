// 精确复现：错误堆栈 + 搜索后即时检查 grid + grid 消失监听
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();

  page.on('pageerror', (e) => console.log('[PAGEERROR] ' + e.message + '\n  ' + (e.stack || '').split('\n').slice(0, 3).join('\n  ')));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[CONSOLE] ' + m.text().slice(0, 200)); });
  page.on('requestfailed', (r) => console.log('[REQFAIL] ' + r.url().slice(0, 100) + ' -> ' + (r.failure() || {}).errorText));

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4000);
  console.log('--- 页面加载完成 ---');

  // 检查 exploreResults 与 explore-section 是否在初始 DOM
  const initial = await page.evaluate(() => ({
    exploreResults: !!document.getElementById('exploreResults'),
    exploreSection: !!document.querySelector('.explore-section'),
    othersSection: !!document.getElementById('othersSection') || !!document.querySelector('#others'),
    pageHomeChildren: document.getElementById('pageHome') ? Array.from(document.getElementById('pageHome').children).map(c => c.className || c.id).slice(0, 8) : []
  }));
  console.log('初始 DOM:', JSON.stringify(initial, null, 1));

  // 直接进入 explore 分类
  const entered = await page.evaluate(() => {
    if (typeof window._renderCategoryContent === 'function') {
      window._renderCategoryContent('explore');
      return 'call ok';
    }
    return 'no fn';
  });
  console.log('进入 explore:', entered);
  await page.waitForTimeout(1000);

  const afterEnter = await page.evaluate(() => ({
    exploreResults: !!document.getElementById('exploreResults'),
    exploreSection: !!document.querySelector('.explore-section'),
    exploreHTML: document.getElementById('exploreResults') ? document.getElementById('exploreResults').outerHTML.slice(0, 150) : null
  }));
  console.log('进入后 DOM:', JSON.stringify(afterEnter, null, 1));

  // 设置关键字并搜索
  const setKw = await page.evaluate(() => {
    const kw = document.getElementById('exploreKeyword');
    if (kw) { kw.value = 'bbc'; return 'set ok'; }
    return 'no kw input';
  });
  console.log('设置关键字:', setKw);

  const t0 = Date.now();
  await page.evaluate(() => { if (typeof window._doExploreSearch === 'function') window._doExploreSearch(); });
  console.log('触发搜索耗时: ' + (Date.now() - t0) + 'ms');

  // 立即检查
  await page.waitForTimeout(200);
  const check1 = await page.evaluate(() => {
    const el = document.getElementById('exploreResults');
    return {
      exists: !!el,
      grid: el ? !!el.querySelector('.category-grid') : false,
      cards: el && el.querySelector('.category-grid') ? el.querySelectorAll('.category-card').length : 0,
      html: el ? el.innerHTML.slice(0, 300) : null
    };
  });
  console.log('搜索后 200ms:', JSON.stringify(check1, null, 1));

  await page.waitForTimeout(1200);
  const check2 = await page.evaluate(() => {
    const el = document.getElementById('exploreResults');
    return {
      exists: !!el,
      grid: el ? !!el.querySelector('.category-grid') : false,
      cards: el && el.querySelector('.category-grid') ? el.querySelectorAll('.category-card').length : 0,
      offset: typeof window._exploreResultsData !== 'undefined' ? window._exploreResultsData.offset : null,
      n: typeof window._exploreResultsData !== 'undefined' ? (window._exploreResultsData.stations || []).length : null
    };
  });
  console.log('搜索后 1.4s:', JSON.stringify(check2, null, 1));

  // 检查 _selectByDate 到底是什么
  const sbd = await page.evaluate(() => ({
    hasSelectByDate: typeof window._selectByDate,
    hasRefreshRecordings: typeof window.refreshRecordings,
    hasSelectByStation: typeof window._selectByStation,
    hasToggleBatchMode: typeof window._toggleBatchMode
  }));
  console.log('recording-manager 导出检查:', JSON.stringify(sbd));

  // 检查 _filterCountryList 实现（每次输入是否重新 fetch）
  const fcl = await page.evaluate(() => {
    const s = window._filterCountryList.toString();
    return s.slice(0, 400);
  });
  console.log('_filterCountryList 源码:', fcl);

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
