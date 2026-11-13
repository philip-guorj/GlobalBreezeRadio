// 1525 口径探针：横屏展开 → 左右分两屏（pl-fold-vsplit）；竖屏半开 → 上下分两屏（pl-fold-split）；
// 外屏（短边 < 600）一律单栏；并验证方向变化时重算。
// 用法：先起静态服务 `cd www && python3 -m http.server 8099`，再 `node scripts/probe_duo_orientation_1525.mjs`
// 环境默认用 file:// 模拟 Capacitor bundle（location.protocol === 'file:'），
// http://127.0.0.1:8099 代表生产/本地探针环境（默认关闭）。
// 数据边界：桌面 Chromium 的 env(safe-area-inset-*) 恒为 0，且没有真实折叠姿态 API；
//   本探针只验证「开关方向判定 + 重算 + CSS class 注入」，不能替代 P1 真机探针。
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'file://' + resolve(ROOT, 'www/index.html');
const LOCAL = 'http://127.0.0.1:8099/index.html';
const OUT = process.env.BR_PROBE_OUT || resolve(ROOT, 'docs/PROBE-duo-orientation-1525.txt');

// ws/wv：期望的 pl-fold-split（上下）/ pl-fold-vsplit（左右）class 状态
const cases = [
  { name: 'bundle-951x669(横屏→左右分栏)', url: FILE, w: 951, h: 669, ws: false, wv: true },
  { name: 'bundle-669x951(竖屏→上下分栏)', url: FILE, w: 669, h: 951, ws: true, wv: false },
  { name: 'bundle-466x678(外屏竖屏单栏)', url: FILE, w: 466, h: 678, ws: false, wv: false },
  { name: 'bundle-951x669(?pldevfold=off)', url: FILE + '?pldevfold=off', w: 951, h: 669, ws: false, wv: false },
  { name: 'bundle-669x951(?pldevfold=off)', url: FILE + '?pldevfold=off', w: 669, h: 951, ws: false, wv: false },
  { name: 'bundle-951x669(?plvfold=off显式关)', url: FILE + '?plvfold=off', w: 951, h: 669, ws: false, wv: false },
  { name: 'bundle-669x951(?plfold=0.5显式保留)', url: FILE + '?plfold=0.5', w: 669, h: 951, ws: true, wv: false },
  { name: 'http-951x669(非bundle默认关闭)', url: LOCAL, w: 951, h: 669, ws: false, wv: false },
  { name: 'bundle-844x390(矮横屏护栏否决)', url: FILE, w: 844, h: 390, ws: false, wv: false },
  { name: 'bundle-844x390(?plfoldmin=0放行→左右)', url: FILE + '?plfoldmin=0', w: 844, h: 390, ws: false, wv: true },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

async function readState(page) {
  return page.evaluate(() => {
    const d = document.documentElement;
    let ls = null;
    try {
      ls = { d: localStorage.getItem('pldevfold'), f: localStorage.getItem('plfold'), v: localStorage.getItem('plvfold') };
    } catch (e) { ls = { err: String(e).slice(0, 60) }; }
    return {
      proto: location.protocol,
      W: innerWidth, H: innerHeight,
      short: Math.min(innerWidth, innerHeight),
      orient: matchMedia('(orientation: landscape)').matches ? 'L' : 'P',
      split: d.classList.contains('pl-fold-split'),
      vsplit: d.classList.contains('pl-fold-vsplit'),
      foldY: d.style.getPropertyValue('--pl-fold-y') || null,
      foldX: d.style.getPropertyValue('--pl-fold-x') || null,
      ls,
    };
  });
}

function fmt(tag, name, r, extra) {
  return `${tag} ${name} | proto=${r.proto} ${r.W}x${r.H} short=${r.short} orient=${r.orient} `
    + `| split(上下)=${r.split} vsplit(左右)=${r.vsplit} foldY=${r.foldY || '-'} foldX=${r.foldX || '-'} `
    + `| ls=${JSON.stringify(r.ls)} ${extra || ''}`;
}

async function newCtx(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => {
    const s = String(e);
    if (!s.includes('ServiceWorkerRegistration')) errs.push(s.slice(0, 100));
  });
  return { ctx, page, errs };
}

async function openPureListen(page) {
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay');
    if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, {
        isVip: () => true, showVipPrompt: () => {},
      });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) { window.__plErr = String(e); }
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach(a => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(200);
}

for (const c of cases) {
  const { ctx, page, errs } = await newCtx(c.w, c.h);
  await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(500);
  await openPureListen(page);
  const r = await readState(page);
  const ok = (r.split === c.ws) && (r.vsplit === c.wv);
  if (!ok) fails++;
  const line = fmt(ok ? 'PASS' : 'FAIL', c.name, r, `| want(split/vsplit)=${c.ws}/${c.wv} errs=${JSON.stringify(errs.slice(0, 2))}`);
  lines.push(line); console.log(line);
  await ctx.close();
}

// 方向重算：同一页面 横屏 -> 竖屏 -> 横屏，class 必须随之切换
{
  const { ctx, page, errs } = await newCtx(951, 669);
  await page.goto(FILE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(500);
  await openPureListen(page);
  const seq = [];
  seq.push(['横屏初始', await readState(page)]);
  await page.setViewportSize({ width: 669, height: 951 });
  await page.waitForTimeout(450);
  seq.push(['转竖屏', await readState(page)]);
  await page.setViewportSize({ width: 951, height: 669 });
  await page.waitForTimeout(450);
  seq.push(['转回横屏', await readState(page)]);
  const want = [{ s: false, v: true }, { s: true, v: false }, { s: false, v: true }];
  let ok = true;
  seq.forEach((s, i) => { if (s[1].split !== want[i].s || s[1].vsplit !== want[i].v) ok = false; });
  if (!ok) fails++;
  seq.forEach((s, i) => {
    const line = fmt(i === 0 ? (ok ? 'PASS' : 'FAIL') : '    ', `方向重算-${s[0]}`, s[1], `| wantSplit=${want[i].s} wantVsplit=${want[i].v}`);
    lines.push(line); console.log(line);
  });
  const line = `${ok ? 'PASS' : 'FAIL'} 方向重算总判据 | errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line); console.log(line);
  await ctx.close();
}

await browser.close();
lines.push(`TOTAL=${cases.length + 1} FAILS=${fails}`);
lines.push('PROBE_DONE');
console.log(`TOTAL=${cases.length + 1} FAILS=${fails}`);
console.log('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n');
