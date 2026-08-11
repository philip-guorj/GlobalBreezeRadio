import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: 'zh-CN' });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' });
  });
  const page = await context.newPage();
  const failed = [];
  page.on('requestfailed', req => {
    failed.push({ url: req.url(), err: req.failure()?.errorText });
  });
  page.on('response', res => {
    if (res.status() >= 400) failed.push({ url: res.url(), status: res.status() });
  });
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'networkidle', timeout: 40000 }).catch(e => console.log('goto:', e.message));
  await page.waitForTimeout(3000);
  console.log('失败请求:');
  failed.forEach(f => console.log('  ', JSON.stringify(f)));
  await browser.close();
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
