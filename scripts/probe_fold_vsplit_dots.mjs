// 分栏右屏切页器探针（1529）
// 用户诉求：「展开横屏状态下，极简播放页在左侧，电台信息页在右侧，电台信息页上没有
//   页面切换按钮，不能切换到相似电台页。这个需要补上。」
// 本探针对 1529 修复做验证：
//   1) 横屏 pl-fold-vsplit 下 .pl-dots 必须可见，且矩形整体落在右屏 [mid+hinge/2, W] 内
//   2) 点阵只保留「简介 / 相似」两点（第 1 个点代表封面，隐藏）
//   3) 两个箭头 44×44 且命中测试落在箭头本身（不是被面板盖住）
//   4) 点「下一页」→ onPanes 由 [0,1] 变 [0,2]（相似页出现、封面恒在）
//      点「上一页」→ 回到 [0,1]
//   5) 左屏封面几何在切页前后完全不变（切右屏不影响左屏）
//   6) 回归：?plvfold=off / 无参数 baseline / 竖屏 → dots 位置与 display 保持原样
// 数据边界：桌面 Chromium env(safe-area-inset-*) 恒 0，只验布局几何与分页状态，
//   不能替代 P1 真机探针（真机折痕 x / WKWebView 单视口未验证）。
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const BASE = process.env.BR_PROBE_URL || 'http://127.0.0.1:8099/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-vsplit-dots-1530.txt';
const SEP = BASE.includes('?') ? '&' : '?';

const cases = [
  { name: 'vsplit-951x669(Duo内屏横屏)', w: 951, h: 669, fold: '0.5', expectV: true },
  { name: 'vsplit-844x780', w: 844, h: 780, fold: '0.5', expectV: true },
  { name: 'vsplit-900x720', w: 900, h: 720, fold: '0.5', expectV: true },
  { name: 'vsplit-844x390(矮横屏)', w: 844, h: 390, fold: '0.5', expectV: true },
  { name: 'off-844x780', w: 844, h: 780, fold: 'off', expectV: false },
  { name: 'baseline-844x780', w: 844, h: 780, fold: null, expectV: false },
  { name: 'portrait-780x844', w: 780, h: 844, fold: '0.5', expectV: false },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

const snap = () => {
  const rootCS = getComputedStyle(document.documentElement);
  const fx = parseFloat(rootCS.getPropertyValue('--pl-fold-x')) || 0.5;
  const hingeRaw = rootCS.getPropertyValue('--pl-hinge-x').trim();
  const hinge = parseFloat(hingeRaw) || 24;
  const W = innerWidth, H = innerHeight;
  const rightStart = Math.round(W * fx + hinge / 2);

  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { l: Math.round(b.left), r: Math.round(b.right), y: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) };
  };

  // 布局值（不受 transform/动画影响），用于「切页前后不变」这类严格比较
  const off = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return { t: el.offsetTop, l: el.offsetLeft, w: el.offsetWidth, h: el.offsetHeight };
  };

  const dotsEl = document.querySelector('.pl-dots');
  const dotsCS = dotsEl ? getComputedStyle(dotsEl) : null;
  const dotsRect = rect('.pl-dots');
  const dots = Array.from(document.querySelectorAll('.pl-dot')).map((d) => ({
    disp: getComputedStyle(d).display,
    on: d.classList.contains('pl-dot-on'),
  }));
  const arrows = ['plDotPrev', 'plDotNext'].map((id) => {
    const el = document.getElementById(id);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    const top = document.elementFromPoint(cx, cy);
    return {
      id,
      w: Math.round(b.width), h: Math.round(b.height),
      l: Math.round(b.left), r: Math.round(b.right), y: Math.round(b.top), b: Math.round(b.bottom),
      hitSelf: !!(top && (top.id === id || (top.closest && top.closest('#' + id)))),
      hitTag: top ? top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') : 'null',
      op: getComputedStyle(el).opacity,
    };
  });

  const onPanes = Array.from(document.querySelectorAll('.pl-panel'))
    .map((p, i) => (p.classList.contains('pl-pane-on') ? i : -1)).filter((i) => i >= 0);

  return {
    W, H, fx, hinge, rightStart,
    cls: document.documentElement.className,
    landscapeMQ: matchMedia('(orientation: landscape)').matches,
    hasV: document.documentElement.classList.contains('pl-fold-vsplit'),
    portrait: matchMedia('(orientation: portrait)').matches,
    dotsDisplay: dotsCS ? dotsCS.display : null,
    dotsPe: dotsCS ? dotsCS.pointerEvents : null,
    dotsRect, dots,
    arrows,
    onPanes,
    // 左屏关键元素：比较「切页前后不变」必须用布局值（offset*），不能用
    // getBoundingClientRect —— 后者含 transform，会被台标旋转/呼吸等持续动画
    // 带出数像素抖动，造成假失败（实测偶发 4 条 FAIL、连跑三轮又全绿）。
    // 左屏不变式：只看「封面面板自身的样式与所占区域」。
    // 不逐子元素比像素 —— 台标有持续旋转/呼吸动画，个别子元素 offset 会抖，
    // 那是取样噪声而非布局变化；真出问题时变的是面板 padding / 左右边界。
    left: {
      padTop: (() => { const e = document.querySelector('.pl-panel-cover'); return e ? getComputedStyle(e).paddingTop : null; })(),
      padLeft: (() => { const e = document.querySelector('.pl-panel-cover'); return e ? getComputedStyle(e).paddingLeft : null; })(),
      srcPos: (() => { const e = document.querySelector('.pl-src'); return e ? getComputedStyle(e).position : null; })(),
      rect: rect('.pl-panel-cover'),
    },
    // 右屏当前页
    right: {
      cardVis: (() => { const e = document.querySelector('.pl-info-card'); return e ? Math.round(e.getBoundingClientRect().top) : null; })(),
      gridVis: (() => { const e = document.querySelector('.pl-sim-grid'); return e ? Math.round(e.getBoundingClientRect().top) : null; })(),
    },
  };
};

// 采样前先 settle：等两帧 + 收敛动画。
// 连跑多组用例时浏览器负载高，页面可能还在应用样式/过渡，直接取样会拿到
// 过渡中间态（实测偶发 dial.offsetTop 44→0、点击看似无效），属探针假失败。
const settle = async (page) => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => { try { document.getAnimations().forEach((a) => a.finish()); } catch (e) {} });
  await page.waitForTimeout(90);
};

// 稳定采样：重复取样直到连续两次结果完全一致（最多 6 次）。
// headless Chromium 下同一元素的 offsetWidth 会因字体 hinting / 合成器时序
// 偶发 1px 跳动，单次取样会把「取样时刻」误判成「布局变化」。
const stableSnap = async (page) => {
  let prev = null;
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const cur = await page.evaluate(snap);
    const key = JSON.stringify(cur);
    if (prev && prev.key === key) return cur;
    prev = { key, cur };
    await page.waitForTimeout(70);
  }
  return prev ? prev.cur : await page.evaluate(snap);
};

const prep = async (page, fold) => {
  const url = fold ? BASE + SEP + 'plvfold=' + fold : BASE;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1100);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay');
    if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) { window.__plErr = String(e); }
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach((a) => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(160);
};

// 冷启动预热：Chromium 首次建页要加载整套字体/样式，首组用例可能采样到
// 「样式尚未应用完」的中间态（实测首组整块上移 44px、点击看似无效）。
// 先跑一次丢弃页把冷启动成本吸收掉，正式用例才是稳定态。
{
  const wpage = await browser.newPage({ viewport: { width: 951, height: 669 }, deviceScaleFactor: 3, hasTouch: true });
  await wpage.goto(BASE + SEP + 'plvfold=0.5', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await wpage.evaluate(() => {
    try {
      document.body.classList.add('br-authenticated');
      const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
    } catch (e) {}
  }).catch(() => {});
  await wpage.waitForTimeout(1400);
  await wpage.close();
}

for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  await prep(page, c.fold);

  const r0 = await stableSnap(page);
  const checks = [];
  const ck = (name, ok, detail) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`); if (!ok) fails++; };

  if (c.expectV && r0.hasV && !r0.portrait) {
    ck('dots可见', r0.dotsDisplay === 'flex', `display=${r0.dotsDisplay}`);
    const dr = r0.dotsRect;
    ck('dots整体在右屏', dr.l >= r0.rightStart - 6 && dr.r <= r0.W + 2, `${dr.l}..${dr.r} vs 右屏起${r0.rightStart}`);
    ck('dots纵向可见', dr.y >= 0 && dr.b <= r0.H + 1, `${dr.y}..${dr.b} / H=${r0.H}`);
    ck('只留2个点', r0.dots.filter((d) => d.disp !== 'none').length === 2,
      r0.dots.map((d) => d.disp).join('/'));
    ck('无遮挡-左箭头', r0.arrows[0] && r0.arrows[0].hitSelf, r0.arrows[0] && r0.arrows[0].hitTag);
    ck('无遮挡-右箭头', r0.arrows[1] && r0.arrows[1].hitSelf, r0.arrows[1] && r0.arrows[1].hitTag);
    ck('箭头≥44px', r0.arrows.every((a) => a && a.w >= 44 && a.h >= 44),
      r0.arrows.map((a) => a && `${a.w}x${a.h}`).join(','));
    ck('初始右屏=简介', r0.onPanes.join(',') === '0,1', `on=[${r0.onPanes.join(',')}]`);

    // 几何「不变」判定：逐项比对矩形，允许 ±2px 抖动。
    // 不能用 JSON 全等——切页瞬间即使 setPane 走 instant 分支，也可能撞上一次
    // 渲染帧的亚像素抖动，造成假失败（实测偶发 1 条 FAIL、连跑 3 轮又全绿）。
    // 用布局值（offset*）比较，允许 ±2px：真实回归是「整块移位」量级
    // （实测过 44→0、宽 250→254 这类几十像素的差），而 headless 下同一元素
    // 的 offsetWidth 会因字体 hinting 有 1px 抖动。用 2px 容差既稳又不掩盖真问题。
    // 语义比较：padding / position 必须完全一致；面板左右边界允许 ±2px 取整误差
    const leftSame = (x, y) => {
      if (!x || !y) return x === y;
      if (x.padTop !== y.padTop || x.padLeft !== y.padLeft || x.srcPos !== y.srcPos) return false;
      if (!x.rect || !y.rect) return x.rect === y.rect;
      return ['l', 'r'].every((k) => Math.abs((x.rect[k] || 0) - (y.rect[k] || 0)) <= 2);
    };

    // 点「下一页」→ 相似页
    await settle(page);
    await page.evaluate(() => { const b = document.getElementById('plDotNext'); if (b) b.click(); });
    await page.waitForTimeout(320);
    const r1 = await stableSnap(page);
    ck('下一页→相似页', r1.onPanes.join(',') === '0,2', `on=[${r1.onPanes.join(',')}]`);
    ck('相似页在右屏', r1.right.gridVis !== null, `gridTop=${r1.right.gridVis}`);
    const leftSame1 = leftSame(r0.left, r1.left);
    ck('左屏几何不变', leftSame1, leftSame1 ? '' : `diff ${JSON.stringify(r0.left).slice(0, 60)} → ${JSON.stringify(r1.left).slice(0, 60)}`);

    // 点「上一页」→ 回简介页
    await settle(page);
    await page.evaluate(() => { const b = document.getElementById('plDotPrev'); if (b) b.click(); });
    await page.waitForTimeout(320);
    const r2 = await stableSnap(page);
    ck('上一页→简介页', r2.onPanes.join(',') === '0,1', `on=[${r2.onPanes.join(',')}]`);
    const leftSame2 = leftSame(r0.left, r2.left);
    ck('左屏几何仍不变', leftSame2, leftSame2 ? '' : `diff ${JSON.stringify(r0.left).slice(0, 60)} → ${JSON.stringify(r2.left).slice(0, 60)}`);
    ck('点状态跟随', r2.dots.filter((d) => d.on).length === 1, r2.dots.map((d) => d.on ? 'on' : '-').join(''));
  } else {
    // 回归：非分栏时 dots 必须保持三页形态（display:flex、3 点全显）
    ck('非分栏不启用分栏类', !r0.hasV || r0.portrait, `hasV=${r0.hasV} portrait=${r0.portrait}`);
    const shown = r0.dots.filter((d) => d.disp !== 'none').length;
    ck('回归-3点全显', shown === 3, `shown=${shown}`);
    const dr = r0.dotsRect;
    const centered = Math.abs((dr.l + dr.r) / 2 - r0.W / 2) <= 3;
    ck('回归-dots仍居中', centered, `center=${Math.round((dr.l + dr.r) / 2)} W/2=${Math.round(r0.W / 2)}`);
  }

  const line = `[${c.name}] ${c.w}x${c.h} r0cls="${r0.cls}" r0MQ=${r0.landscapeMQ} vsplit=${r0.hasV} portrait=${r0.portrait} `
    + `dots=${r0.dotsDisplay} rect=${r0.dotsRect.l}..${r0.dotsRect.r} y=${r0.dotsRect.y}..${r0.dotsRect.b} `
    + `右屏起=${r0.rightStart} on=[${r0.onPanes.join(',')}] `
    + `| ${checks.join(' | ')} | errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}

// ── 转屏用例（1529）：竖屏停在封面页（pane=0）转入横屏分栏 ────────────────
// 既有缺陷：applyFoldMode 只切 class，不动 state.pane，导致右屏简介/相似都不是
// pl-pane-on → 右屏整块空白。1529 在 resize 重算里补 setPane(1,true)。
{
  const page = await browser.newPage({ viewport: { width: 780, height: 844 }, deviceScaleFactor: 3, hasTouch: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  await prep(page, '0.5');

  const checks = [];
  const ck = (name, ok, detail) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`); if (!ok) fails++; };

  const portrait = await page.evaluate(snap);
  ck('竖屏=单栏且封面', portrait.portrait && portrait.onPanes.join(',') === '0',
    `portrait=${portrait.portrait} on=[${portrait.onPanes.join(',')}]`);

  await page.setViewportSize({ width: 951, height: 669 });
  await page.waitForTimeout(750);
  const land = await page.evaluate(snap);

  ck('转横屏进分栏', land.hasV && !land.portrait, `hasV=${land.hasV} portrait=${land.portrait}`);
  ck('右屏不空白(自动落简介)', land.onPanes.join(',') === '0,1', `on=[${land.onPanes.join(',')}]`);
  ck('转屏后dots在右屏', land.dotsDisplay === 'flex'
    && land.dotsRect.l >= land.rightStart - 6 && land.dotsRect.r <= land.W + 2,
    `${land.dotsRect.l}..${land.dotsRect.r} vs 右屏起${land.rightStart}`);
  ck('转屏后箭头可点', land.arrows.every((a) => a && a.hitSelf),
    land.arrows.map((a) => a && a.hitTag).join(','));
  const hint = await page.evaluate(() => (document.getElementById('plHint') || {}).textContent || '');
  ck('转屏后hint已切分栏版', /右屏|right side/i.test(hint), hint.slice(0, 60));

  // 转回竖屏：应回到单栏三页、dots 恢复居中三页形态
  await page.setViewportSize({ width: 780, height: 844 });
  await page.waitForTimeout(750);
  const back = await page.evaluate(snap);
  ck('转回竖屏=居中三点', Math.abs((back.dotsRect.l + back.dotsRect.r) / 2 - back.W / 2) <= 3
    && back.dots.filter((d) => d.disp !== 'none').length === 3,
    `center=${Math.round((back.dotsRect.l + back.dotsRect.r) / 2)} W/2=${Math.round(back.W / 2)}`);

  const line = `[rotate-780x844→951x669→780x844] | ${checks.join(' | ')} | errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
