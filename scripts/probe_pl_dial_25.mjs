// 1557 / 7.1.104 · 极简播放页图标相对锚定探针（只读几何验证）
// 用法：node scripts/probe_pl_dial_25.mjs
// 自带静态服务，不依赖外部端口；不修改 www/ 任何文件（分栏 class 只在页面内注入）。
//
// 判据（用户拍板口径：表盘中心落在页面上部 1/4）：
//   1. .pl-dial 中心 / innerHeight == 25%（矮横屏 844x390 因保留 flex 居中，允许 24~28%）
//   2. .pl-hero 的 margin-top 由 25dvh 公式算出（不再是固定 52px / 0）
//   3. 表盘未被顶部裁切、台名与播放键都在视口内
//   4. .pl-ctrls 与 .pl-dots / .pl-hint 重叠为 0
//   5. 无 JS 报错
// 数据边界：桌面 Chromium 的 env(safe-area-inset-*) 恒为 0；分栏形态由注入
//   html.pl-fold-vsplit / pl-fold-split 模拟 CSS（本地 http 不触发原生壳环境默认），
//   不等同真机姿态判定；真机 safe-area / 刘海视觉另需 P1 探针。
import http from 'node:http';
import { readFile, writeFileSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = resolve(ROOT, 'www');
const OUT = resolve(ROOT, 'docs/PROBE-pl-dial-25-1557.txt');
const PORT = Number(process.env.BR_PROBE_PORT || 8137);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const f = resolve(WWW, '.' + (p === '/' ? '/index.html' : p));
  if (!f.startsWith(WWW)) { res.writeHead(403).end(); return; }
  readFile(f, (err, buf) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const cases = [
  { name: '手机竖 390x844', w: 390, h: 844, cls: '', tol: 0.6 },
  { name: '手机竖 430x932', w: 430, h: 932, cls: '', tol: 0.6 },
  { name: 'iPad 竖 1032x1376', w: 1032, h: 1376, cls: 'pl-fold-vsplit', tol: 0.6 },
  { name: 'iPad 横 1376x1032', w: 1376, h: 1032, cls: 'pl-fold-vsplit', tol: 0.6 },
  { name: '折叠内屏竖 691x763', w: 691, h: 763, cls: 'pl-fold-split', tol: 0.6 },
  { name: '矮横屏 844x390(flex居中兜底)', w: 844, h: 390, cls: '', tol: 2.2, expect: 26.7 },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

for (const c of cases) {
  const ctx = await browser.newContext({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 1,
    hasTouch: true, serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 120)));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1000);
  await page.evaluate((cls) => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay');
    if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, {
        isVip: () => true, showVipPrompt: () => {},
      });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) { window.__plErr = String(e); }
    if (cls) document.documentElement.classList.add(cls);
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
  }, c.cls);
  await page.waitForTimeout(900);
  const r = await page.evaluate(() => {
    // 结束粘性换台动画，避免采到 transform 中间态（曾导致 -260px 假读数）
    try { document.getAnimations().forEach(a => a.finish()); } catch (e) {}
    const R = sel => { const e = document.querySelector(sel); if (!e) return null;
      const b = e.getBoundingClientRect();
      return { y: Math.round(b.y), b: Math.round(b.bottom), h: Math.round(b.height),
               w: Math.round(b.width), cy: Math.round(b.y + b.height / 2) }; };
    const cs = (s, p) => { const e = document.querySelector(s); return e ? getComputedStyle(e)[p] : '-'; };
    const d = R('.pl-dial');
    return {
      W: innerWidth, H: innerHeight, dial: d,
      cyPct: d ? +(d.cy / innerHeight * 100).toFixed(1) : null,
      name: R('.pl-name'), ctrls: R('.pl-ctrls'), play: R('.pl-play'),
      dots: R('.pl-dots'), hint: R('.pl-hint'),
      heroMt: cs('.pl-hero', 'marginTop'), panelPt: cs('.pl-panel-cover', 'paddingTop'),
      dialW: cs('.pl-dial', 'width'),
      html: document.documentElement.className,
    };
  });
  const ovDots = r.dots && r.ctrls ? Math.max(0, r.ctrls.b - r.dots.y) : 0;
  const ovHint = r.hint && r.ctrls ? Math.max(0, r.ctrls.b - r.hint.y) : 0;
  const want = c.expect || 25;
  const checks = [
    ['图标中心锚定', Math.abs(r.cyPct - want) <= c.tol, `${r.cyPct}% (期望 ${want}±${c.tol})`],
    ['表盘未被裁', r.dial && r.dial.y >= 0 && r.dial.b <= r.H, `dial=${r.dial && r.dial.y}..${r.dial && r.dial.b}`],
    ['台名在视口内', r.name && r.name.b <= r.H, `name=${r.name && r.name.y}..${r.name && r.name.b}`],
    ['播放键在视口内', r.play && r.play.b <= r.H, `play=${r.play && r.play.y}..${r.play && r.play.b}`],
    ['控制区不压页脚', ovDots === 0 && ovHint === 0, `重叠 dots=${ovDots} hint=${ovHint}`],
    ['hero 用相对公式', r.heroMt !== '52px' && r.heroMt !== '0px', `marginTop=${r.heroMt}`],
    ['无 JS 报错', errs.length === 0, `errs=${errs.length}`],
  ];
  const bad = checks.filter(x => !x[1]);
  fails += bad.length;
  const line = `${c.name.padEnd(30)} ${(c.cls || '单栏').padEnd(15)} ${bad.length ? 'FAIL' : 'PASS'} `
    + `| 中心=${r.cyPct}% dial=${r.dial && r.dial.w}x${r.dial && r.dial.h} heroMt=${r.heroMt} coverPt=${r.panelPt} `
    + `| ctrls=${r.ctrls && r.ctrls.y}..${r.ctrls && r.ctrls.b} dotsY=${r.dots && r.dots.y} `
    + (bad.length ? '| ' + bad.map(x => `${x[0]}(${x[2]})`).join('; ') : '');
  lines.push(line);
  console.log(line);
  await ctx.close();
}
await browser.close();
server.close();
lines.push(`\nFAILS=${fails} / cases=${cases.length}`);
lines.push('数据边界：分栏 class 为页面内注入（本地 http 无原生壳环境默认）；env(safe-area-inset-*) 在桌面 Chromium 恒为 0。');
writeFileSync(OUT, lines.join('\n') + '\n');
console.log(`\nFAILS=${fails}  OUT=${OUT}`);
if (fails) process.exitCode = 1;
