// 开发期 / 沙箱默认开关探针（1515 / 7.1.62，只读验证）
// 用法：
//   1) 起静态服务：cd www && python3 -m http.server 8099
//   2) node scripts/probe_dev_fold_default.mjs
// 说明：用 page.route 把 dev.breezeradio.com.cn 的请求代理到 127.0.0.1:8099，
//       页面 URL/hostname 仍是真实的 dev 域（走沙箱分支），但资源全部取自本地静态服务；
//       不依赖 DNS、不受 HSTS 升级影响、不发任何线上请求。
// 判据：
//   - 仅 Capacitor 本地 bundle / 沙箱 dev 域 且 视口短边 >= 阈值 时默认打开分栏
//   - 生产 PWA / 本地 http 探针默认关闭
//   - 显式 ?plfold / ?plvfold 优先，不受环境与护栏限制，且仍写 localStorage
//   - ?pldevfold=off 持久关闭，?pldevfold=on 恢复
//   - 环境默认值不写 localStorage（避免实验状态跨环境污染）
//   - 两个 class 可同时注入；CSS media 正交，只有当前 orientation 的那一套生效
// 数据边界：只验证 JS 开关链路与 class / CSS 变量注入，不验证真机姿态、折痕位置、
//   WKWebView 是否单视口（P1 真机探针尚未执行）。
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = resolve(ROOT, 'www');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.m3u8': 'application/vnd.apple.mpegurl',
};
const LOCAL = 'http://127.0.0.1:8099/index.html';
const SANDBOX_SIM = 'http://dev.breezeradio.com.cn:8099/index.html';
const FILE = 'file://' + resolve(ROOT, 'www/index.html');
const OUT = process.env.BR_PROBE_OUT || resolve(ROOT, 'docs/PROBE-dev-fold-default-1515.txt');
const ONLY = process.env.BR_PROBE_ONLY || '';

// want: 是否期望默认/显式注入分栏 class；pre: 预置 localStorage
let cases = [
  { name: 'http-780x844(默认关闭)', url: LOCAL, w: 780, h: 844, want: false },
  { name: 'sandbox-780x844(默认打开)', url: SANDBOX_SIM, w: 780, h: 844, want: true },
  { name: 'sandbox-390x844(护栏否决)', url: SANDBOX_SIM, w: 390, h: 844, want: false },
  { name: 'sandbox-390x844(?plfoldmin=0)', url: SANDBOX_SIM + '?plfoldmin=0', w: 390, h: 844, want: true },
  { name: 'sandbox-720x900(默认打开)', url: SANDBOX_SIM, w: 720, h: 900, want: true },
  { name: 'sandbox-780x844(?pldevfold=off)', url: SANDBOX_SIM + '?pldevfold=off', w: 780, h: 844, want: false, wantDevLs: 'off' },
  { name: 'sandbox-780x844(持久off生效)', url: SANDBOX_SIM, w: 780, h: 844, want: false, pre: { pldevfold: 'off' } },
  { name: 'sandbox-780x844(?pldevfold=on恢复)', url: SANDBOX_SIM + '?pldevfold=on', w: 780, h: 844, want: true, pre: { pldevfold: 'off' }, wantDevLs: null },
  // 1537：竖屏显式传 ?plvfold=0.5 不再挂 class。
  // 原因：CSS 的 @media (orientation: …) 外壳已去掉（改由 JS 决定挂哪个类），
  // 若显式参数不校验方向，竖屏也会真的左右分栏 —— 那是对实验参数语义的意外改变。
  // 现在实验参数回归「只在对应方向生效」；要「不分横竖强制方向」请用
  // 我的 → 外观 → 分栏方向（brFoldAxis 的 h/v 档），两条通道互不混用。
  { name: 'http-390x844(?plvfold=0.5竖屏不生效)', url: LOCAL + '?plvfold=0.5', w: 390, h: 844, want: false },
  { name: 'http-780x844(显式off优先)', url: LOCAL + '?plvfold=off&plfold=off', w: 780, h: 844, want: false },
  { name: 'file-780x844(bundle默认打开)', url: FILE, w: 780, h: 844, want: true },
  { name: 'file-390x844(护栏否决)', url: FILE, w: 390, h: 844, want: false },
  { name: 'sandbox-844x390(横屏被护栏否决)', url: SANDBOX_SIM, w: 844, h: 390, want: false },
  { name: 'sandbox-844x390(?plfoldmin=0打开)', url: SANDBOX_SIM + '?plfoldmin=0', w: 844, h: 390, want: true },
];

// 线上端到端验证：BR_PROBE_ONLINE_URL 传带 sb token 的沙箱首页 URL，跳过本地 route 代理
const ONLINE = process.env.BR_PROBE_ONLINE_URL || '';
if (ONLINE) {
  const sep = ONLINE.includes('?') ? '&' : '?';
  cases.length = 0;
  cases.push(
    { name: 'online-sandbox-780x844(默认打开)', url: ONLINE, w: 780, h: 844, want: true },
    { name: 'online-sandbox-780x844(?pldevfold=off)', url: ONLINE + sep + 'pldevfold=off', w: 780, h: 844, want: false, wantDevLs: 'off' },
  );
}
cases = cases.filter(c => !ONLY || c.name.includes(ONLY));

const browser = await chromium.launch();
const lines = [];
let fail = 0;

async function readState(page) {
  return page.evaluate(() => {
    const d = document.documentElement;
    const cover = document.querySelector('.pl-panel-cover');
    const cs = cover ? getComputedStyle(cover) : null;
    return {
      proto: location.protocol, host: location.hostname,
      W: innerWidth, H: innerHeight, short: Math.min(innerWidth, innerHeight),
      portrait: matchMedia('(orientation: portrait)').matches,
      split: d.classList.contains('pl-fold-split'),
      vsplit: d.classList.contains('pl-fold-vsplit'),
      fy: d.style.getPropertyValue('--pl-fold-y'),
      fx: d.style.getPropertyValue('--pl-fold-x'),
      coverW: cs ? Math.round(cover.getBoundingClientRect().width) : null,
      // 横屏上下分栏不改封面宽度，改看信息页是否被推到折痕下方
      infoPadTop: (() => {
        const el = document.querySelector('.pl-panel-info');
        return el ? Math.round(parseFloat(getComputedStyle(el).paddingTop) || 0) : null;
      })(),
      plActive: !!document.querySelector('.pl-view.pl-active'),
      ls: {
        plfold: localStorage.getItem('plfold'),
        plvfold: localStorage.getItem('plvfold'),
        pldevfold: localStorage.getItem('pldevfold'),
      },
    };
  });
}

for (const c of cases) {
  const page = await browser.newPage({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true,
  });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 120)));

  // 沙箱域：页面 hostname 保留 dev 域，资源由本地 www/ 磁盘直出（零网络、零并发竞态）
  if (c.url.startsWith('http://dev.breezeradio.com.cn')) {
    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'dev.breezeradio.com.cn') {
        // Service Worker 注册会干扰后续请求，直接拒掉
        if (u.pathname === '/sw.js') { await route.abort(); return; }
        const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
        const fp = resolve(WWW, rel);
        if (!fp.startsWith(WWW) || !existsSync(fp) || !statSync(fp).isFile()) {
          await route.abort(); return;
        }
        await route.fulfill({
          status: 200,
          body: readFileSync(fp),
          contentType: MIME[extname(fp).toLowerCase()] || 'application/octet-stream',
        });
      } else if (u.hostname === '127.0.0.1' || u.protocol === 'data:' || u.protocol === 'blob:') {
        await route.continue();
      } else {
        await route.abort(); // 外部请求一律阻断，避免网络等待拖慢探针
      }
    });
  }

  if (c.pre) {
    await page.addInitScript(pre => {
      try { for (const k of Object.keys(pre)) localStorage.setItem(k, pre[k]); } catch (e) {}
    }, c.pre);
  }

  try {
    await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: ONLINE ? 30000 : 15000 });
    await page.waitForTimeout(600);
    // 开关位于 buildDOM() 内，需按既有探针方式打开极简页才会执行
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

    const r = await readState(page);
    const got = r.split || r.vsplit;
    const checks = [];
    checks.push(`want=${c.want} got=${got} ${got === c.want ? 'PASS' : 'FAIL'}`);
    if (got !== c.want) fail++;
    // 默认值不写 localStorage
    if (c.want && !c.wantVFoldLs && !c.url.includes('plvfold=') && !c.url.includes('plfold=')) {
      const clean = r.ls.plfold === null && r.ls.plvfold === null;
      checks.push(`默认未污染LS=${clean ? 'PASS' : 'FAIL'}`);
      if (!clean) fail++;
    }
    if (c.wantVFoldLs) {
      const ok = r.ls.plvfold === c.wantVFoldLs;
      checks.push(`显式写LS=${ok ? 'PASS' : 'FAIL'}`);
      if (!ok) fail++;
    }
    if ('wantDevLs' in c) {
      const ok = r.ls.pldevfold === c.wantDevLs;
      checks.push(`pldevfold LS=${ok ? 'PASS' : 'FAIL'}`);
      if (!ok) fail++;
    }
    // 分栏 CSS 是否真的命中。必须按「实际挂上的分栏类 + 当前方向」判断：
    //   · pl-fold-vsplit（左右分栏）→ 仅横屏生效：横屏封面被折痕压到半宽；
    //     竖屏按 1525 口径本就不该命中（竖屏走上下分栏），此时封面应保持全宽。
    //   · pl-fold-split（上下分栏）→ 封面仍全宽，看信息页是否被推到折痕下方。
    // 旧判据用 `portrait ? coverW<W*0.9 : infoPadTop>40`，在 1525 对调方向后已过期，
    // 会对 file-780x844 / http-390x844(?plvfold) 误报 CSS生效=FAIL。
    if (c.want) {
      let applied;
      if (r.vsplit) {
        applied = r.portrait
          ? (r.coverW !== null && r.coverW >= r.W * 0.9)
          : (r.coverW !== null && r.coverW < r.W * 0.9);
      } else {
        applied = (r.infoPadTop !== null && r.infoPadTop > 40);
      }
      checks.push(`CSS生效=${applied ? 'PASS' : 'FAIL'}`);
      if (!applied) fail++;
    }
    // 页面脚本是否完整加载（缺脚本时 class / CSS 判据都不可信）
    if (!r.plActive) {
      checks.push('页面未起=FAIL');
      fail++;
    }

    lines.push(
      `${c.name} | ${r.proto}//${r.host} ${r.W}x${r.H} short=${r.short} portrait=${r.portrait} ` +
      `| split=${r.split} vsplit=${r.vsplit} fx=${r.fx || '-'} fy=${r.fy || '-'} ` +
      `coverW=${r.coverW} infoPadTop=${r.infoPadTop} plActive=${r.plActive} ` +
      `| LS(plfold=${r.ls.plfold} plvfold=${r.ls.plvfold} pldevfold=${r.ls.pldevfold}) ` +
      `| ${checks.join(' ')} | errs=${JSON.stringify(errs)}`
    );
  } catch (e) {
    fail++;
    lines.push(`${c.name} | EXCEPTION ${String(e).slice(0, 200)}`);
  }
  await page.close();
}

await browser.close();
const header = [
  '开发期/沙箱默认开关探针 1515 / 7.1.62',
  `时间: ${new Date().toISOString()}`,
  `用例 ${cases.length} 组 / 失败 ${fail} 项`,
  ONLINE
    ? '注: 线上端到端模式，直接访问沙箱 URL（带 sb token），无本地代理'
    : '注: dev.breezeradio.com.cn 由 page.route 代理到 127.0.0.1:8099，页面 hostname 保留 dev 域，非线上请求',
  '注: 阈值 600px 为可用性下限估算，不是设备识别；P1 真机探针未执行',
  '',
].join('\n');
const out = header + lines.join('\n') + '\n';
writeFileSync(OUT, out, 'utf8');
console.log(out);
process.exit(fail ? 1 : 0);
