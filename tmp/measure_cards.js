// 实测线上分类页卡片尺寸 vs 电台卡片尺寸
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });

  // 等 app 初始化
  await page.waitForTimeout(3000);

  const results = {};

  // 1. 分类磁贴页
  try {
    await page.evaluate(() => {
      if (typeof switchCategory === 'function') switchCategory('category', null);
      else document.querySelector('[data-category="category"]')?.click();
    });
    await page.waitForTimeout(1500);
    results.tiles = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('.cat-tile')];
      return {
        count: tiles.length,
        samples: tiles.slice(0, 4).map(t => {
          const r = t.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }),
        gridCols: getComputedStyle(document.querySelector('.cat-tiles-grid')).gridTemplateColumns
      };
    });
  } catch (e) { results.tiles = { error: String(e) }; }

  // 2. 展开面板卡片
  try {
    await page.evaluate(() => {
      const t = document.querySelector('.cat-tile');
      if (t) t.click();
    });
    await page.waitForTimeout(1500);
    results.categoryCards = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.category-card')];
      const icon = document.querySelector('.category-card .category-card-icon, .category-card img');
      const iconR = icon ? icon.getBoundingClientRect() : null;
      return {
        count: cards.length,
        samples: cards.slice(0, 4).map(c => {
          const r = c.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }),
        iconSize: iconR ? { w: Math.round(iconR.width), h: Math.round(iconR.height) } : null
      };
    });
    // 关闭面板
    await page.evaluate(() => {
      const close = document.querySelector('.cat-panel-close, .cat-tile-panel-close, [class*="close"]');
      if (close) close.click();
    });
  } catch (e) { results.categoryCards = { error: String(e) }; }

  // 3. 收藏页 station-card
  try {
    await page.evaluate(() => {
      if (typeof switchCategory === 'function') switchCategory('favorites', null);
      else document.querySelector('[data-category="favorites"]')?.click();
    });
    await page.waitForTimeout(1500);
    results.stationCards = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.station-card')];
      const icon = document.querySelector('.station-card-icon');
      const iconR = icon ? icon.getBoundingClientRect() : null;
      return {
        count: cards.length,
        samples: cards.slice(0, 4).map(c => {
          const r = c.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }),
        iconSize: iconR ? { w: Math.round(iconR.width), h: Math.round(iconR.height) } : null
      };
    });
  } catch (e) { results.stationCards = { error: String(e) }; }

  console.log(JSON.stringify({ results, errors: errors.slice(0, 5) }, null, 2));
  await browser.close();
})();
