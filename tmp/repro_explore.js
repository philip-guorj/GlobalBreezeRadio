// 复现 explore（更多）页面三个问题：搜索卡顿、国家列表出不来、无结果
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();

  const errors = [];
  page.on('pageerror', (e) => errors.push('[PAGEERROR] ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('[CONSOLE] ' + m.text().slice(0, 300));
  });
  page.on('requestfailed', (r) => errors.push('[REQFAIL] ' + r.url() + ' -> ' + (r.failure() || {}).errorText));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push('[HTTP ' + r.status() + '] ' + r.url().slice(0, 200));
  });

  const t0 = Date.now();
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);
  console.log('页面加载: ' + (Date.now() - t0) + 'ms');

  // 找到"更多/探索"入口并点击
  const navText = await page.evaluate(() => {
    const all = document.querySelectorAll('[data-i18n], .nav-item, .tab-btn, .sidebar-item, a, button, .menu-item, .view-switch-btn');
    const hits = [];
    all.forEach((el) => {
      const t = (el.textContent || '').trim();
      if (t && (t.includes('更多') || t.includes('探索') || t.includes('More') || t.includes('Explore'))) {
        hits.push({ tag: el.tagName, cls: el.className, id: el.id, text: t.slice(0, 30) });
      }
    });
    return hits;
  });
  console.log('更多/探索入口:', JSON.stringify(navText, null, 1));

  // 尝试直接调用 explore 页面打开函数（若存在）
  const fnInfo = await page.evaluate(() => {
    const out = {};
    ['showExplorePage', 'openExplorePage', 'showMorePage', 'switchToExplore', '_showExplorePage'].forEach((f) => {
      out[f] = typeof window[f] === 'function';
    });
    return out;
  });
  console.log('explore 打开函数:', JSON.stringify(fnInfo));

  // 尝试点击入口
  if (navText.length > 0) {
    try {
      const clicked = await page.evaluate(() => {
        const all = document.querySelectorAll('a, button, .nav-item, .tab-btn, .menu-item, .view-switch-btn, div[onclick]');
        for (const el of all) {
          const t = (el.textContent || '').trim();
          if (t && (t.includes('更多') || t.includes('探索') || t.includes('More') || t.includes('Explore'))) {
            el.click();
            return t.slice(0, 30);
          }
        }
        return null;
      });
      console.log('点击了入口:', clicked);
      await page.waitForTimeout(2000);
    } catch (e) { console.log('点击入口失败:', e.message); }
  }

  // 检查国家选择器是否可打开
  const countryCheck = await page.evaluate(() => {
    const out = { pickerBtn: null, countryBtnText: null };
    const btns = document.querySelectorAll('button, [onclick], .btn');
    for (const b of btns) {
      const t = (b.textContent || '').trim();
      if (t.includes('国家') || t.includes('Country') || (b.getAttribute('onclick') || '').includes('Country')) {
        out.pickerBtn = (b.getAttribute('onclick') || '').slice(0, 60);
        out.countryBtnText = t.slice(0, 30);
        break;
      }
    }
    return out;
  });
  console.log('国家按钮:', JSON.stringify(countryCheck));

  // 打开国家选择器
  const opened = await page.evaluate(() => {
    if (typeof window._openCountryPicker === 'function') {
      window._openCountryPicker();
      return true;
    }
    return false;
  });
  console.log('调用 _openCountryPicker:', opened);
  await page.waitForTimeout(1500);

  const pickerState = await page.evaluate(() => {
    const ov = document.querySelector('.explore-overlay');
    const list = document.querySelector('.explore-picker-list');
    return {
      overlayExists: !!ov,
      listExists: !!list,
      itemCount: list ? list.querySelectorAll('.explore-picker-item').length : 0,
      overlayHTML: ov ? ov.innerHTML.slice(0, 300) : null
    };
  });
  console.log('国家选择器状态:', JSON.stringify(pickerState, null, 1));

  // 国家搜索输入（模拟卡顿）
  if (pickerState.listExists) {
    const tSearch = Date.now();
    await page.evaluate(() => {
      const input = document.querySelector('.explore-picker-search, .explore-country-search, input[oninput*="Country"], input[oninput*="country"]');
      if (input) {
        input.value = 'ch';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.waitForTimeout(2000);
    console.log('国家搜索后耗时: ' + (Date.now() - tSearch) + 'ms');
  }

  // explore 搜索框输入关键词
  const kwInput = await page.evaluate(() => {
    const input = document.querySelector('#exploreKeyword, .explore-keyword, input[oninput*="Explore"], input[oninput*="explore"]');
    if (!input) return null;
    input.value = 'bbc';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  });
  console.log('explore 关键词输入:', kwInput);
  await page.waitForTimeout(1500);

  // 点搜索按钮
  const clickedSearch = await page.evaluate(() => {
    const btns = document.querySelectorAll('button, [onclick]');
    for (const b of btns) {
      const oc = (b.getAttribute('onclick') || '');
      const t = (b.textContent || '').trim();
      if (oc.includes('ExploreSearch') || t.includes('搜索') || t.includes('Search')) {
        b.click();
        return oc.slice(0, 60) || t.slice(0, 30);
      }
    }
    return null;
  });
  console.log('点击搜索按钮:', clickedSearch);
  await page.waitForTimeout(2500);

  const resultState = await page.evaluate(() => {
    const grid = document.querySelector('.category-grid');
    return {
      gridExists: !!grid,
      cardCount: grid ? grid.querySelectorAll('.category-card').length : 0,
      gridHTML: grid ? grid.innerHTML.slice(0, 200) : null,
      windowKeys: typeof window._exploreResultsData !== 'undefined' ? JSON.stringify({ off: window._exploreResultsData.offset, n: (window._exploreResultsData.stations || []).length }) : null
    };
  });
  console.log('搜索结果状态:', JSON.stringify(resultState, null, 1));

  console.log('\n===== 捕获到的错误 (' + errors.length + ' 条) =====');
  errors.forEach((e) => console.log(e));
  if (errors.length === 0) console.log('(无错误)');

  await browser.close();
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
