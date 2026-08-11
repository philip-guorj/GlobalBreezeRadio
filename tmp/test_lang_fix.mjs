import { chromium } from 'playwright';

const url = 'https://breezeradio.com.cn';

async function getPageInfo(page, label) {
  const info = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.station-item'));
    const langs = {};
    items.forEach(it => {
      const lang = (it.dataset.language || it.getAttribute('data-language') || it.textContent.match(/Chinese|English|Spanish|German|French|Japanese|Korean|Russian|Arabic|Hindi|Portuguese|Italian|Dutch|Vietnamese|Thai|Turkish|Ukrainian|Polish|Swedish|Norwegian|Finnish|Indonesian|Malay|Greek|Hebrew|Hungarian|Czech|Romanian|Croatian|Serbian|Bulgarian|Slovak|Danish|Irish|Icelandic|Catalan|Basque|Welsh|Estonian|Latvian|Lithuanian|Slovenian|Maltese|Afrikaans|Swahili|Tamil|Bengali|Urdu|Persian|Nepali|Sinhala|Burmese|Khmer|Lao|Mongolian|Kazakh|Uzbek|Azerbaijani|Georgian|Armenian|Albanian|Macedonian|Bosnian|Montenegrin|Kosovan/gi) || ['?'])[0] || '?';
      langs[lang] = (langs[lang] || 0) + 1;
    });
    return {
      count: items.length,
      langs,
      dataIsLangFiltered: !!window._dataIsLangFiltered,
      currentLanguage: window.currentLanguage || (window.getCurrentLanguage ? window.getCurrentLanguage() : '?'),
      stationCount: (window.stations || []).length
    };
  });
  console.log(`\n=== ${label} ===`);
  console.log(`电台项: ${info.count}`);
  console.log(`window.stations: ${info.stationCount}`);
  console.log(`_dataIsLangFiltered: ${info.dataIsLangFiltered}, currentLanguage: ${info.currentLanguage}`);
  console.log(`语言分布: ${JSON.stringify(info.langs)}`);
  return info;
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
  });
  // 强制浏览器语言为中文
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  // 1. 初始状态（第10秒语言数据加载前）
  await getPageInfo(page, '初始状态(3s)');

  // 2. 点击新闻 tab
  await page.evaluate(() => switchCategory('news', document.querySelector('[data-category="news"]')));
  await page.waitForTimeout(1500);
  await getPageInfo(page, '新闻页(点击后)');

  // 3. 等待第10秒语言数据加载 + 缓存
  await page.waitForTimeout(13000);
  await getPageInfo(page, '新闻页(语言数据加载后 ~16s)');

  // 4. 音乐 tab
  await page.evaluate(() => switchCategory('music', document.querySelector('[data-category="music"]')));
  await page.waitForTimeout(1500);
  await getPageInfo(page, '音乐页');

  // 5. 刷新后（走缓存恢复）
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
  await getPageInfo(page, '刷新后(1.5s)');
  await page.evaluate(() => switchCategory('news', document.querySelector('[data-category="news"]')));
  await page.waitForTimeout(1000);
  await getPageInfo(page, '刷新后新闻页');
  await page.waitForTimeout(12000);
  await getPageInfo(page, '刷新后新闻页(语言数据到达)');

  console.log(`\n控制台错误: ${errors.length}`);
  errors.slice(0, 10).forEach(e => console.log('  ' + e));

  await browser.close();
  console.log('\n测试完成！');
})().catch(e => {
  console.error('失败:', e.message);
  process.exit(1);
});
