// 线上验证（breezeradio.com.cn, 719）：电台卡片无 tag 徽章
import { chromium } from 'playwright';

const url = 'https://breezeradio.com.cn';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  let fail = false;
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
    try {
      await page.waitForFunction(() => document.readyState === 'complete' || document.querySelector('.station-item'), { timeout: 45000 });
    } catch (e) { console.log('WARN: readyState 未 complete'); }
    try {
      await page.waitForFunction(() => document.querySelectorAll('.station-item').length > 0, { timeout: 35000 });
    } catch (e) { console.log('WARN: 列表 35s 未出现'); }
    await page.waitForTimeout(2500);

    const items = await page.locator('.station-item').count();
    const tags1 = await page.locator('.station-tags').count();
    console.log('== 首页列表 ==');
    console.log('station-item:', items, '| .station-tags:', tags1, tags1 === 0 ? 'PASS' : 'FAIL');
    if (tags1 !== 0) fail = true;

    // 触发探索网格（sleep 分类，渲染 category-card 模板）
    const hasGo = await page.evaluate(() => typeof window.goExploreWithFilter === 'function');
    console.log('has goExploreWithFilter:', hasGo);
    if (hasGo) {
      await page.evaluate(() => window.goExploreWithFilter('category', 'sleep'));
      try {
        await page.waitForFunction(() => document.querySelectorAll('.category-card').length > 0, { timeout: 20000 });
      } catch (e) { console.log('WARN: 探索网格未出现'); }
      await page.waitForTimeout(2000);
      const cards = await page.locator('.category-card').count();
      const tags2 = await page.locator('.category-card-tag').count();
      console.log('== 探索网格(sleep) ==');
      console.log('category-card:', cards, '| .category-card-tag:', tags2, tags2 === 0 ? 'PASS' : 'FAIL');
      if (tags2 !== 0) fail = true;
      const html = await page.locator('.category-card').first().evaluate(el => el.outerHTML.slice(0, 350));
      console.log('首卡 html:', html.replace(/\n/g, ' '));
    }
    await page.screenshot({ path: '_tmp_online_no_tags.png' });
  } finally {
    await browser.close();
  }
  const realErr = errs.filter(e => !/net::ERR_CONNECTION_REFUSED|404/.test(e));
  console.log('page errors:', realErr.length ? realErr.slice(0, 5) : '无');
  console.log(fail ? 'RESULT: FAIL' : 'RESULT: PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
