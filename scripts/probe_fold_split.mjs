// 折叠屏半开横屏 · 上下分栏实验版几何探针（1509 / 7.1.56，只读诊断）
// 用法：先起静态服务 `cd www && python3 -m http.server 8099`，再 `node scripts/probe_fold_split.mjs`
// 判据（半开双屏成角度，折痕近似在视口水平中线 H/2）：
//   上半屏 = [0, H/2]：封面页 .pl-hero（图标+台名）应完整落在此区
//   下半屏 = [H/2, H]：封面控制区 / 信息卡（含 AI 简介）/ 相似卡片应完整落在此区
//   内容不裁切：元素底边 <= H 且 top >= 0；超出时靠 overflow-y:auto 滚动（scrollHeight>clientHeight）
// 数据边界：桌面 Chromium 的 env(safe-area-inset-*) 恒为 0；本探针验证 CSS 布局几何，
//   不能替代 P1 真机探针（真机折痕位置 / WKWebView 是否单视口 / br-native-shell 均未知）。
import { chromium } from 'playwright';

const BASE = process.env.BR_PROBE_URL || 'http://127.0.0.1:8099/index.html';
const cases = [
  { name: 'split-844x390', w: 844, h: 390, fold: '0.5' },
  { name: 'split-951x669(PhilipDuo横屏实测)', w: 951, h: 669, fold: '0.5' },
  { name: 'split-926x428', w: 926, h: 428, fold: '0.5' },
  { name: 'split-844x390-fold045', w: 844, h: 390, fold: '0.45' },
  { name: 'off-844x390(?plfold=off)', w: 844, h: 390, fold: 'off' },
  { name: 'baseline-844x390(no-fold)', w: 844, h: 390, fold: null },
  { name: 'portrait-390x844(竖屏上下分栏)', w: 390, h: 844, fold: '0.5' },
  { name: 'portrait-669x951(PhilipDuo竖屏实测)', w: 669, h: 951, fold: '0.5' },
];

const browser = await chromium.launch();
const lines = [];
for (const c of cases) {
  const page = await browser.newPage({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3,
  });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 120)));

  const url = c.fold ? BASE + '?plfold=' + c.fold : BASE;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1200);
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
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    try { document.getAnimations().forEach(a => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(150);

  const r = await page.evaluate(() => {
    const rootCS = getComputedStyle(document.documentElement);
    const fy = parseFloat(rootCS.getPropertyValue('--pl-fold-y')) || 0.5;
    const H = innerHeight, mid = Math.round(H * fy);
    const rect = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { y: Math.round(b.y), b: Math.round(b.bottom), h: Math.round(b.height) };
    };
    const style = (sel, props) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const o = {};
      for (const p of props) o[p] = cs[p];
      o.scrollH = el.scrollHeight;
      o.clientH = el.clientHeight;
      return o;
    };
    const inTop = a => a ? (a.b <= mid + 6 ? 'YES' : 'NO') : 'n/a';
    const inBottom = a => a ? (a.y >= mid - 6 && a.b <= H + 1 ? 'YES' : 'NO') : 'n/a';
    const visible = a => a ? (a.y >= 0 && a.b <= H + 1 ? 'ok' : 'CLIPPED') : 'n/a';

    const hero = rect('.pl-hero'), dial = rect('.pl-dial'), name = rect('.pl-name');
    const src = rect('.pl-src'), ctrls = rect('.pl-ctrls'), play = rect('.pl-play');
    const card = rect('.pl-info-card'), ai = rect('.pl-info-ai');
    const grid = rect('.pl-sim-grid'), reason = rect('.pl-sim-reason');
    const infoTitle = rect('#plInfoTitle'), simTitle = rect('#plSimTitle');
    const dots = rect('.pl-dots'), hint = rect('.pl-hint');
    const overlap = (a, b) => a && b
      ? Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y)) : null;

    return {
      H, mid,
      hasSplit: document.documentElement.classList.contains('pl-fold-split'),
      foldY: rootCS.getPropertyValue('--pl-fold-y').trim(),
      hinge: rootCS.getPropertyValue('--pl-hinge').trim(),
      infoPadTop: getComputedStyle(document.querySelector('.pl-panel-info')).paddingTop,
      srcPos: getComputedStyle(document.querySelector('.pl-src')).position,
      hero: { r: hero, top: inTop(hero) },
      bottomCover: { src: inBottom(src), ctrls: inBottom(ctrls), play: visible(play) },
      info: { cardBottom: inBottom(card), cardVis: visible(card),
              aiVis: visible(ai), titleTop: inTop(infoTitle),
              cardStyle: style('.pl-info-card', ['overflowY', 'maxHeight']) },
      similar: { gridBottom: inBottom(grid), gridVis: visible(grid),
                 reasonVis: visible(reason), titleTop: inTop(simTitle),
                 gridStyle: style('.pl-sim-grid', ['overflowY', 'maxHeight']) },
      footer: { ctrlsOverDots: overlap(ctrls, dots), ctrlsOverHint: overlap(ctrls, hint),
                cardOverHint: overlap(card, hint), gridOverHint: overlap(grid, hint) },
      raw: { hero, dial, name, src, ctrls, card, grid, reason },
      panelJustify: {
        cover: getComputedStyle(document.querySelector('.pl-panel-cover')).justifyContent,
        info: getComputedStyle(document.querySelector('.pl-panel-info')).justifyContent,
      },
    };
  });
  const line = `${c.name} ${c.w}x${c.h} mid=${r.mid} | split=${r.hasSplit} foldY=${r.foldY || '-'} hinge=${r.hinge || '-'} `
    + `infoPadTop=${r.infoPadTop} justify(cover/info)=${r.panelJustify.cover}/${r.panelJustify.info} srcPos=${r.srcPos} `
    + `| [封面] hero.top=${r.hero.top} hero=${JSON.stringify(r.raw.hero)} `
    + `src.bottom=${r.bottomCover.src} ctrls.bottom=${r.bottomCover.ctrls} play=${r.bottomCover.play} `
    + `| [信息] card.bottom=${r.info.cardBottom} card=${r.info.cardVis} ai=${r.info.aiVis} title.top=${r.info.titleTop} `
    + `overflowY=${r.info.cardStyle && r.info.cardStyle.overflowY} scroll=${r.info.cardStyle && r.info.cardStyle.scrollH}/${r.info.cardStyle && r.info.cardStyle.clientH} `
    + `| [相似] grid.bottom=${r.similar.gridBottom} grid=${r.similar.gridVis} reason=${r.similar.reasonVis} title.top=${r.similar.titleTop} `
    + `overflowY=${r.similar.gridStyle && r.similar.gridStyle.overflowY} scroll=${r.similar.gridStyle && r.similar.gridStyle.scrollH}/${r.similar.gridStyle && r.similar.gridStyle.clientH} `
    + `| [页脚重叠] ctrls/dots=${r.footer.ctrlsOverDots} ctrls/hint=${r.footer.ctrlsOverHint} card/hint=${r.footer.cardOverHint} grid/hint=${r.footer.gridOverHint} `
    + `| errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}
await browser.close();
lines.push('PROBE_DONE');
console.log('PROBE_DONE');
