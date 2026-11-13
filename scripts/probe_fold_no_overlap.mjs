// 极简页「不重叠」回归探针（1533）
// 用户要求（2026-11-13）：「外屏横放，不用分屏，也不要有页面重叠。」
//
// 背景：矮横屏（外屏横放 678×466 / 常规手机横屏 844×390）与上下分栏（展开竖屏）
//   下，3D 翻页动画期间「旧页翻出 + 新页翻入」两页同时可见且空间相交 ——
//   实测外屏横放翻页中新页右沿到 x=707（视口宽 678）；竖屏分栏 +150ms 时
//   两页都是满屏矩形相交。1533 起这些形态一律瞬时切页。
//
// 判据：
//   A 外屏横放（678×466）与矮横屏（844×390）
//     - 不得挂 pl-fold-vsplit / pl-fold-split（不分屏）
//     - 切页全过程「可见面板空间相交帧数」= 0
//     - 任一时刻可见面板数 = 1
//   B 展开横屏左右分栏（951×669）
//     - 挂 pl-fold-vsplit；两页并排、空间不相交
//   C 展开竖屏上下分栏（669×951）
//     - 挂 pl-fold-split；切页全程可见面板数 = 1、无相交
//   D 普通手机竖屏（390×844，无分栏类）
//     - 必须保留 3D 翻页（出现两页同显帧），防止「顺手把正常手机的动画也关了」
//
// 走真实环境默认路径：沙箱域 + 本地磁盘直出、不带任何显式分栏参数，
// 让 foldEnvDefault() 按方向 + 600px 短边护栏自行决定（与真机一致）。
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-no-overlap-1533.txt';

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

const st = () => {
  const ps = Array.from(document.querySelectorAll('.pl-panel'));
  const vis = ps.map((e, i) => {
    const cs = getComputedStyle(e);
    const b = e.getBoundingClientRect();
    return { i, op: Number(cs.opacity), rect: [b.left, b.top, b.right, b.bottom] };
  }).filter((x) => x.op > 0.01);
  let hits = 0;
  for (let a = 0; a < vis.length; a++) {
    for (let b2 = a + 1; b2 < vis.length; b2++) {
      const A = vis[a].rect, B = vis[b2].rect;
      const ox = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
      const oy = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
      if (ox > 4 && oy > 4) hits++;
    }
  }
  return {
    cls: document.documentElement.className,
    hasVsplit: document.documentElement.classList.contains('pl-fold-vsplit'),
    hasSplit: document.documentElement.classList.contains('pl-fold-split'),
    onPanes: ps.map((e, i) => (e.classList.contains('pl-pane-on') ? i : -1)).filter((i) => i >= 0),
    nVis: vis.length,
    hit: hits,
  };
};

const swipe = () => {
  const root = document.querySelector('.pl-view');
  const W = innerWidth, H = innerHeight, y = Math.round(H * 0.5);
  const mk = (x) => new Touch({ identifier: 1, target: root, clientX: x, clientY: y });
  const fire = (t, ts, ch) => root.dispatchEvent(new TouchEvent(t, {
    bubbles: true, cancelable: true, touches: ts, targetTouches: ts, changedTouches: ch,
  }));
  const a = mk(Math.round(W * 0.85)), c = mk(Math.round(W * 0.15));
  fire('touchstart', [a], [a]); fire('touchmove', [c], [c]); fire('touchend', [], [c]);
};

const cases = [
  { label: '外屏横放', w: 678, h: 466, want: 'none' },
  { label: '矮横屏', w: 844, h: 390, want: 'none' },
  { label: '展开横屏分栏', w: 951, h: 669, want: 'vsplit' },
  { label: '展开竖屏分栏', w: 669, h: 951, want: 'split' },
  { label: '普通手机竖屏', w: 390, h: 844, want: 'none', keepFlip: true },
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
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay');
    if (ov) ov.style.display = 'none';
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
  await page.waitForTimeout(400);

  const checks = [];
  const ck = (n, ok, d) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${n}${d ? '(' + d + ')' : ''}`); if (!ok) fails++; };

  const s0 = await page.evaluate(st);
  const splitOk = c.want === 'vsplit' ? (s0.hasVsplit && !s0.hasSplit)
    : c.want === 'split' ? (s0.hasSplit && !s0.hasVsplit)
      : (!s0.hasVsplit && !s0.hasSplit);
  ck('分屏形态正确', splitOk, `期望=${c.want} cls=${s0.cls}`);

  // 采样整个切页过程（0..600ms，覆盖 480ms 过渡 + 500ms 清理窗口）
  await page.evaluate(swipe);
  let overlapFrames = 0, maxN = 0, samples = 0;
  for (let t = 0; t < 24; t++) {
    await page.waitForTimeout(25);
    const s = await page.evaluate(st);
    samples++;
    if (s.hit > 0) overlapFrames++;
    if (s.nVis > maxN) maxN = s.nVis;
  }
  const s1 = await page.evaluate(st);

  if (c.keepFlip) {
    ck('普通手机保留翻页动画', overlapFrames > 0, `同显帧=${overlapFrames}/${samples}`);
    ck('收敛后仅 1 页', s1.nVis === 1, `nVis=${s1.nVis}`);
  } else if (c.want === 'vsplit') {
    ck('并排不相交', overlapFrames === 0, `重叠帧=${overlapFrames}/${samples}`);
    ck('两页并排(封面+当前页)', s1.nVis === 2 && s1.onPanes[0] === 0, `nVis=${s1.nVis} on=[${s1.onPanes.join(',')}]`);
  } else {
    ck('切页全程无重叠', overlapFrames === 0, `重叠帧=${overlapFrames}/${samples}`);
    ck('任一时刻仅 1 页可见', maxN === 1, `最多可见=${maxN}`);
    ck('收敛后仅 1 页', s1.nVis === 1, `nVis=${s1.nVis}`);
  }
  ck('pl-pane-on 与可见页一致', s1.onPanes.length === (c.want === 'vsplit' ? 2 : 1),
    `on=[${s1.onPanes.join(',')}]`);

  const line = `[${c.label}] ${c.w}x${c.h} cls="${s1.cls}" on=[${s1.onPanes.join(',')}] `
    + `| 重叠帧=${overlapFrames}/${samples} 最多可见=${maxN} | ${checks.join(' | ')} | errs=${JSON.stringify(errs.slice(0, 2))}`;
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
