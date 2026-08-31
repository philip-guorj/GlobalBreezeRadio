// 端到端验证：热播列表由 API 拉取并渲染到推荐页
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });

  // 等 _refreshTopStations 的 3s 定时 + fetch 完成
  await page.waitForTimeout(5000);

  // 1) 检查 window.TOP_DURATION_STATIONS 是否被 API 数据填充
  const topInfo = await page.evaluate(() => {
    const arr = window.TOP_DURATION_STATIONS || [];
    return {
      length: arr.length,
      first: arr[0] ? { name: arr[0].name, total_duration: arr[0].total_duration, play_count: arr[0].play_count, country: arr[0].country } : null,
      hasPlayCount: arr[0] ? typeof arr[0].play_count === 'number' : false
    };
  });
  console.log('[1] TOP_DURATION_STATIONS:', JSON.stringify(topInfo));

  // 2) 热播区是否渲染出电台（页面文本是否包含第一个热播电台名）
  let rendered = false;
  if (topInfo.first && topInfo.first.name) {
    const bodyText = await page.evaluate(() => document.body.innerText);
    rendered = bodyText.includes(topInfo.first.name);
  }
  console.log('[2] 推荐页渲染出热播电台: ' + (rendered ? '[OK]' : '[FAIL]'));

  // 3) 截图
  await page.screenshot({ path: 'tmp/_verify_top_recommend.png', fullPage: false });
  console.log('[3] 截图已保存 tmp/_verify_top_recommend.png');

  console.log('[4] JS 错误: ' + (errors.length ? errors.join(' | ') : '无 [OK]'));

  await browser.close();
  const pass = topInfo.length > 0 && topInfo.hasPlayCount && rendered && errors.length === 0;
  console.log('\n' + (pass ? '[PASS] 端到端验证通过' : '[FAIL] 存在失败项'));
  process.exit(pass ? 0 : 1);
})().catch(e => { console.error('[FAIL] 脚本异常:', e.message); process.exit(1); });
