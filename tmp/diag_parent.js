// 遍历 pageHome 父链，找出隐藏的祖先
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);

  await page.evaluate(() => window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]')));
  await page.waitForTimeout(1000);

  const chain = await page.evaluate(() => {
    const out = [];
    let el = document.getElementById('pageHome');
    while (el && out.length < 15) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      out.push({
        tag: el.tagName,
        id: el.id || '',
        cls: (el.className || '').toString().slice(0, 40),
        display: cs.display,
        visibility: cs.visibility,
        opacity: cs.opacity,
        pos: cs.position,
        zIndex: cs.zIndex,
        rect: { w: Math.round(r.width), h: Math.round(r.height) }
      });
      el = el.parentElement;
    }
    return out;
  });
  console.log('pageHome 父链:');
  chain.forEach((n, i) => console.log('  ' + i + ': <' + n.tag + '> id=' + n.id + ' cls=' + n.cls + ' display=' + n.display + ' vis=' + n.visibility + ' op=' + n.opacity + ' pos=' + n.pos + ' z=' + n.zIndex + ' rect=' + JSON.stringify(n.rect)));

  // 再对比：看看正常显示的容器（比如 sidebar/header）rect 是否正常
  const others = await page.evaluate(() => {
    const checks = {};
    ['header', 'sidebar', 'stationsSection', 'app', 'main', 'content'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        const r = el.getBoundingClientRect();
        checks[id] = { w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(el).display };
      } else {
        checks[id] = null;
      }
    });
    return checks;
  });
  console.log('其他容器:', JSON.stringify(others, null, 1));

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
