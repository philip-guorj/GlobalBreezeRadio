import { chromium } from 'playwright';

const BASE = 'http://localhost:8899/index.html';
const results = [];
function log(ok, msg) {
    results.push({ ok, msg });
    console.log((ok ? '✅' : '❌') + ' ' + msg);
}

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(2000);

// 进入分类页（切换 tab）
const catTab = page.locator('.category-tab[data-category="category"], .category-tab:has-text("分类"), .tab-item:has-text("分类")').first();
const clicked = await catTab.count();
log(clicked > 0, `分类 Tab 存在 (count=${clicked})`);
if (clicked > 0) {
    await catTab.click();
    await page.waitForTimeout(1200);
}

// 等待分类页渲染
await page.waitForSelector('.cat-tiles-group', { timeout: 10000 });
const groups = await page.locator('.cat-tiles-group').count();
log(groups === 4, `大类组数量 = ${groups}（期望 4）`);

// 初始箭头与网格
const arrow0 = await page.locator('.cat-tiles-group').first().locator('.cat-tiles-group-arrow').textContent();
log(arrow0 === '▼', `初始箭头 = "${arrow0}"（期望 ▼）`);
const gridVisible0 = await page.locator('.cat-tiles-group').first().locator('.cat-tiles-grid').isVisible();
log(gridVisible0, '初始磁贴网格可见');

// 点击第一个大类标题 → 折叠
await page.locator('.cat-tiles-group').first().locator('.cat-tiles-group-title').click();
await page.waitForTimeout(300);
const collapsed0 = await page.locator('.cat-tiles-group').first().evaluate(el => el.classList.contains('collapsed'));
log(collapsed0, '点击后 group 有 collapsed class');
const gridHidden0 = await page.locator('.cat-tiles-group').first().locator('.cat-tiles-grid').isHidden();
log(gridHidden0, '折叠后磁贴网格隐藏');
const aria0 = await page.locator('.cat-tiles-group').first().locator('.cat-tiles-group-title').getAttribute('aria-expanded');
log(aria0 === 'false', `折叠后 aria-expanded = "${aria0}"（期望 false）`);

// 再次点击 → 展开
await page.locator('.cat-tiles-group').first().locator('.cat-tiles-group-title').click();
await page.waitForTimeout(300);
const gridVisible1 = await page.locator('.cat-tiles-group').first().locator('.cat-tiles-grid').isVisible();
log(gridVisible1, '再次点击后磁贴网格恢复可见');

// 折叠两个组，刷新页面验证状态保持
await page.locator('.cat-tiles-group').nth(0).locator('.cat-tiles-group-title').click();
await page.locator('.cat-tiles-group').nth(1).locator('.cat-tiles-group-title').click();
await page.waitForTimeout(300);
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(1500);
// 重新进入分类页
const catTab2 = page.locator('.category-tab[data-category="category"], .category-tab:has-text("分类"), .tab-item:has-text("分类")').first();
if (await catTab2.count() > 0) {
    await catTab2.click();
    await page.waitForTimeout(1200);
}
await page.waitForSelector('.cat-tiles-group', { timeout: 10000 });
const g0collapsed = await page.locator('.cat-tiles-group').nth(0).evaluate(el => el.classList.contains('collapsed'));
const g1collapsed = await page.locator('.cat-tiles-group').nth(1).evaluate(el => el.classList.contains('collapsed'));
const g2collapsed = await page.locator('.cat-tiles-group').nth(2).evaluate(el => el.classList.contains('collapsed'));
log(g0collapsed && g1collapsed, `刷新后折叠状态保持：组0=${g0collapsed}, 组1=${g1collapsed}`);
log(!g2collapsed, `组2 仍展开：${g2collapsed}`);

// 全部展开恢复（清理测试状态）
await page.locator('.cat-tiles-group').nth(0).locator('.cat-tiles-group-title').click();
await page.locator('.cat-tiles-group').nth(1).locator('.cat-tiles-group-title').click();
await page.waitForTimeout(200);

log(errors.length === 0, `无页面 JS 错误${errors.length ? ' → ' + errors.slice(0, 3).join(' | ') : ''}`);

await browser.close();

const failed = results.filter(r => !r.ok);
console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
    console.log('失败项:');
    failed.forEach(f => console.log('  ❌ ' + f.msg));
    process.exit(1);
}
process.exit(0);
