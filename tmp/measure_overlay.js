// 测量国家选择器 overlay 的实际位置（验证 CSS 定位问题）
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4000);

  // 进入"更多"（explore）分类
  await page.evaluate(() => window.switchCategory('explore', document.querySelector('.category-tab[data-category="explore"]')));
  await page.waitForTimeout(1000);

  // 打开国家选择器
  await page.evaluate(() => window._openCountryPicker());
  await page.waitForTimeout(1500);

  const m = await page.evaluate(() => {
    const section = document.querySelector('.explore-section');
    const btn = document.querySelector('.explore-country-btn');
    const overlay = document.querySelector('.explore-overlay');
    const picker = document.querySelector('.explore-picker');
    function r(el) {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) };
    }
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      section: r(section),
      countryBtn: r(btn),
      overlay: r(overlay),
      picker: r(picker),
      pickerVisible: picker ? picker.getBoundingClientRect().height > 0 : false,
      inViewport: overlay ? (overlay.getBoundingClientRect().top < window.innerHeight && overlay.getBoundingClientRect().bottom > 0) : false,
      btnInViewport: btn ? (btn.getBoundingClientRect().top < window.innerHeight && btn.getBoundingClientRect().bottom > 0) : false
    };
  });
  console.log('== 位置测量 ==');
  console.log('viewport:', JSON.stringify(m.viewport));
  console.log('explore-section:', JSON.stringify(m.section));
  console.log('国家按钮:', JSON.stringify(m.countryBtn));
  console.log('overlay:', JSON.stringify(m.overlay));
  console.log('picker:', JSON.stringify(m.picker));
  console.log('picker 可见:', m.pickerVisible, '| overlay 在视口内:', m.inViewport, '| 按钮在视口内:', m.btnInViewport);

  // 截图
  await page.screenshot({ path: 'tmp/explore_picker.png' });
  console.log('截图已保存: tmp/explore_picker.png');

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
