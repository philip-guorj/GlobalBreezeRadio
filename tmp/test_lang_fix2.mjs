import { chromium } from 'playwright';

const url = 'https://breezeradio.com.cn';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 等语言数据加载
  await page.waitForTimeout(15000);

  const info = await page.evaluate(() => {
    const sts = window.stations || [];
    const nonChinese = sts.filter(s => !(s.language || '').toLowerCase().includes('chinese'));
    const multiLang = sts.filter(s => (s.language || '').includes(','));
    return {
      total: sts.length,
      dataIsLangFiltered: !!window._dataIsLangFiltered,
      currentLanguage: window.currentLanguage || '?',
      nonChineseCount: nonChinese.length,
      nonChineseSamples: nonChinese.slice(0, 15).map(s => ({ name: s.name, lang: s.language, country: s.country })),
      multiLangCount: multiLang.length,
      multiLangSamples: multiLang.slice(0, 10).map(s => ({ name: s.name, lang: s.language })),
      uniqueLangs: [...new Set(sts.map(s => s.language))].slice(0, 30)
    };
  });
  console.log(JSON.stringify(info, null, 2));
  console.log(`控制台错误: ${errors.length}`);
  errors.slice(0, 5).forEach(e => console.log('  ' + e));
  await browser.close();
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
