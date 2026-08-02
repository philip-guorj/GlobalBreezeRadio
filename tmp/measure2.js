// 模拟已登录状态，测量国家选择器 overlay 位置 + 搜索流程
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4000);

  // 模拟已登录
  await page.evaluate(() => document.body.classList.add('br-authenticated'));
  await page.evaluate(() => window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]')));
  await page.waitForTimeout(1000);

  console.log('== 1. 打开国家选择器前 ==');
  let s = await page.evaluate(() => {
    const btn = document.getElementById('exploreCountryBtn');
    const r = btn ? btn.getBoundingClientRect() : null;
    return {
      btnVisible: r ? (r.width > 0 && r.height > 0) : false,
      btnRect: r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) } : null,
      appDisplay: getComputedStyle(document.querySelector('.app-container')).display,
      viewportH: window.innerHeight
    };
  });
  console.log(JSON.stringify(s, null, 1));

  console.log('\n== 2. 打开国家选择器后 ==');
  await page.evaluate(() => window._openCountryPicker());
  await page.waitForTimeout(1500);
  s = await page.evaluate(() => {
    const btn = document.getElementById('exploreCountryBtn');
    const ov = document.querySelector('.explore-overlay');
    const list = document.getElementById('exploreCountryList');
    const br = btn ? btn.getBoundingClientRect() : null;
    const or = ov ? ov.getBoundingClientRect() : null;
    return {
      btnRect: br ? { top: Math.round(br.top), bottom: Math.round(br.bottom), w: Math.round(br.width), h: Math.round(br.height) } : null,
      overlayRect: or ? { top: Math.round(or.top), bottom: Math.round(or.bottom), w: Math.round(or.width), h: Math.round(or.height) } : null,
      gapBtnToOverlay: (br && or) ? Math.round(or.top - br.bottom) : null,
      itemCount: list ? list.querySelectorAll('.explore-picker-item').length : 0,
      overlayInViewport: or ? (or.top < window.innerHeight && or.bottom > 0) : false,
      overlayVisible: or ? (or.width > 0 && or.height > 0) : false,
      listHTML: list ? list.innerHTML.slice(0, 120) : null
    };
  });
  console.log(JSON.stringify(s, null, 1));

  console.log('\n== 3. 国家搜索框输入 ch ==');
  const t0 = Date.now();
  await page.evaluate(() => {
    const input = document.getElementById('exploreCountrySearch');
    if (input) {
      input.value = 'ch';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.waitForTimeout(800);
  const tInput = Date.now() - t0;
  s = await page.evaluate(() => {
    const list = document.getElementById('exploreCountryList');
    return {
      afterInputItemCount: list ? list.querySelectorAll('.explore-picker-item').length : 0,
      firstItem: list ? (list.querySelector('.explore-picker-name') || {}).textContent : null
    };
  });
  console.log('输入到更新耗时: ' + tInput + 'ms', JSON.stringify(s));

  console.log('\n== 4. 关键词搜索 bbc ==');
  await page.evaluate(() => {
    const kw = document.getElementById('exploreKeyword');
    if (kw) { kw.value = 'bbc'; }
    window._doExploreSearch();
  });
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => {
    const grid = document.querySelector('#exploreResults .category-grid');
    const results = document.getElementById('exploreResults');
    return {
      gridExists: !!grid,
      cardCount: grid ? grid.querySelectorAll('.category-card').length : 0,
      resultsHTML: results ? results.innerHTML.slice(0, 150) : null,
      resultsVisible: results ? (results.getBoundingClientRect().width > 0) : false
    };
  });
  console.log(JSON.stringify(s, null, 1));

  await page.screenshot({ path: 'tmp/explore_login.png' });
  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
