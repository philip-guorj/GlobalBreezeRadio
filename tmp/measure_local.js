// 本地实测压缩后的磁贴尺寸 + 截图
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));

  await page.goto('http://127.0.0.1:8099/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);

  // 解除登录隐藏
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ac = document.querySelector('#app-container');
    if (ac) ac.style.display = 'block';
  });

  // 切到分类页
  await page.evaluate(() => {
    if (typeof switchCategory === 'function') switchCategory('category', null);
  });
  await page.waitForTimeout(1200);

  const tiles = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.cat-tile')];
    const g = document.querySelector('.cat-tiles-grid');
    return {
      count: els.length,
      gridCols: g ? getComputedStyle(g).gridTemplateColumns : 'NA',
      samples: els.slice(0, 3).map(t => {
        const r = t.getBoundingClientRect();
        const emoji = t.querySelector('.cat-tile-emoji');
        const label = t.querySelector('.cat-tile-label');
        const sub = t.querySelector('.cat-tile-sub');
        const text = t.querySelector('.cat-tile-text');
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          emoji: emoji ? Math.round(emoji.getBoundingClientRect().width) : null,
          label: label ? label.textContent : null,
          sub: sub ? sub.textContent : null,
          textBox: text ? (() => { const rr = text.getBoundingClientRect(); return { w: Math.round(rr.width), h: Math.round(rr.height) }; })() : null
        };
      })
    };
  });

  // 截图磁贴页（滚动到顶）
  await page.evaluate(() => { window.scrollTo(0, 0); });
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'tmp/cat_tiles_new.png' });

  // 展开第一个磁贴截图
  await page.evaluate(() => {
    const t = document.querySelector('.cat-tile');
    if (t) t.click();
  });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'tmp/cat_tiles_expanded_new.png' });

  console.log(JSON.stringify({ tiles, errors: errors.slice(0, 5) }, null, 2));
  await browser.close();
})();
