// 分步测量：找出 explore-section 变 0x0 的时刻
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);

  function m() {
    return page.evaluate(() => {
      const s = document.querySelector('.explore-section');
      const o = document.querySelector('.explore-overlay');
      const ph = document.getElementById('pageHome');
      const r = (el) => el ? el.getBoundingClientRect() : null;
      const sb = r(s), ob = r(o), pb = r(ph);
      return {
        section: sb ? { w: Math.round(sb.width), h: Math.round(sb.height), top: Math.round(sb.top) } : null,
        overlay: ob ? { w: Math.round(ob.width), h: Math.round(ob.height), top: Math.round(ob.top) } : null,
        pageHome: pb ? { w: Math.round(pb.width), h: Math.round(pb.height), display: getComputedStyle(ph).display } : null,
        sectionDisplay: s ? getComputedStyle(s).display : null,
        overlayInDom: !!o
      };
    });
  }

  await page.evaluate(() => window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]')));
  await page.waitForTimeout(500);
  console.log('1. switchCategory 后:', JSON.stringify(await m()));

  await page.evaluate(() => window._openCountryPicker());
  await page.waitForTimeout(300);
  console.log('2. _openCountryPicker 后 300ms:', JSON.stringify(await m()));

  await page.waitForTimeout(1500);
  console.log('3. _openCountryPicker 后 1.8s:', JSON.stringify(await m()));

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
