// iPhone Duo 外屏首页「我的收藏」栏目右端『编辑』按钮几何探针（只读，不改产品代码）
// 用法：先起静态服务 `cd www && python3 -m http.server 8099`，再 `node scripts/probe_duo_home_edit_btn.mjs`
import { chromium } from 'playwright';

const PAGE_URL = process.env.BR_PROBE_URL || 'http://127.0.0.1:8099/index.html';
const W = Number(process.env.BR_PROBE_W || 466);
const H = Number(process.env.BR_PROBE_H || 678);
// 可选：mock 左右安全区（真机 inset 未知，用文本替换验证声明链路）
const MOCK_INSET = process.env.BR_PROBE_INSET || '';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 3 });
const errs = [];
page.on('pageerror', e => errs.push(String(e).slice(0, 150)));

if (MOCK_INSET) {
  const { readFileSync } = await import('node:fs');
  const raw = readFileSync(new URL('../www/styles.css', import.meta.url), 'utf8')
    .replace(/env\(safe-area-inset-left,\s*0px\)/g, MOCK_INSET + 'px')
    .replace(/env\(safe-area-inset-right,\s*0px\)/g, MOCK_INSET + 'px');
  await page.route('**/styles.css*', route => route.fulfill({ status: 200, contentType: 'text/css', body: raw }));
}

await page.addInitScript(() => {
  const favs = [
    { id: 'u1', name: '测试电台一', url: 'http://127.0.0.1:8099/', cover: '', logo: '' },
    { id: 'u2', name: '测试电台二', url: 'http://127.0.0.1:8099/', cover: '', logo: '' },
  ];
  try { localStorage.setItem('radioFavorites', JSON.stringify(favs)); } catch (e) {}
  try { localStorage.setItem('radioAudibleOnboarded', 'done'); } catch (e) {}
  try { window.favorites = favs; } catch (e) {}
});

await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(1500);
await page.evaluate(() => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay');
  if (ov) ov.style.display = 'none';
});
await page.waitForTimeout(1800);

const r = await page.evaluate(() => {
  const q = sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) };
  };
  const sec = '.recommend-section[data-section-key="recommend-favorites"]';
  const btn = q(sec + ' .rec-sec-edit');
  const header = q(sec + ' .recommend-header');
  const content = q(sec + ' .recommend-header-content');
  const icon = q(sec + ' .recommend-icon');
  const title = q(sec + ' .serif-group-title');
  const cc = q('#pageHome .category-content');
  const grid = q(sec + ' .recommend-grid');
  // 按钮是否被任一祖先裁剪
  let clipBy = null;
  if (btn) {
    let el = document.querySelector(sec + ' .rec-sec-edit');
    while (el && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      if (cs.overflow !== 'visible' || cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) { clipBy = { cls: el.className, overflow: cs.overflow, overflowX: cs.overflowX, overflowY: cs.overflowY, right: Math.round(b.right) }; break; }
      }
      el = el.parentElement;
    }
  }
  const stack = btn ? (document.elementsFromPoint(btn.x + btn.w / 2, btn.y + btn.h / 2) || []).slice(0, 6).map(e => e.className || e.tagName) : [];
  const appc = q('.app-container');
  const appcCS = document.querySelector('.app-container') ? getComputedStyle(document.querySelector('.app-container')) : null;
  const sticky = q('.sticky-header');
  return {
    vw: innerWidth, vh: innerHeight,
    btnCount: document.querySelectorAll('.rec-sec-edit').length,
    btn, header, content, icon, title, categoryContent: cc, grid, sticky,
    btnRightGap: btn && cc ? Math.round(cc.right - btn.right) : null,
    btnOverflowsViewport: btn ? (btn.right > innerWidth + 0.5 || btn.x < -0.5) : null,
    clipBy, stack,
    appContainer: appc, appcPadL: appcCS && appcCS.paddingLeft, appcPadR: appcCS && appcCS.paddingRight,
    safeL: getComputedStyle(document.documentElement).getPropertyValue('--sat') || '',
  };
});
console.log(JSON.stringify(r, null, 1));
console.log('errs=' + JSON.stringify(errs.slice(0, 3)));
await browser.close();
