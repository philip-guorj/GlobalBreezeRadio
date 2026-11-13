// 折叠屏半开竖屏 · 左右分栏实验版几何探针（1510 / 7.1.57，只读诊断）
// 用法：先起静态服务 `cd www && python3 -m http.server 8099`，再 `node scripts/probe_fold_vsplit.mjs`
// 判据（半开双屏成角度，折痕近似在视口竖直中线 W*foldX）：
//   左屏 = [0, W*foldX - hinge/2]：完整极简封面（台标/台名/切台源/播放键）全部落在此区
//   右屏 = [W*foldX + hinge/2, W]：电台简介（信息页）/ 相似电台卡片（相似页）全部落在此区
//   两页必须同时可见且都可交互：cover 与当前右屏页都有 .pl-pane-on、都无 inert、opacity=1
//   横滑切页：右屏在 1(简介) ↔ 2(相似) 间循环，左屏封面恒定不变
//   内容不裁切：元素底边 <= H；超出时靠 overflow-y:auto 滚动（scrollHeight>clientHeight）
// 数据边界：桌面 Chromium 的 env(safe-area-inset-*) 恒为 0；本探针只验证 CSS 布局几何与
//   JS 分页状态，不能替代 P1 真机探针（真机折痕 x / WKWebView 是否单视口 / br-native-shell 均未知）。
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const BASE = process.env.BR_PROBE_URL || 'http://127.0.0.1:8099/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-vsplit-1525.txt';
const ONLY = process.env.BR_PROBE_ONLY || '';
const SEP = BASE.includes('?') ? '&' : '?';
const cases = [
  { name: 'vsplit-844x780', w: 844, h: 780, fold: '0.5', swipe: true },
  { name: 'vsplit-900x720', w: 900, h: 720, fold: '0.5', swipe: true },
  { name: 'vsplit-844x780-fold045', w: 844, h: 780, fold: '0.45', swipe: false },
  { name: 'vsplit-951x669(PhilipDuo横屏实测)', w: 951, h: 669, fold: '0.5', swipe: true },
  { name: 'vsplit-844x390(矮横屏)', w: 844, h: 390, fold: '0.5', swipe: false },
  { name: 'off-844x780(?plvfold=off)', w: 844, h: 780, fold: 'off', swipe: false },
  { name: 'baseline-844x780(no-vfold)', w: 844, h: 780, fold: null, swipe: false },
  { name: 'portrait-780x844(竖屏不分栏)', w: 780, h: 844, fold: '0.5', swipe: false },
].filter(c => !ONLY || c.name.includes(ONLY));

const browser = await chromium.launch();
const lines = [];

async function snapshot(page) {
  return page.evaluate(() => {
    const rootCS = getComputedStyle(document.documentElement);
    const fx = parseFloat(rootCS.getPropertyValue('--pl-fold-x')) || 0.5;
    const W = innerWidth, H = innerHeight, mid = Math.round(W * fx);
    const R = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { l: Math.round(b.left), r: Math.round(b.right),
               y: Math.round(b.y), b: Math.round(b.bottom) };
    };
    const pane = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { on: el.classList.contains('pl-pane-on'), inert: el.hasAttribute('inert'),
               op: cs.opacity, pe: cs.pointerEvents, l: Math.round(el.getBoundingClientRect().left),
               r: Math.round(el.getBoundingClientRect().right) };
    };
    const scr = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return { oy: getComputedStyle(el).overflowY, s: el.scrollHeight, c: el.clientHeight };
    };
    const cover = pane('.pl-panel-cover'), info = pane('.pl-panel-info'), sim = pane('.pl-panel-similar');
    const onPanes = Array.from(document.querySelectorAll('.pl-panel'))
      .map((p, i) => p.classList.contains('pl-pane-on') ? i : -1).filter(i => i >= 0);
    const inLeft = a => a ? (a.r <= mid + 6 ? 'YES' : 'NO') : 'n/a';
    const inRight = a => a ? (a.l >= mid - 6 && a.r <= W + 1 ? 'YES' : 'NO') : 'n/a';
    const visible = a => a ? (a.y >= 0 && a.b <= H + 1 ? 'ok' : 'CLIPPED') : 'n/a';
    const overlap = (a, b) => a && b
      ? Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y)) : null;

    const dial = R('.pl-dial'), name = R('.pl-name'), src = R('.pl-src'),
          ctrls = R('.pl-ctrls'), play = R('.pl-play'), hint = R('.pl-hint');
    const card = R('.pl-info-card'), ai = R('.pl-info-ai'),
          grid = R('.pl-sim-grid'), reason = R('.pl-sim-reason'),
          infoTitle = R('#plInfoTitle'), simTitle = R('#plSimTitle');

    return {
      W, H, mid,
      hasV: document.documentElement.classList.contains('pl-fold-vsplit'),
      portrait: matchMedia('(orientation: portrait)').matches,
      foldX: rootCS.getPropertyValue('--pl-fold-x').trim(),
      hingeX: rootCS.getPropertyValue('--pl-hinge-x').trim(),
      onPanes,
      cover, info, sim,
      srcPos: getComputedStyle(document.querySelector('.pl-src')).position,
      left: { dial: inLeft(dial), name: inLeft(name), src: inLeft(src),
              ctrls: inLeft(ctrls), play: inLeft(play), playVis: visible(play) },
      right: { card: inRight(card), ai: inRight(ai), cardVis: visible(card),
               grid: inRight(grid), reason: inRight(reason), gridVis: visible(grid),
               title: inRight(infoTitle) },
      scroll: { card: scr('.pl-info-card'), grid: scr('.pl-sim-grid') },
      footer: { ctrlsOverHint: overlap(ctrls, hint) },
      raw: { dial, name, src, ctrls, hint, card, grid, reason },
      dotsDisplay: getComputedStyle(document.querySelector('.pl-dots')).display,
    };
  });
}

function fmt(r, tag) {
  const cv = r.cover, iv = r.info, sv = r.sim;
  return `[${tag}] on=[${r.onPanes.join(',')}] cover(on=${cv.on} inert=${cv.inert} op=${cv.op} ${cv.l}..${cv.r}) `
    + `info(on=${iv.on} inert=${iv.inert} op=${iv.op} ${iv.l}..${iv.r}) `
    + `sim(on=${sv.on} inert=${sv.inert} op=${sv.op} ${sv.l}..${sv.r}) `
    + `| [左屏] dial=${r.left.dial} name=${r.left.name} src=${r.left.src} ctrls=${r.left.ctrls} play=${r.left.play}/${r.left.playVis} `
    + `| [右屏] card=${r.right.card} ai=${r.right.ai} cardVis=${r.right.cardVis} grid=${r.right.grid} gridVis=${r.right.gridVis} `
    + `scroll(card)=${r.scroll.card.s}/${r.scroll.card.c} scroll(grid)=${r.scroll.grid.s}/${r.scroll.grid.c} `
    + `| ctrls/hint=${r.footer.ctrlsOverHint} `
    + `rect(ctrls=${r.raw.ctrls.y}..${r.raw.ctrls.b} hint=${r.raw.hint.y}..${r.raw.hint.b})`;
}

// 模拟一次真实横滑（走 pure-listen.js 的 touchstart/touchmove/touchend 手势链）
async function swipeLeft(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.pl-view');
    if (!root) return 'no-root';
    const W = innerWidth, H = innerHeight, y = Math.round(H * 0.5);
    const x0 = Math.round(W * 0.85), x1 = Math.round(W * 0.15);
    const mk = x => new Touch({ identifier: 1, target: root, clientX: x, clientY: y });
    const fire = (type, touches, changed) => root.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches: changed,
    }));
    const t0 = mk(x0), tm = mk(Math.round((x0 + x1) / 2)), t1 = mk(x1);
    fire('touchstart', [t0], [t0]);
    fire('touchmove', [tm], [tm]);
    fire('touchend', [], [t1]);
    return 'sent';
  });
}

for (const c of cases) {
  const page = await browser.newPage({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true,
  });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 140)));

  const url = c.fold ? BASE + SEP + 'plvfold=' + c.fold : BASE;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1100);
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
  await page.waitForTimeout(550);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach(a => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(150);

  const r0 = await snapshot(page);
  let line = `${c.name} ${c.w}x${c.h} mid=${r0.mid} | vsplit=${r0.hasV} portrait=${r0.portrait} `
    + `foldX=${r0.foldX || '-'} hingeX=${r0.hingeX || '-'} srcPos=${r0.srcPos} dots=${r0.dotsDisplay} `
    + fmt(r0, '初始');

  if (c.swipe && r0.hasV && r0.portrait) {
    let by = await swipeLeft(page);
    await page.waitForTimeout(250);
    let r1 = await snapshot(page);
    if (r1.onPanes.join(',') === r0.onPanes.join(',')) {
      // 兜底：TouchEvent 构造在个别 Chromium 版本不可用 → 走页脚箭头（同一 setPane 链路）
      await page.evaluate(() => { const b = document.getElementById('plDotNext'); if (b) b.click(); });
      await page.waitForTimeout(250);
      r1 = await snapshot(page);
      by = 'dotNext-fallback';
    }
    line += ` | 滑动1(${by}) ${fmt(r1, '切页后')}`;
    await swipeLeft(page);
    await page.waitForTimeout(250);
    const r2 = await snapshot(page);
    line += ` | 滑动2 ${fmt(r2, '再切回')}`;
  }
  line += ` | errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}
await browser.close();
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log('PROBE_DONE -> ' + OUT);
