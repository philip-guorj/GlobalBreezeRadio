// 「我的 → 外观 → 分栏方向」入口可见性回归探针（1538）
//
// 背景（真机反馈）：用户「我的 → 外观 → 分栏方向，没有看到有这个内容」。
//   根因不是卡片没写，而是卡片被 setupMineHub() 漏在分组白名单外：
//     station-categories-3.js 的 defs 里「外观」= mineHubAppearance，
//     cards: ['mineThemeCard','mineFontSizeCard','mineCompactCard']；
//     新增的 mineFoldAxisCard 不在其中 → 留在旧 mineGroupCommon 分组，
//     而该分组随后被 oldCommon.style.display='none' 整个隐藏 → 卡片不可见。
//   次要问题：syncFoldAxisEntry() 原来只在 open()（打开极简页）时调用，
//     用户直接进「我的」时行值/说明为空、四个按钮全不高亮。
//
// 判据（中文环境，因为真机是中文）：
//   1 卡片存在，且父容器是 mineHubAppearance 的 .mine-hub-body
//   2 分组标题 = 外观，卡片标题 = 分栏方向
//   3 行值非空、说明非空（= syncFoldAxisEntry 已跑过）
//   4 四个按钮文案为中文，且恰好一个高亮、与 localStorage 一致
//   5 点「互换」后：存储值/行值/说明/高亮即时同步
//   6 旧分组 mineGroupCommon 仍是 display:none（确认卡片不是靠它显示的）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fold-axis-entry-1538.txt';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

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
    } else { await route.abort(); }
  });
};

const browser = await chromium.launch();
// 真机是中文，用 zh-CN 语境断言中文文案
const ctx = await browser.newContext({
  viewport: { width: 691, height: 763 }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN',
});
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));

await routeToDisk(page);
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(2200);
await page.evaluate(() => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  const pm = document.getElementById('pageMine'); if (pm) pm.classList.add('active');
});
await page.waitForTimeout(1600);

const lines = [];
let fails = 0;
const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};

const r = await page.evaluate(() => {
  const card = document.getElementById('mineFoldAxisCard');
  const hub = document.getElementById('mineHubAppearance');
  const old = document.getElementById('mineGroupCommon');
  const btns = Array.from(document.querySelectorAll('[data-foldaxis]'));
  return {
    cardExists: !!card,
    hubExists: !!hub,
    inHub: !!(card && hub && hub.contains(card)),
    parentClass: card && card.parentElement ? card.parentElement.className : null,
    groupTitle: (document.querySelector('#mineHubAppearance .mine-hub-title') || {}).textContent,
    cardTitle: (document.getElementById('mineFoldAxisTitle') || {}).textContent,
    value: (document.getElementById('mineFoldAxisValue') || {}).textContent,
    desc: (document.getElementById('mineFoldAxisDesc') || {}).textContent,
    stored: (() => { try { return localStorage.getItem('brFoldAxis'); } catch (e) { return null; } })(),
    btns: btns.map((b) => ({
      axis: b.getAttribute('data-foldaxis'),
      text: b.textContent.trim(),
      active: b.classList.contains('pl-mode-active'),
      pressed: b.getAttribute('aria-pressed'),
    })),
    oldCommonDisplay: old ? getComputedStyle(old).display : 'n/a',
  };
});

ck('卡片存在', r.cardExists);
ck('挂在外观分组下', r.inHub && r.parentClass === 'mine-hub-body', `parent=${r.parentClass}`);
ck('分组标题=外观', r.groupTitle === '外观', `实际=${r.groupTitle}`);
ck('卡片标题=分栏方向', r.cardTitle === '分栏方向', `实际=${r.cardTitle}`);
ck('行值已初始化', !!r.value, `值=${r.value}`);
ck('说明已初始化', !!r.desc, `说明=${(r.desc || '').slice(0, 24)}`);
ck('按钮文案中文', r.btns.map((b) => b.text).join('/') === '自动/互换/总是左右/总是上下',
  r.btns.map((b) => b.text).join('/'));
const actives = r.btns.filter((b) => b.active).map((b) => b.axis);
ck('恰好一个高亮', actives.length === 1, `高亮=${actives.join(',')}`);
ck('高亮与存储一致', (r.stored || 'auto') === actives[0], `存储=${r.stored} 高亮=${actives[0]}`);
ck('旧分组仍隐藏', r.oldCommonDisplay === 'none', `display=${r.oldCommonDisplay}`);

// 交互：点「互换」
await page.evaluate(() => { const b = document.querySelector('[data-foldaxis="swap"]'); if (b) b.click(); });
await page.waitForTimeout(600);
const r2 = await page.evaluate(() => ({
  stored: (() => { try { return localStorage.getItem('brFoldAxis'); } catch (e) { return null; } })(),
  value: (document.getElementById('mineFoldAxisValue') || {}).textContent,
  desc: (document.getElementById('mineFoldAxisDesc') || {}).textContent,
  actives: Array.from(document.querySelectorAll('[data-foldaxis]'))
    .filter((x) => x.classList.contains('pl-mode-active')).map((x) => x.getAttribute('data-foldaxis')),
}));
ck('点击后存储=swap', r2.stored === 'swap', `存储=${r2.stored}`);
ck('点击后行值跟随', r2.value === '互换', `值=${r2.value}`);
ck('点击后说明跟随', /相反/.test(r2.desc || ''), `说明=${(r2.desc || '').slice(0, 20)}`);
ck('点击后高亮唯一且=swap', r2.actives.length === 1 && r2.actives[0] === 'swap', r2.actives.join(','));

// ── 1538：直接调 API 也必须同步 UI ────────────────────────────────
// 原先只有「点击事件委托」里补了 syncFoldAxisEntry()，直接调 setFoldAxis()
// 会出现「存储值已变、行值与高亮仍停在旧档」（真机实测连切 auto/h/v，行值卡在"互换"）。
// 这里逐档调用 API 并断言三处一致：存储 / 行值(=t()) / 高亮。
for (const ax of ['auto', 'h', 'v', 'swap']) {
  await page.evaluate((a) => { window.PureListen.setFoldAxis(a); }, ax);
  await page.waitForTimeout(450);
  const s = await page.evaluate(() => {
    const cur = window.PureListen.getFoldAxis();
    return {
      stored: (() => { try { return localStorage.getItem('brFoldAxis'); } catch (e) { return null; } })(),
      value: (document.getElementById('mineFoldAxisValue') || {}).textContent,
      expect: window.t('foldAxisVal_' + cur),
      actives: Array.from(document.querySelectorAll('[data-foldaxis]'))
        .filter((x) => x.classList.contains('pl-mode-active')).map((x) => x.getAttribute('data-foldaxis')),
      cur,
    };
  });
  ck(`API切到${ax}后行值跟随`, s.value === s.expect, `值=${s.value} 期望=${s.expect}`);
  ck(`API切到${ax}后高亮跟随`, s.actives.length === 1 && s.actives[0] === ax, s.actives.join(','));
  ck(`API切到${ax}后存储一致`, s.stored === ax, `存储=${s.stored}`);
}
ck('无 JS 报错', errs.length === 0, errs.slice(0, 1).join(' '));

// 复原，避免污染后续探针
await page.evaluate(() => { try { window.PureListen.setFoldAxis('auto'); } catch (e) {} });

await browser.close();
const out = [
  `[入口可见性] 视口 691x763 zh-CN`,
  `组="${r.groupTitle}" 卡片="${r.cardTitle}" 行值="${r.value}"`,
  `说明="${r.desc}"`,
  `按钮=${JSON.stringify(r.btns.map((b) => b.text))}`,
  ...lines,
  `FAILS=${fails}`,
  'PROBE_DONE',
];
writeFileSync(OUT, out.join('\n') + '\n', 'utf8');
console.log(out.join('\n'));
console.log('→ ' + OUT);
