// 验证线上磁贴已压缩为横排 50px
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));

  await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ac = document.querySelector('#app-container');
    if (ac) ac.style.display = 'block';
  });

  await page.evaluate(() => {
    if (typeof switchCategory === 'function') switchCategory('category', null);
  });
  await page.waitForTimeout(1500);

  const tiles = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.cat-tile')];
    const g = document.querySelector('.cat-tiles-grid');
    const css = document.querySelector('link[href*="styles.css"]')?.getAttribute('href');
    return {
      count: els.length,
      gridCols: g ? getComputedStyle(g).gridTemplateColumns : 'NA',
      cssHref: css,
      samples: els.slice(0, 3).map(t => {
        const r = t.getBoundingClientRect();
        const emoji = t.querySelector('.cat-tile-emoji');
        const text = t.querySelector('.cat-tile-text');
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          emoji: emoji ? emoji.getBoundingClientRect().width : null,
          hasTextWrap: !!text
        };
      })
    };
  });

  console.log(JSON.stringify({ tiles, errors: errors.slice(0, 5) }, null, 2));
  await browser.close();
})();
