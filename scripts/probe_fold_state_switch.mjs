// 分栏状态切换残留探针（1532）
// 用户反馈：「从展开横屏极简播放页+（电台信息或相似电台），切换到其它状态
//   （展开竖屏、外屏横屏），页面内容出现重叠，没有清晰准确切换正确的显示状态。」
//
// 待验假设：左右分栏 pl-fold-vsplit 下 setPane() 会把 pl-pane-on 同时挂在
//   封面(0) 与当前右屏页(1/2) 上（`i === state.pane || (vs && i === 0)`）。
//   状态跃变退出分栏时若没有重跑 setPane，封面的 pl-pane-on 不会被摘掉，
//   于是「封面 + 右屏页」两页同时 opacity:1 → 内容重叠。
//
// 覆盖切换路径：
//   951×669 展开横屏分栏(pane=1/2) → 669×951 展开竖屏
//   951×669 展开横屏分栏(pane=2)   → 678×466 外屏横屏（短边 <600 单栏）
//   951×669 展开横屏分栏(pane=2)   → 466×678 折叠外屏竖屏
//   往返：横→竖→横
// 判据：任一非分栏状态下，.pl-pane-on 必须恰好 1 个且 index===state.pane；
//   三个 .pl-panel 的 rect 不得出现「不同 index 但都可见且相交」。
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
// 走真实环境默认路径：沙箱域 + 本地磁盘直出，**不带任何显式分栏参数**。
// 这样 foldEnvDefault() 才会按方向 + 600px 短边护栏自行决定挂哪个分栏类，
// 与用户真机路径一致（显式 ?plvfold= 会绕过护栏，测出来的不是用户场景）。
const SANDBOX = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-state-switch-1532.txt';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

const browser = await chromium.launch();
const lines = [];
let fails = 0;

/** 让请求走本地 www/，但 hostname 保持 dev 沙箱域（触发环境默认） */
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
    } else {
      await route.abort();   // 外部请求一律阻断，避免网络等待
    }
  });
};

const snap = () => {
  const ps = Array.from(document.querySelectorAll('.pl-panel'));
  const vis = ps.map((p, i) => {
    const cs = getComputedStyle(p);
    const r = p.getBoundingClientRect();
    return {
      i,
      on: p.classList.contains('pl-pane-on'),
      op: Number(cs.opacity),
      inert: p.hasAttribute('inert'),
      aria: p.getAttribute('aria-hidden'),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
      vis: cs.opacity !== '0' && cs.display !== 'none' && cs.visibility !== 'hidden',
    };
  });
  const rootCS = getComputedStyle(document.documentElement);
  return {
    W: innerWidth, H: innerHeight,
    portrait: matchMedia('(orientation: portrait)').matches,
    cls: document.documentElement.className,
    hasVsplit: document.documentElement.classList.contains('pl-fold-vsplit'),
    hasSplit: document.documentElement.classList.contains('pl-fold-split'),
    fx: rootCS.getPropertyValue('--pl-fold-x').trim(),
    fy: rootCS.getPropertyValue('--pl-fold-y').trim(),
    onPanes: vis.filter((v) => v.on).map((v) => v.i),
    visPanes: vis.filter((v) => v.vis).map((v) => v.i),
    panels: vis,
    flips: ps.map((p, i) => ['pl-flip-leave-l', 'pl-flip-leave-r', 'pl-flip-enter-l', 'pl-flip-enter-r']
      .filter((c) => p.classList.contains(c)).map((c) => `${i}:${c}`)).flat(),
  };
};

const overlapOf = (s) => {
  // 只有「可见且不同 index」的面板相交才算重叠
  const vis = s.panels.filter((p) => p.vis);
  const pairs = [];
  for (let a = 0; a < vis.length; a++) {
    for (let b = a + 1; b < vis.length; b++) {
      const A = vis[a].rect, B = vis[b].rect;
      const ox = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
      const oy = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
      if (ox > 4 && oy > 4) pairs.push(`${vis[a].i}x${vis[b].i}(${ox}x${oy})`);
    }
  }
  return pairs;
};

const prep = async (page, w, h) => {
  await page.setViewportSize({ width: w, height: h });
  await routeToDisk(page);
  await page.goto(SANDBOX, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1100);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay');
    if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) {}
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach((a) => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(180);
};

const cases = [
  {
    name: '横屏分栏(简介)→展开竖屏',
    from: [951, 669], to: [669, 951], paneFirst: 1,
  },
  {
    name: '横屏分栏(相似)→展开竖屏',
    from: [951, 669], to: [669, 951], paneFirst: 2,
  },
  {
    name: '横屏分栏(相似)→外屏横屏678x466',
    from: [951, 669], to: [678, 466], paneFirst: 2,
  },
  {
    name: '横屏分栏(相似)→折叠外屏竖屏466x678',
    from: [951, 669], to: [466, 678], paneFirst: 2,
  },
  {
    name: '往返 横屏分栏→竖屏→回横屏',
    from: [951, 669], to: [669, 951], paneFirst: 1, roundTrip: true,
  },
  // 反向：竖屏（上下分栏）→ 展开横屏（左右分栏），封面页必须被归一为「简介」，
  // 否则右屏简介/相似都不挂 pl-pane-on → 右屏空白（1530 修的老问题，防回归）。
  {
    name: '展开竖屏(封面)→展开横屏分栏',
    from: [669, 951], to: [951, 669], paneFirst: 0, expectBack: '0,1',
  },
  // 外屏竖屏单栏 → 展开横屏分栏
  {
    name: '外屏竖屏466x678(封面)→展开横屏分栏',
    from: [466, 678], to: [951, 669], paneFirst: 0, expectBack: '0,1',
  },
];

for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: c.from[0], height: c.from[1] }, deviceScaleFactor: 3, hasTouch: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  const checks = [];
  const ck = (n, ok, d) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${n}${d ? '(' + d + ')' : ''}`); if (!ok) fails++; };

  await prep(page, c.from[0], c.from[1]);

  // 切到目标右屏页（1 简介 / 2 相似）
  if (c.paneFirst === 2) {
    await page.evaluate(() => { const b = document.getElementById('plDotNext'); if (b) b.click(); });
    await page.waitForTimeout(300);
  }
  const s0 = await page.evaluate(snap);
  const startOk = c.paneFirst === 0
    ? s0.onPanes.length === 1 && s0.onPanes[0] === 0
    : (s0.hasVsplit && s0.onPanes.join(',') === `0,${c.paneFirst}`);
  ck('起始状态正确', startOk, `cls=${s0.cls} on=[${s0.onPanes.join(',')}]`);

  // 状态跃变
  await page.setViewportSize({ width: c.to[0], height: c.to[1] });
  await page.waitForTimeout(900);
  const s1 = await page.evaluate(snap);
  const ov1 = overlapOf(s1);

  // 真实环境默认下：左右分栏只可能出现在「横屏 + 短边≥600」。
  // 竖屏 669×951 → 上下分栏(hasSplit)；短边<600 的 678×466 / 466×678 → 两者都不挂。
  const shortSide = Math.min(c.to[0], c.to[1]);
  const expectVsplit = !s1.portrait && shortSide >= 600;
  ck('左右分栏状态正确', s1.hasVsplit === expectVsplit,
    `hasVsplit=${s1.hasVsplit} 期望=${expectVsplit} portrait=${s1.portrait} short=${shortSide} cls=${s1.cls}`);
  ck('两分栏类互斥', !(s1.hasVsplit && s1.hasSplit), `vsplit=${s1.hasVsplit} split=${s1.hasSplit}`);
  if (expectVsplit) {
    // 分栏下：左屏封面 + 右屏当前页，恰好 2 个 pl-pane-on，且封面必须在其中
    ck('分栏=封面+当前页', s1.onPanes.length === 2 && s1.onPanes[0] === 0,
      `on=[${s1.onPanes.join(',')}]`);
    // 封面在左屏、右屏页在右屏：两者横向不相交
    ck('左右屏不重叠', overlapOf(s1).length === 0, overlapOf(s1).join(',') || 'none');
    if (c.expectBack) ck('右屏落到简介页', s1.onPanes[1] === 1, `on=[${s1.onPanes.join(',')}]`);
  } else {
    ck('pl-pane-on 恰好 1 个', s1.onPanes.length === 1, `on=[${s1.onPanes.join(',')}]`);
    ck('可见面板不重叠', overlapOf(s1).length === 0, overlapOf(s1).join(',') || 'none');
    ck('可见面板数量为 1', s1.visPanes.length === 1, `vis=[${s1.visPanes.join(',')}]`);
  }
  ck('无 3D 翻面类残留', s1.flips.length === 0, s1.flips.join(',') || 'none');
  const badA11y = s1.panels.filter((p) => p.on && p.inert).map((p) => p.i);
  ck('当前页未 inert', badA11y.length === 0, badA11y.join(',') || 'none');

  let roundInfo = '';
  if (c.roundTrip) {
    await page.setViewportSize({ width: c.from[0], height: c.from[1] });
    await page.waitForTimeout(900);
    const s2 = await page.evaluate(snap);
    ck('回横屏恢复分栏两页', s2.hasVsplit && s2.onPanes.join(',') === '0,1', `on=[${s2.onPanes.join(',')}] cls=${s2.cls}`);
    ck('回横屏不重叠', overlapOf(s2).length === 0, overlapOf(s2).join(',') || 'none');
    roundInfo = ` | 回横屏 on=[${s2.onPanes.join(',')}]`;
  }

  const line = `[${c.name}] ${c.from.join('x')}→${c.to.join('x')} `
    + `| 起始 on=[${s0.onPanes.join(',')}] → 目标 on=[${s1.onPanes.join(',')}] vis=[${s1.visPanes.join(',')}] `
    + `cls=${s1.cls} | ${checks.join(' | ')}${roundInfo} | errs=${JSON.stringify(errs.slice(0, 2))}`;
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
