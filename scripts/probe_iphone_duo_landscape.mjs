// iPhone Duo 适配 · 横屏/状态栏/左右安全区几何探针（只读诊断，不改产品代码）
// 用法：先起静态服务 `cd www && python3 -m http.server 8099`，再 `node scripts/probe_iphone_duo_landscape.mjs`
// 说明：桌面 Chromium 的 env(safe-area-inset-*) 恒为 0，本探针只能验证「布局几何」，
//       不能验证 iOS 真机挖孔/状态栏的实际 inset 值（那需要 P1 真机探针）。
//       最后一组 mockinset44 通过拦截 styles.css、把带 0px 回退的 left/right env
//       文本替换成 44px，用来验证「左右安全区声明链路」确实命中且生效，
//       不代表真机 inset 数值。
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PAGE_URL = process.env.BR_PROBE_URL || 'http://127.0.0.1:8099/index.html';
const sizes = [
  { w: 390, h: 844, name: 'portrait-390' },
  { w: 844, h: 390, name: 'landscape-844' },
  { w: 926, h: 428, name: 'landscape-926' },
  { w: 780, h: 360, name: 'landscape-780' },
  { w: 844, h: 390, name: 'landscape-844-mockinset44', mockInset: 44 },
];

const browser = await chromium.launch();
const lines = [];
for (const s of sizes) {
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 3 });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 120)));

  if (s.mockInset) {
    const raw = readFileSync(new URL('../www/styles.css', import.meta.url), 'utf8')
      .replace(/env\(safe-area-inset-left,\s*0px\)/g, s.mockInset + 'px')
      .replace(/env\(safe-area-inset-right,\s*0px\)/g, s.mockInset + 'px');
    await page.route('**/styles.css*', route =>
      route.fulfill({ status: 200, contentType: 'text/css', body: raw }));
  }

  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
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
    // 换台/翻页动画会在测量瞬间临时 transform .pl-hero，导致 dial 的 rect
    // 出现负 y（非布局问题）。收尾所有动效，保证量到的是稳定终态。
    try { document.getAnimations().forEach(a => a.finish()); } catch (e) {}
  });
  await page.waitForTimeout(150);

  const r = await page.evaluate(() => {
    const q = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
    };
    const cs = sel => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el) : null;
    };
    const R = {
      header: q('.sticky-header'), brandRight: q('.brand-right'), plDial: q('.pl-dial'),
      plSrc: q('.pl-src'), plCtrls: q('.pl-ctrls'), plPlay: q('.pl-play'),
    };
    const ov = (a, b) => a && b ? Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)) : null;
    const cut = k => R[k] ? ((R[k].y + R[k].h > innerHeight + 1) || R[k].y < -1 ? 'CLIPPED' : 'ok') : 'n/a';
    const hd = cs('.sticky-header'), bb = cs('.brand-banner');
    const ps = cs('.pl-src'), pp = cs('.pl-panel-cover');
    return {
      vw: innerWidth, vh: innerHeight,
      padTop: hd && hd.paddingTop, padLeft: hd && hd.paddingLeft, padRight: hd && hd.paddingRight,
      bbPadL: bb && bb.paddingLeft, bbPadR: bb && bb.paddingRight,
      srcPos: ps && ps.position, justify: pp && pp.justifyContent, panelPadB: pp && pp.paddingBottom,
      plActive: !!document.querySelector('.pl-view.pl-active'),
      headerH: R.header && R.header.h,
      brandRightX: R.brandRight && R.brandRight.x, brandRightY: R.brandRight && R.brandRight.y,
      dialY: R.plDial && R.plDial.y, dialH: R.plDial && R.plDial.h,
      srcY: R.plSrc && R.plSrc.y, srcH: R.plSrc && R.plSrc.h,
      ctrlsY: R.plCtrls && R.plCtrls.y,
      srcOverDial: ov(R.plSrc, R.plDial),
      srcOverCtrls: ov(R.plSrc, R.plCtrls),
      ctrlsVisible: cut('plCtrls'), playVisible: cut('plPlay'),
    };
  });
  const line = `${s.name} ${s.w}x${s.h} | padTop=${r.padTop} padL=${r.padLeft} padR=${r.padRight} `
    + `bbPadL=${r.bbPadL} bbPadR=${r.bbPadR} `
    + `| headerH=${r.headerH} brandRight=(${r.brandRightX},${r.brandRightY}) `
    + `| dial=${r.dialY}/${r.dialH} src=${r.srcY}/${r.srcH} srcPos=${r.srcPos} justify=${r.justify} panelPadB=${r.panelPadB} `
    + `ctrlsY=${r.ctrlsY} `
    + `| srcOverDial=${r.srcOverDial} srcOverCtrls=${r.srcOverCtrls} `
    + `| ctrls=${r.ctrlsVisible} play=${r.playVisible} plActive=${r.plActive} `
    + `| errs=${JSON.stringify(errs.slice(0, 2))}`;
  lines.push(line);
  console.log(line);
  await page.close();
}
await browser.close();
lines.push('PROBE_DONE');
console.log('PROBE_DONE');
