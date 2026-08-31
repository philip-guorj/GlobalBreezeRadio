// 强制显示 app-container 后实测卡片尺寸
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  // 强制解除登录隐藏
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ac = document.querySelector('#app-container');
    if (ac) ac.style.display = 'block';
  });
  await page.waitForTimeout(500);

  const results = {};

  // 1. 分类磁贴
  await page.evaluate(() => {
    if (typeof switchCategory === 'function') switchCategory('category', null);
  });
  await page.waitForTimeout(1200);
  results.tiles = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('.cat-tile')];
    const g = document.querySelector('.cat-tiles-grid');
    return {
      count: tiles.length,
      samples: tiles.slice(0, 3).map(t => {
        const r = t.getBoundingClientRect();
        const cs = getComputedStyle(t);
        return { w: Math.round(r.width), h: Math.round(r.height), pad: cs.padding, minH: cs.minHeight };
      }),
      gridCols: g ? getComputedStyle(g).gridTemplateColumns : 'NA'
    };
  });

  // 2. 分类展开面板卡片
  await page.evaluate(() => {
    const t = document.querySelector('.cat-tile');
    if (t) t.click();
  });
  await page.waitForTimeout(1200);
  results.categoryCards = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.category-card')];
    const icon = document.querySelector('.category-card-icon, .category-card img');
    const r0 = cards.length ? cards[0].getBoundingClientRect() : null;
    return {
      count: cards.length,
      sample: r0 ? { w: Math.round(r0.width), h: Math.round(r0.height) } : null,
      iconSize: icon ? (() => { const r = icon.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null
    };
  });
  await page.evaluate(() => {
    const close = document.querySelector('.cat-panel-close, .cat-tile-panel-close');
    if (close) close.click();
  });

  // 3. 收藏页 station-card
  await page.evaluate(() => {
    if (typeof switchCategory === 'function') switchCategory('favorites', null);
  });
  await page.waitForTimeout(1200);
  results.stationCards = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.station-card')];
    const icon = document.querySelector('.station-card-icon');
    return {
      count: cards.length,
      sample: cards.length ? (() => { const r = cards[0].getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
      iconSize: icon ? (() => { const r = icon.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null
    };
  });

  console.log(JSON.stringify(results, null, 2));
  await browser.close();
})();
