const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);
  // 强制显示布局 + 直接调用 switchCategory 切换分类
  const result = await page.evaluate(async () => {
    const c = document.getElementById('app-container');
    if (c) c.style.display = 'block';
    // 等待 i18n 就绪
    if (typeof switchCategory === 'function') {
      switchCategory('category');
    }
    await new Promise(r => setTimeout(r, 2000));
    const labels = Array.from(document.querySelectorAll('.cat-tile-label')).map(e => e.textContent.trim());
    return {
      labels,
      hasSwitch: typeof switchCategory === 'function',
      i18nLoaded: typeof window.I18n !== 'undefined' || typeof window.i18n !== 'undefined'
    };
  });
  console.log('switchCategory 可用:', result.hasSwitch);
  console.log('磁贴总数:', result.labels.length);
  console.log('含眠磁贴:', result.labels.filter(t => t.includes('眠')));
  console.log('JS错误:', errors.length ? errors : '无');
  await browser.close();
})();
