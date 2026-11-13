// 分栏方向用户设置探针（1537）
//
// 背景：近方形折叠屏（OPPO Find N5 内屏 2248×2480，宽高仅差约 10%）用宽高比
//   自动判断分栏方向会与用户主观感受相反；不同机型长宽比差异大，无法用单一
//   规则覆盖。1537 开放「我的 → 外观 → 分栏方向」，四档可自选。
//
// 覆盖：4 档设置 × 2 个方向（横 763×691 / 竖 691×763）
//   auto  宽>高 → 左右(vsplit)，高>宽 → 上下(split)
//   swap  宽>高 → 上下(split)，高>宽 → 左右(vsplit)
//   h     两方向都 → 左右(vsplit)
//   v     两方向都 → 上下(split)
// 判据：class 与设置一致、两类互斥、无重叠、pl-pane-on 数量正确（vsplit=2 含封面）
// 附加：切设置后无需刷新即时生效（setFoldAxis 内部重算）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-axis-setting-1537.txt';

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

const SNAP = () => {
  const ps = Array.from(document.querySelectorAll('.pl-panel'));
  const vis = ps.map((p, i) => {
    const cs = getComputedStyle(p); const b = p.getBoundingClientRect();
    return { i, op: Number(cs.opacity), rect: [b.left, b.top, b.right, b.bottom] };
  }).filter((x) => x.op > 0.01);
  let hit = 0;
  for (let a = 0; a < vis.length; a++) {
    for (let b2 = a + 1; b2 < vis.length; b2++) {
      const A = vis[a].rect, B = vis[b2].rect;
      const ox = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
      const oy = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
      if (ox > 4 && oy > 4) hit++;
    }
  }
  const de = document.documentElement;
  return {
    iw: innerWidth, ih: innerHeight,
    cls: de.className,
    hasV: de.classList.contains('pl-fold-vsplit'),
    hasS: de.classList.contains('pl-fold-split'),
    onPanes: ps.map((p, i) => (p.classList.contains('pl-pane-on') ? i : -1)).filter((i) => i >= 0),
    nVis: vis.length, hit,
    axis: (window.PureListen && window.PureListen.getFoldAxis) ? window.PureListen.getFoldAxis() : null,
  };
};

const cases = [
  { axis: 'auto', w: 763, h: 691, want: 'vsplit' },
  { axis: 'auto', w: 691, h: 763, want: 'split' },
  { axis: 'swap', w: 763, h: 691, want: 'split' },
  { axis: 'swap', w: 691, h: 763, want: 'vsplit' },
  { axis: 'h', w: 763, h: 691, want: 'vsplit' },
  { axis: 'h', w: 691, h: 763, want: 'vsplit' },
  { axis: 'v', w: 763, h: 691, want: 'split' },
  { axis: 'v', w: 691, h: 763, want: 'split' },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
  await page.addInitScript((ax) => {
    try { localStorage.setItem('brFoldAxis', ax); } catch (e) {}
  }, c.axis);
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1100);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) {}
  });
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach((a) => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(250);

  const s = await page.evaluate(SNAP);
  const checks = [];
  let ok = true;
  const ck = (n, cond, d) => { checks.push(`${cond ? 'PASS' : 'FAIL'}:${n}${d ? '(' + d + ')' : ''}`); if (!cond) ok = false; };

  const actual = s.hasV ? 'vsplit' : (s.hasS ? 'split' : 'none');
  ck('分栏形态', actual === c.want, `期望=${c.want} 实际=${actual} cls="${s.cls}"`);
  ck('两类互斥', !(s.hasV && s.hasS), '');
  ck('设置已保存', s.axis === c.axis, `axis=${s.axis}`);
  ck('无重叠', s.hit === 0, `重叠对=${s.hit}`);
  const wantOn = c.want === 'vsplit' ? 2 : 1;
  ck('pl-pane-on 数量', s.onPanes.length === wantOn, `on=[${s.onPanes.join(',')}] 期望=${wantOn}`);
  if (c.want === 'vsplit') ck('封面在左屏', s.onPanes[0] === 0, `on=[${s.onPanes.join(',')}]`);

  if (!ok) fails++;
  const line = `[axis=${c.axis}] ${c.w}x${c.h}(${c.w > c.h ? '横' : '竖'}) cls="${s.cls}" on=[${s.onPanes.join(',')}] | ${checks.join(' | ')} | errs=${JSON.stringify(errs.slice(0, 1))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}

// 附加：运行时切换（不刷新）是否即时生效
{
  const page = await browser.newPage({ viewport: { width: 691, height: 763 }, deviceScaleFactor: 3, hasTouch: true });
  await routeToDisk(page);
  await page.addInitScript(() => { try { localStorage.setItem('brFoldAxis', 'auto'); } catch (e) {} });
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1100);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) {}
  });
  await page.waitForTimeout(700);
  const before = await page.evaluate(SNAP);
  await page.evaluate(() => { window.PureListen.setFoldAxis('h'); });
  await page.waitForTimeout(500);
  const after = await page.evaluate(SNAP);
  const ok1 = before.hasS && after.hasV && after.hit === 0;
  if (!ok1) fails++;
  lines.push(`[运行时切换 auto→h，竖 691x763] before=split?${before.hasS} after=vsplit?${after.hasV} 重叠=${after.hit} → ${ok1 ? 'PASS' : 'FAIL'}`);
  console.log(lines[lines.length - 1]);
  await page.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
