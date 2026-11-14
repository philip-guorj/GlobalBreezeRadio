// 探针：1572 主界面双栏「按需触发」——真浏览器（Playwright）在沙箱上验证
// 要验的三件事（用户口径）：
//   ① 展开态进入 → 应为「宽屏单栏」（不能自动劈）；
//   ② 点迷你播放栏右端箭头 → 左栏约 480px 竖屏页面 + 右栏极简页，中间 24px 死区；
//   ③ 点右栏右上角 × → 回到宽屏单栏，且 resize 不弹回。
// 注意：探针无真实账号，必须先注入 body.br-authenticated 才能量到主界面骨架
//（未登录时 .app-container 是 display:none !important）。
const { chromium } = require('playwright');

const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  :: ' + extra : ''));
  if (!cond) fails++;
};
const box = (s) => {
  const e = document.querySelector(s);
  if (!e) return null;
  const b = e.getBoundingClientRect();
  return { x: Math.round(b.x), w: Math.round(b.width), top: Math.round(b.top), h: Math.round(b.height) };
};

(async () => {
  const b = await chromium.launch();
  // 1574：必须是横屏（宽 > 高）才是 h 方向 → 主界面左右双栏。
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  await p.goto(URL, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  await p.evaluate(() => {
    document.body.classList.add('br-authenticated');
    if (window.PureListen) window.PureListen.refreshMainSplit();
  });
  await p.waitForTimeout(700);

  // ① 初始：宽屏单栏
  const s1 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    app: (() => { const e = document.querySelector('.app-container'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    nav: (() => { const e = document.querySelector('.bottom-nav'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    miniVisible: (() => { const e = document.querySelector('.bottom-player-bar'); if (!e) return false; const st = getComputedStyle(e); return st.display !== 'none' && e.getBoundingClientRect().height > 0; })(),
    pureOpen: !!document.querySelector('#pureListenView.pl-active'),
    vw: window.innerWidth,
  }));
  check('① 初始不挂 br-main-split（宽屏单栏）', s1.split === false, JSON.stringify(s1));
  check('① 左栏=整屏宽（未收束）', s1.app && s1.app.w > 900, s1.app && String(s1.app.w));
  check('① 迷你播放条可见（箭头在那里）', s1.miniVisible === true);
  check('① 极简页初始未打开', s1.pureOpen === false);

  // ② 点迷你播放栏右端箭头
  // 前置：迷你条的点击监听器由 _showSppMini() 首次绑定（无当前台时它会直接 return），
  // 所以探针必须先造一个「正在播的台」并触发一次迷你条刷新，否则箭头是死的装饰。
  const ready = await p.evaluate(() => {
    const st = {
      name: '探针电台 Probe FM', id: 'probe-1', station_uuid: 'probe-1',
      url: 'http://127.0.0.1:9/probe', url_resolved: 'http://127.0.0.1:9/probe', favicon: '',
    };
    window.__BR = window.__BR || {};
    window.__BR._currentPlayingStation = st;
    window.stations = [st];
    window.currentStationIndex = 0;
    if (typeof window.showSppMini === 'function') window.showSppMini(st);
    return {
      bound: !!(document.getElementById('sppMini') && document.getElementById('sppMini')._sppBound),
      nameShown: (document.getElementById('sppMiniText') || {}).textContent,
    };
  });
  check('② 迷你条监听器已绑定（有当前台）', ready.bound === true, JSON.stringify(ready));
  await p.waitForTimeout(300);

  const clicked = await p.evaluate(() => {
    const btn = document.querySelector('.spp-mini-expand');
    if (!btn) return 'NO_BTN';
    btn.click();
    return 'OK';
  });
  await p.waitForTimeout(1200);
  check('② 找到并点击箭头', clicked === 'OK', clicked);

  const s2 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    app: (() => { const e = document.querySelector('.app-container'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    header: (() => { const e = document.querySelector('.sticky-header'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    nav: (() => { const e = document.querySelector('.bottom-nav'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    miniVisible: (() => { const e = document.querySelector('.bottom-player-bar'); if (!e) return false; const st = getComputedStyle(e); return st.display !== 'none'; })(),
    pl: (() => { const e = document.querySelector('#pureListenView.pl-embed'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width), top: Math.round(b.top), h: Math.round(b.height) }; })(),
    embedCls: !!document.querySelector('#pureListenView.pl-embed'),
    closeVisible: (() => { const e = document.querySelector('#plCloseBtn'); if (!e) return false; const st = getComputedStyle(e); return st.display !== 'none' && e.getBoundingClientRect().width > 0; })(),
    pageActive: (() => { const a = document.querySelector('.page-container.active'); return a ? a.id : null; })(),
    docScrollW: document.documentElement.scrollWidth,
    vw: window.innerWidth,
  }));
  check('② 点箭头后挂 br-main-split', s2.split === true, JSON.stringify(s2.app));
  check('② 左栏收束为半屏口径 min(560,50vw-12)', s2.app && s2.app.w === Math.min(560, Math.floor(s2.vw / 2) - 12), s2.app && String(s2.app.w));
  check('② 顶栏与左栏同宽同位', s2.header && Math.abs(s2.header.w - s2.app.w) <= 1 && Math.abs(s2.header.x - s2.app.x) <= 1, JSON.stringify(s2.header));
  check('② 底栏与左栏同宽同位', s2.nav && Math.abs(s2.nav.w - s2.app.w) <= 1 && Math.abs(s2.nav.x - s2.app.x) <= 1, JSON.stringify(s2.nav));
  check('② 左栏迷你播放条隐藏（右栏已是完整播放页）', s2.miniVisible === false);
  check('② 右栏极简页内嵌且激活', s2.embedCls === true);
  check('② 右栏从折痕右侧起算（x ≈ 左栏宽 + 24）', s2.pl && Math.abs(s2.pl.x - (s2.app.w + 24)) <= 2, s2.pl && `${s2.pl.x} vs ${s2.app.w + 24}`);
  check('② 右栏铺满剩余宽度', s2.pl && Math.abs(s2.pl.x + s2.pl.w - s2.vw) <= 2, s2.pl && `${s2.pl.x}+${s2.pl.w} vs ${s2.vw}`);
  check('② 右栏 × 可见', s2.closeVisible === true);
  check('② 无横向溢出', s2.docScrollW <= s2.vw + 1, `${s2.docScrollW}/${s2.vw}`);

  // ②b 左栏切页（点底部导航第 2 项 = 探索）
  const nav2 = await p.evaluate(() => {
    const items = document.querySelectorAll('.bottom-nav .nav-item');
    if (items.length < 2) return 'NOT_ENOUGH';
    items[1].click();
    return 'OK';
  });
  await p.waitForTimeout(900);
  const s3 = await p.evaluate(() => ({
    active: (() => { const a = document.querySelector('.page-container.active'); return a ? a.id : null; })(),
    activeW: (() => { const a = document.querySelector('.page-container.active'); return a ? Math.round(a.getBoundingClientRect().width) : 0; })(),
    stillSplit: document.documentElement.classList.contains('br-main-split'),
    embedStill: !!document.querySelector('#pureListenView.pl-embed.pl-active'),
  }));
  check('②b 左栏可切到探索页', nav2 === 'OK' && s3.active === 'pageExplore', `${nav2} / ${s3.active}`);
  check('②b 切页后左栏宽度不变（半屏口径）', s3.activeW > 0 && s3.activeW <= 560, String(s3.activeW));
  check('②b 切页不影响右栏常驻', s3.stillSplit && s3.embedStill);

  // ③ 点 × → 回宽屏单栏
  await p.evaluate(() => document.querySelector('#plCloseBtn').click());
  await p.waitForTimeout(700);
  const s4 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    app: (() => { const e = document.querySelector('.app-container'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; })(),
    pureOpen: !!document.querySelector('#pureListenView.pl-active'),
  }));
  check('③ 点 × 后回到宽屏单栏', s4.split === false && s4.app && s4.app.w > 900, JSON.stringify(s4));

  // ③b resize 不弹回
  await p.setViewportSize({ width: 1100, height: 1000 });
  await p.waitForTimeout(700);
  const s5 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    pureOpen: !!document.querySelector('#pureListenView.pl-active'),
  }));
  check('③b resize 后不自动重开双栏', s5.split === false, JSON.stringify(s5));

  // ③c 再次点箭头可恢复
  await p.evaluate(() => document.querySelector('.spp-mini-expand').click());
  await p.waitForTimeout(900);
  const s6 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    embed: !!document.querySelector('#pureListenView.pl-embed.pl-active'),
  }));
  check('③c 再次点箭头恢复双栏', s6.split === true && s6.embed === true, JSON.stringify(s6));

  await b.close();
  console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
  process.exit(fails ? 1 : 0);
})();
