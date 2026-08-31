// 端到端验证 v2：检查热播区 DOM 渲染、_currentCategory、请求失败来源
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  const pageErrors = [];
  const failedReqs = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('requestfailed', req => failedReqs.push(req.url() + ' => ' + (req.failure() ? req.failure().errorText : '?')));
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('ERR_CONNECTION')) pageErrors.push('CONSOLE: ' + m.text()); });

  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(6000);

  const state = await page.evaluate(() => {
    const top = window.TOP_DURATION_STATIONS || [];
    return {
      topLen: top.length,
      currentCategory: window._currentCategory,
      // 热播区域 DOM
      localHotSection: !!document.querySelector('.recommend-local-hot'),
      globalHotSection: !!document.querySelector('.recommend-global-hot'),
      hotGridCards: document.querySelectorAll('.recommend-global-hot .recommend-grid .station-card, .recommend-global-hot .recommend-grid > div').length,
      firstCardText: (() => {
        const el = document.querySelector('.recommend-global-hot .recommend-grid .station-card, .recommend-global-hot .recommend-grid > div');
        return el ? (el.innerText || el.textContent || '').slice(0, 80) : '(无)';
      })(),
      // 全页面所有 station 名称第一个包含经济之声？
      hasFirstTopName: document.body.innerText.includes(top[0] ? top[0].name : '__none__'),
      // 推荐区存在性
      recommendSection: !!document.querySelector('.category-content'),
      recommendGrids: document.querySelectorAll('.recommend-grid').length
    };
  });
  console.log('[DOM]', JSON.stringify(state, null, 2));

  console.log('\n[请求失败] ' + (failedReqs.length ? failedReqs.slice(0, 10).join('\n           ') : '无'));
  console.log('[JS错误] ' + (pageErrors.length ? pageErrors.join(' | ') : '无'));

  await page.screenshot({ path: 'tmp/_verify_top_recommend2.png' });
  console.log('[截图] tmp/_verify_top_recommend2.png');

  await browser.close();
})().catch(e => { console.error('[FAIL] 脚本异常:', e.message); process.exit(1); });
