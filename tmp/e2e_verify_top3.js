// 端到端验证 v3：用正确的 data-section-key 选择器检查热播区渲染
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(6000);

  const state = await page.evaluate(() => {
    const top = window.TOP_DURATION_STATIONS || [];
    const globalSec = document.querySelector('[data-section-key="recommend-global-hot"]');
    const localSec = document.querySelector('[data-section-key="recommend-local-hot"]');
    const gCards = globalSec ? globalSec.querySelectorAll('.recommend-card') : [];
    const names = Array.from(gCards).slice(0, 8).map(c => c.querySelector('.recommend-card-name')?.innerText || '(?)');
    return {
      topLen: top.length,
      topFirstName: top[0] ? top[0].name : null,
      globalSec: !!globalSec,
      localSec: !!localSec,
      globalCardCount: gCards.length,
      globalCardNames: names,
      bodyHasTop1: top[0] ? document.body.innerText.includes(top[0].name) : false
    };
  });
  console.log('[结果]', JSON.stringify(state, null, 2));
  console.log('[JS错误]', pageErrors.length ? pageErrors.join(' | ') : '无');

  await page.screenshot({ path: 'tmp/_verify_top_recommend3.png' });

  await browser.close();
})().catch(e => { console.error('[FAIL] 脚本异常:', e.message); process.exit(1); });
