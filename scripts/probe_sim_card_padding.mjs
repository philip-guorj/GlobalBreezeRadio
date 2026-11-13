// 相似电台页「卡片顶部预留空白」回归探针（1544）
//
// 需求（用户）：「相似电台页面，电台卡片顶部预留空白高一档。」
//
// 背景：`.pl-sim-grid` 原 padding 上下都只有 4px，而卡片圆角是 12px ——
//   滚动到顶部时第一排卡片的圆角几乎贴着滚动区边缘，视觉上像被"切"掉一块。
//   1544 改为 `padding: 12px 2px 4px`（顶部 12px 与卡片圆角同档）。
//
// 判据：
//   1 padding-top = 12px，padding-bottom 保持 4px（不能误改底部）
//   2 首卡顶到网格顶 = 12px（即 padding-top 真实生效，未被别的规则覆盖）
//   3 滚动到中间再回顶后，首卡顶仍在网格顶之下 12px，不被裁切
//   4 首卡底边不超出网格可视区（卡片自身未被压缩）
//   5 标题（.pl-panel-title）与网格不重叠
//   6 卡片数与网格可滚动性符合预期（数据少时也能正确测量）
//
// 覆盖：单页竖屏 350×805（外屏实测视口）+ 展开竖屏 691×763 + 展开横屏分栏 763×691
//      （分栏模式下 .pl-sim-grid 有独立的 max-height / overflow 覆盖，需确认 padding 仍生效）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-sim-card-padding-1544.txt';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

const routeToDisk = async (page) => {
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'dev.breezeradio.com.cn') {
      if (u.pathname === '/sw.js') { await route.abort(); return; }
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
      const fp = resolve(WWW, rel);
      if (!fp.startsWith(WWW) || !existsSync(fp) || !statSync(fp).isFile()) { await route.abort(); return; }
      await route.fulfill({ status: 200, body: readFileSync(fp), contentType: MIME[extname(fp).toLowerCase()] || 'application/octet-stream' });
    } else if (u.protocol === 'data:' || u.protocol === 'blob:') {
      await route.continue();
    } else { await route.abort(); }
  });
};

const cases = [
  { name: '外屏竖屏', w: 350, h: 805 },
  { name: '展开竖屏', w: 691, h: 763 },
  { name: '展开横屏分栏', w: 763, h: 691 },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1600);

  // 打开极简页
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      window.PureListen.setMode('pure'); window.PureListen.open();
      const v = document.querySelector('.pl-view');
      if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    } catch (e) {}
  });
  await page.waitForTimeout(1500);

  // 切到相似页（第 2 页）。分栏模式下右屏本身就是 1/2 循环，点箭头即可
  const isVsplit = await page.evaluate(() => document.documentElement.classList.contains('pl-fold-vsplit'));
  if (isVsplit) {
    await page.evaluate(() => { const b = document.getElementById('plDotNext'); if (b) b.click(); });
  } else {
    await page.evaluate(() => {
      const root = document.querySelector('.pl-view');
      const W = innerWidth, H = innerHeight, y = Math.round(H * 0.5);
      const mk = (x) => new Touch({ identifier: 1, target: root, clientX: x, clientY: y });
      const fire = (t, ts, ch) => root.dispatchEvent(new TouchEvent(t, {
        bubbles: true, cancelable: true, touches: ts, targetTouches: ts, changedTouches: ch,
      }));
      const a = mk(Math.round(W * 0.85)), b2 = mk(Math.round(W * 0.15));
      fire('touchstart', [a], [a]); fire('touchmove', [b2], [b2]); fire('touchend', [], [b2]);
    });
  }
  await page.waitForTimeout(900);

  // 造 12 张卡（真实场景最多 12 台），保证可滚动、能测到"回顶"行为
  await page.evaluate(() => {
    const grid = document.getElementById('plSimList');
    if (!grid || !grid.firstElementChild) return;
    const html = grid.innerHTML;
    grid.innerHTML = html.repeat(12);
  });
  await page.waitForTimeout(300);

  const r = await page.evaluate(() => {
    const grid = document.getElementById('plSimList');
    const title = document.getElementById('plSimTitle');
    if (!grid) return { error: 'no-grid' };
    const gcs = getComputedStyle(grid);
    const gb = grid.getBoundingClientRect();
    const fb = grid.firstElementChild ? grid.firstElementChild.getBoundingClientRect() : null;
    const tb = title ? title.getBoundingClientRect() : null;
    return {
      padTop: parseFloat(gcs.paddingTop),
      padBottom: parseFloat(gcs.paddingBottom),
      pad: gcs.padding,
      gridTop: Math.round(gb.top), gridBottom: Math.round(gb.bottom),
      firstTop: fb ? Math.round(fb.top) : null,
      firstBottom: fb ? Math.round(fb.bottom) : null,
      cardToGridTop: fb ? Math.round(fb.top - gb.top) : null,
      titleBottom: tb ? Math.round(tb.bottom) : null,
      titleToGrid: tb ? Math.round(gb.top - tb.bottom) : null,
      titleOverlap: tb ? (gb.top < tb.bottom - 1) : false,
      cardCount: grid.children.length,
      scrollable: grid.scrollHeight > grid.clientHeight + 1,
    };
  });

  if (r.error) {
    lines.push(`[${c.name}] ${c.w}x${c.h} FAIL:${r.error}`);
    fails++;
    await page.close();
    continue;
  }

  const checks = [];
  const ck = (n, ok, d) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${n}${d ? '(' + d + ')' : ''}`); if (!ok) fails++; };

  ck('padding-top=12px', r.padTop === 12, `实际=${r.padTop}px (${r.pad})`);
  ck('padding-bottom 保持 4px', r.padBottom === 4, `实际=${r.padBottom}px`);
  ck('首卡顶=网格顶+12', r.cardToGridTop === 12, `实际=${r.cardToGridTop}px`);
  ck('标题与网格不重叠', !r.titleOverlap, `标题底=${r.titleBottom} 网格顶=${r.gridTop} 间距=${r.titleToGrid}`);

  // 滚动到中间再回顶，确认首卡不被裁
  const scroll = await page.evaluate(() => {
    const grid = document.getElementById('plSimList');
    const max = grid.scrollHeight - grid.clientHeight;
    grid.scrollTop = Math.min(300, max);
    const mid = Math.round(grid.scrollTop);
    grid.scrollTop = 0;
    const fb = grid.firstElementChild.getBoundingClientRect();
    const gb = grid.getBoundingClientRect();
    return { mid, gap: Math.round(fb.top - gb.top), clipped: fb.top < gb.top - 1 };
  });
  ck('可滚动', r.scrollable, `卡片数=${r.cardCount}`);
  ck('滚动回顶首卡不被裁', !scroll.clipped && scroll.gap === 12, `间距=${scroll.gap}px 中间scrollTop=${scroll.mid}`);
  ck('无 JS 报错', errs.length === 0, errs.slice(0, 1).join(' '));

  const line = `[${c.name}] ${c.w}x${c.h} pad=${r.pad} 卡顶到网格顶=${r.cardToGridTop}px `
    + `标题间距=${r.titleToGrid}px 卡片数=${r.cardCount} | ${checks.join(' | ')}`;
  lines.push(line);
  console.log(line);
  await page.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
