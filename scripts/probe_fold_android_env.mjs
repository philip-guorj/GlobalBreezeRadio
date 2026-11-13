// 分栏默认开启的环境判定回归探针（1537）
//
// 背景：安卓原生壳的 origin 是 https://localhost（Capacitor androidScheme 默认
//   "https" + hostname 默认 "localhost"），不是 capacitor://。原实现只按协议嗅探
//   （capacitor:/capacitor-file:/file:），导致安卓折叠屏永远走不到分栏默认值。
//   1537 改用 window.Capacitor.isNativePlatform() 判定原生壳。
//
// 覆盖 6 个环境，逐个断言分栏是否按预期开启：
//   1 安卓原生（https://localhost + Capacitor 注入）        → 应开启
//   2 iOS 原生（capacitor://localhost + Capacitor 注入）     → 应开启（不回归）
//   3 沙箱 dev 域                                            → 应开启
//   4 生产 PWA 域                                            → 应关闭
//   5 本地 http 探针（无 Capacitor）                          → 应关闭
//   6 本地 http 但注入 Capacitor（模拟远程调试）              → 应开启
//
// 每组都跑横屏 951×669 与竖屏 669×951 两个方向，断言「横屏→左右分栏、
// 竖屏→上下分栏、两类互斥」。
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-android-env-1537.txt';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};
const HOSTS = ['localhost', 'dev.breezeradio.com.cn', 'breezeradio.com.cn', '127.0.0.1'];

const routeToDisk = async (page) => {
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (HOSTS.includes(u.hostname)) {
      if (u.pathname === '/sw.js') { await route.abort(); return; }
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
      const fp = resolve(WWW, rel);
      if (!fp.startsWith(WWW) || !existsSync(fp) || !statSync(fp).isFile()) { await route.abort(); return; }
      await route.fulfill({ status: 200, body: readFileSync(fp), contentType: MIME[extname(fp).toLowerCase()] || 'application/octet-stream' });
    } else if (u.protocol === 'data:' || u.protocol === 'blob:') {
      await route.continue();
    } else { await route.abort(); }
  });
};

// 最小 Capacitor mock：只提供 isNativePlatform / getPlatform，够触发判定分支
const CAP_MOCK = (platform) => `
  window.Capacitor = {
    isNativePlatform: function () { return true; },
    getPlatform: function () { return '${platform}'; },
    isNative: true
  };
`;

const cases = [
  { name: '安卓原生 https://localhost', url: 'https://localhost/index.html', cap: 'android', want: true },
  // capacitor:// 是 WKWebView 自定义协议，Chromium 不允许导航到它（net::ERR_ABORTED）。
  // iOS 原生路径由「协议嗅探」分支覆盖，1537 只新增了 Capacitor 能力判定、
  // 未改动原协议判断，因此不在本探针内重复验证（标记为 skip，不计入 FAIL）。
  { name: 'iOS 原生 capacitor://', url: 'capacitor://localhost/index.html', cap: 'ios', want: true, skip: 'Chromium 不支持自定义协议导航' },
  { name: '沙箱 dev 域', url: 'http://dev.breezeradio.com.cn/index.html', cap: null, want: true },
  { name: '生产 PWA 域', url: 'http://breezeradio.com.cn/index.html', cap: null, want: false },
  { name: '本地 http 探针（无壳）', url: 'http://127.0.0.1:8099/index.html', cap: null, want: false },
  { name: '本地 http + 注入壳', url: 'http://127.0.0.1:8099/index.html', cap: 'android', want: true },
];

const dirs = [
  { w: 951, h: 669, label: '横屏', expectCls: 'pl-fold-vsplit' },
  { w: 669, h: 951, label: '竖屏', expectCls: 'pl-fold-split' },
];

const browser = await chromium.launch();
const lines = [];
let fails = 0;

for (const c of cases) {
  if (c.skip) {
    const line = `[${c.name}] SKIP — ${c.skip}`;
    lines.push(line);
    console.log(line);
    continue;
  }
  for (const d of dirs) {
    const page = await browser.newPage({
      viewport: { width: d.w, height: d.h }, deviceScaleFactor: 3, hasTouch: true, ignoreHTTPSErrors: true,
    });
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
    if (c.cap) await page.addInitScript(CAP_MOCK(c.cap));
    await routeToDisk(page);

    let res;
    try {
      await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(1000);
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
      res = await page.evaluate(() => ({
        proto: location.protocol,
        host: location.hostname,
        cls: document.documentElement.className,
        hasV: document.documentElement.classList.contains('pl-fold-vsplit'),
        hasS: document.documentElement.classList.contains('pl-fold-split'),
        fx: document.documentElement.style.getPropertyValue('--pl-fold-x'),
        fy: document.documentElement.style.getPropertyValue('--pl-fold-y'),
      }));
    } catch (e) {
      res = { error: String(e).slice(0, 120) };
    }

    const checks = [];
    let ok = false;
    if (res.error) {
      checks.push(`FAIL:页面加载(${res.error})`);
    } else {
      const onSplit = res.hasV || res.hasS;
      ok = onSplit === c.want;
      checks.push(`${ok ? 'PASS' : 'FAIL'}:分栏${c.want ? '开启' : '关闭'}(实际=${onSplit ? 'ON' : 'OFF'})`);
      if (c.want) {
        const right = d.expectCls === 'pl-fold-vsplit' ? res.hasV : res.hasS;
        const exclusive = res.hasV !== res.hasS;
        if (!right) { checks.push(`FAIL:方向不符(期望 ${d.expectCls})`); ok = false; }
        else checks.push('PASS:方向正确');
        if (!exclusive) { checks.push('FAIL:两类同时挂'); ok = false; }
        else checks.push('PASS:两类互斥');
      } else if (onSplit) { ok = false; }
    }
    if (!ok) fails++;

    const line = `[${c.name}] ${d.label} ${d.w}x${d.h} | ${res.proto || '?'}//${res.host || '?'} `
      + `cls="${res.cls || ''}" fx=${res.fx || '-'} fy=${res.fy || '-'} | ${checks.join(' | ')} | errs=${JSON.stringify(errs.slice(0, 1))}`;
    lines.push(line);
    console.log(line);
    await page.close();
  }
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
