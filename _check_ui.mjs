import { chromium } from 'playwright';

const url = 'https://breezeradio.com.cn';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  // 1. 检查骨架屏是否在初始加载时出现
  const skeletonAtStart = await page.locator('.skeleton-container').count();
  console.log(`初始骨架屏: ${skeletonAtStart}`);

  // 2. 等待电台列表
  await page.waitForFunction(() => document.querySelectorAll('.station-item').length > 0, { timeout: 20000 });
  await page.waitForTimeout(1000);

  // 3. 检查电台数量
  const stationCount = await page.locator('.station-item').count();
  console.log(`电台项数量: ${stationCount}`);

  // 4. 检查无障碍
  const first = page.locator('.station-item').first();
  console.log(`role: ${await first.getAttribute('role')}`);
  console.log(`tabindex: ${await first.getAttribute('tabindex')}`);
  console.log(`aria-label: ${await first.getAttribute('aria-label')}`);

  // 5. 检查每个电台项的标签、延迟、缓存等元素
  const tags = await page.locator('.station-tags').count();
  const delays = await page.locator('.station-delay').count();
  const codecs = await page.locator('.station-codec').count();
  const heats = await page.locator('.station-heat').count();
  console.log(`标签: ${tags}, 延迟: ${delays}, 编码: ${codecs}, 热度: ${heats}`);

  // 6. 检查收藏按钮
  const favBtns = await page.locator('.favorite-btn').count();
  const favAria = await page.locator('.favorite-btn').first().getAttribute('aria-label');
  console.log(`收藏按钮: ${favBtns}, aria-label: ${favAria}`);

  // 7. 检查暗色模式 - 验证 body 背景色
  await page.emulateMedia({ colorScheme: 'dark' });
  const bodyBgDark = await page.evaluate(() => {
    const app = document.querySelector('.app-container');
    return app ? getComputedStyle(app).backgroundColor : 'none';
  });
  console.log(`暗色模式 app-container 背景: ${bodyBgDark}`);

  // 8. 检查亮色模式
  await page.emulateMedia({ colorScheme: 'light' });
  const bodyBgLight = await page.evaluate(() => {
    const app = document.querySelector('.app-container');
    return app ? getComputedStyle(app).backgroundColor : 'none';
  });
  console.log(`亮色模式 app-container 背景: ${bodyBgLight}`);

  // 9. 检查搜索框
  const searchAria = await page.locator('#bottomSearchInput').getAttribute('aria-label');
  console.log(`搜索框 aria-label: ${searchAria}`);

  // 10. 检查 Toast
  await page.evaluate(() => window.showToast('测试', 'error'));
  await page.waitForTimeout(500);
  const toastEl = await page.locator('.br-toast').count();
  const toastType = await page.locator('.br-toast').getAttribute('class');
  console.log(`Toast 元素: ${toastEl}, class: ${toastType}`);

  // 11. 检查控制台错误
  await page.waitForTimeout(1000);
  console.log(`控制台错误: ${consoleErrors.length}`);
  consoleErrors.forEach(e => console.log(`  ${e}`));

  await browser.close();
  console.log('\n检查完成！');
})().catch(e => {
  console.error('失败:', e.message);
  process.exit(1);
});