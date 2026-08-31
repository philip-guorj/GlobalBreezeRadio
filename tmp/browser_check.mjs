import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', msg => {
  if (msg.type() === 'error') errors.push('CONSOLE: ' + msg.text());
});

await page.goto('http://localhost:8899/index.html', { waitUntil: 'domcontentloaded', timeout: 20000 });
await page.waitForTimeout(6000);

// 触发语言筛选，验证 filterByLanguage 不崩溃
await page.evaluate(() => {
  try {
    if (typeof window.filterByLanguage === 'function') {
      window.filterByLanguage('chinese', null);
      window.filterByLanguage('all', null);
      return 'filterByLanguage OK';
    }
    return 'filterByLanguage 未定义';
  } catch (e) {
    return 'filterByLanguage ERROR: ' + e.message;
  }
}).then(r => console.log(r));

// 触发收藏视图
await page.evaluate(() => {
  try {
    if (typeof window.showFavorites === 'function') {
      window.showFavorites(null);
      return 'showFavorites OK';
    }
    return 'showFavorites 未定义';
  } catch (e) {
    return 'showFavorites ERROR: ' + e.message;
  }
}).then(r => console.log(r));

console.log('JS 错误数:', errors.length);
errors.forEach(e => console.log(' -', e));
await browser.close();
