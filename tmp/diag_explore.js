// 全面诊断：switchCategory('explore') 后 DOM 状态 + 异常捕获
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();

  page.on('pageerror', (e) => console.log('[PAGEERROR] ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[CONSOLE] ' + m.text().slice(0, 200)); });

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);

  const pre = await page.evaluate(() => {
    const ph = document.getElementById('pageHome');
    return {
      pageHomeExists: !!ph,
      pageHomeDisplay: ph ? getComputedStyle(ph).display : null,
      pageHomeHTMLlen: ph ? ph.innerHTML.length : 0,
      hasExploreSection: !!document.querySelector('.explore-section'),
      switchCatType: typeof window.switchCategory
    };
  });
  console.log('加载后:', JSON.stringify(pre));

  const result = await page.evaluate(() => {
    try {
      window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]'));
      return { ok: true };
    } catch (e) {
      return { ok: false, err: e.message, stack: (e.stack || '').split('\n').slice(0, 4) };
    }
  });
  console.log('switchCategory 调用:', JSON.stringify(result, null, 1));
  await page.waitForTimeout(1500);

  const post = await page.evaluate(() => {
    const ph = document.getElementById('pageHome');
    return {
      pageHomeDisplay: ph ? getComputedStyle(ph).display : null,
      pageHomeHTMLlen: ph ? ph.innerHTML.length : 0,
      hasExploreSection: !!document.querySelector('.explore-section'),
      exploreSectionCount: document.querySelectorAll('.explore-section').length,
      hasExploreResults: !!document.getElementById('exploreResults'),
      hasCountryBtn: !!document.getElementById('exploreCountryBtn'),
      htmlHead: ph ? ph.innerHTML.slice(0, 200) : null
    };
  });
  console.log('switchCategory 后:', JSON.stringify(post, null, 1));

  // 直接调 _renderCategoryContent 对比
  const result2 = await page.evaluate(() => {
    try {
      window._renderCategoryContent('explore');
      return { ok: true };
    } catch (e) {
      return { ok: false, err: e.message, stack: (e.stack || '').split('\n').slice(0, 4) };
    }
  });
  console.log('_renderCategoryContent 调用:', JSON.stringify(result2, null, 1));
  await page.waitForTimeout(1000);

  const post2 = await page.evaluate(() => {
    return {
      hasExploreSection: !!document.querySelector('.explore-section'),
      exploreSectionCount: document.querySelectorAll('.explore-section').length,
      hasExploreResults: !!document.getElementById('exploreResults'),
      hasCountryBtn: !!document.getElementById('exploreCountryBtn')
    };
  });
  console.log('_renderCategoryContent 后:', JSON.stringify(post2));

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
