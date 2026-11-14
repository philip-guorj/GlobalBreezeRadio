const { chromium } = require('playwright');
const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 720, height: 760 } }); // 竖持内屏
  await p.goto(URL, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  await p.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const st = { name: 'Probe FM', id: 'p1', station_uuid: 'p1',
      url: 'http://127.0.0.1:9/p', url_resolved: 'http://127.0.0.1:9/p', favicon: '' };
    window.__BR = window.__BR || {}; window.__BR._currentPlayingStation = st;
    window.stations = [st]; window.currentStationIndex = 0;
    if (typeof window.showSppMini === 'function') window.showSppMini(st);
    window.PureListen.refreshMainSplit();
  });
  await p.waitForTimeout(500);
  const s0 = await p.evaluate(() => ({
    dir: window.PureListen.getSplitDirection(),
    can: window.PureListen.canMainSplit(),
    split: document.documentElement.classList.contains('br-main-split'),
    app: Math.round(document.querySelector('.app-container').getBoundingClientRect().width),
    mini: getComputedStyle(document.querySelector('#bottomPlayerBar')).display,
  }));
  console.log('竖屏初始:', JSON.stringify(s0));

  // 点迷你播放栏右端箭头 → 1575 起由 enterMainSplit() 直接接管 v 方向，
  // 打开全屏极简页的 pl-fold-split 上下分栏（不再走 station-player-page 的 fallback）。
  await p.evaluate(() => document.querySelector('.spp-mini-expand').click());
  await p.waitForTimeout(900);
  const s1 = await p.evaluate(() => ({
    split: document.documentElement.classList.contains('br-main-split'),
    htmlCls: document.documentElement.className,
    pureActive: !!document.querySelector('#pureListenView.pl-active'),
    embed: !!document.querySelector('#pureListenView.pl-embed'),
    modal: document.querySelector('#pureListenView')?.getAttribute('aria-modal'),
    foldY: document.documentElement.style.getPropertyValue('--pl-fold-y'),
    app: Math.round(document.querySelector('.app-container').getBoundingClientRect().width),
    pl: (() => { const e = document.querySelector('#pureListenView'); const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; })(),
  }));
  console.log('点箭头后:', JSON.stringify(s1));
  const checks = [
    ['方向为 v', s0.dir === 'v'],
    ['不进主界面双栏', s0.split === false && s1.split === false],
    ['初始为宽屏单栏（app=720）', s0.app === 720],
    ['极简页全屏激活', s1.pureActive === true],
    ['极简页是全屏 modal（非内嵌）', s1.modal === 'true' && s1.embed === false],
    ['挂 pl-fold-split（上下分栏）', s1.htmlCls.includes('pl-fold-split')],
    ['不挂 pl-fold-vsplit', !s1.htmlCls.includes('pl-fold-vsplit')],
    ['折痕比例注入 0.5', s1.foldY === '0.5'],
    ['右栏概念不存在（pl 全宽）', s1.pl.w === 720 && s1.pl.x === 0],
  ];
  let f = 0;
  for (const [n, c] of checks) { console.log((c ? 'PASS' : 'FAIL') + '  ' + n); if (!c) f++; }
  await b.close();
  console.log(f === 0 ? '\nALL PASS' : `\n${f} FAILED`);
  process.exit(f ? 1 : 0);
})();
