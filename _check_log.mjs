import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const logs = [];
  page.on('console', msg => {
    if (msg.text().includes('[virtual-scroll]') || msg.text().includes('[filterByLanguage]')) {
      logs.push(msg.text());
    }
  });

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  // 关登录
  await page.evaluate(() => {
    if (typeof window.dismissAuth === 'function') window.dismissAuth();
  });
  await page.waitForTimeout(1500);

  // 等列表
  try { await page.waitForFunction(() => document.querySelectorAll('.station-item').length > 0, { timeout: 15000 }); } catch(e) {}
  await page.waitForTimeout(1000);

  // 直接调 filterByLanguage 模拟切换
  await page.evaluate(() => {
    if (typeof window.filterByLanguage === 'function') {
      window.filterByLanguage('chinese', null);
    }
  });
  await page.waitForTimeout(2000);

  await page.evaluate(() => {
    if (typeof window.filterByLanguage === 'function') {
      window.filterByLanguage('english', null);
    }
  });
  await page.waitForTimeout(2000);

  console.log('=== 日志 ===');
  logs.forEach(l => console.log(l));

  const count = await page.locator('.station-item').count();
  console.log(`当前电台数: ${count}`);

  const firstName = await page.locator('.station-item .station-name').first().textContent();
  console.log(`第一个电台: ${firstName}`);

  await browser.close();
})();