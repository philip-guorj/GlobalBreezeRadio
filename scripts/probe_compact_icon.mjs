// 紧凑视图下卡片图标/密度回归探针（1552）
//
// 需求（用户）：「紧凑视图下，主页电台卡片的样式学习探索页面-搜索结果电台卡片，
//   当前电台图标太小了。」
//
// 根因（实测）：紧凑块里有一条
//   `html.br-compact #pageHome .recommend-grid .recommend-card-icon { height: 22px }`
//   把图标高度**写死** 22px，而宽度仍随卡片走 76%（收窄到 46px）
//   → 图标被压扁成 46×22（紧凑 OFF 下是 63×63 正方形）。
//   探索页搜索结果卡的紧凑态是 46×46 正常，所以观感差异明显。
//
// 修复：
//   1 移除写死的 height:22px，改为与探索页完全同口径 ——
//      `width:76% + height:auto + aspect-ratio:1/1`，随网格列宽自然缩放；
//   2 顺带收紧密凑档的名称行距/内距（原 7110 行那条 4 层选择器的 padding-top:4px
//     + margin-bottom:6px 未随紧凑档下调，导致首页卡比探索卡高 39px）。
//     覆盖时必须用**同等特异性**（也带 .recommend-card 一层），否则被 7110 顶回去。
//
// 判据：
//   1 紧凑 ON 下首页图标为正方形（宽高差 ≤1px）
//   2 紧凑 ON 下首页图标占卡宽比，与探索页结果卡一致（差 ≤1.5 个百分点）
//   3 紧凑 ON 下首页图标**不小于**紧凑 OFF 的 68%（一档缩小不应缩太狠）
//   4 紧凑 ON 下首页图标高度不再等于 22px（历史 bug 的指纹）
//   5 紧凑 ON 下首页卡高与探索卡高的差距 ≤ 44px（允许 meta 行带来的差异，
//     但不能像修复前那样超出 37px 以上且伴随图标压扁）
//   6 紧凑 OFF 时两页图标仍为正方形且同尺寸（不回归）
//   7 卡片内名称未被裁切（scrollHeight 不超 clientHeight + 2）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-compact-icon-1552.txt';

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

// 测量首页方卡（真实卡片藏在 display:none 的栏目里，需沿祖先链揭开）
const MEASURE_HOME = () => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  try { window.switchPage('home'); } catch (e) {}
  const cs = (e) => getComputedStyle(e);
  const g = Array.from(document.querySelectorAll('#pageHome .recommend-grid'))
    .filter((x) => x.querySelector('.recommend-card'))[0];
  if (!g) return { err: 'no-home-grid' };
  let n = g;
  while (n && n !== document.body) { if (cs(n).display === 'none') n.style.display = ''; n = n.parentElement; }
  g.style.display = 'grid';
  const card = g.querySelector('.recommend-card');
  const ico = card.querySelector('.recommend-card-icon');
  const name = card.querySelector('.recommend-card-name');
  const cr = card.getBoundingClientRect(), ir = ico.getBoundingClientRect();
  const nr = name ? name.getBoundingClientRect() : null;
  return {
    cardW: Math.round(cr.width), cardH: Math.round(cr.height),
    iconW: Math.round(ir.width), iconH: Math.round(ir.height),
    iconRatio: Number((ir.width / cr.width * 100).toFixed(1)),
    iconCssW: cs(ico).width, iconCssH: cs(ico).height,
    square: Math.abs(ir.width - ir.height) <= 1,
    nameH: nr ? Math.round(nr.height) : null,
    nameClipped: name ? name.scrollHeight > name.clientHeight + 2 : null,
    cols: cs(g).gridTemplateColumns.split(' ').length,
  };
};

const MEASURE_EXPLORE = () => {
  const cs = (e) => getComputedStyle(e);
  try { window.renderExplorePage(); window.switchPage('explore'); } catch (e) {}
  const res = document.getElementById('exploreResults');
  if (res && !res.querySelector('.category-card')) {
    res.innerHTML = '<div class="category-grid">' + Array.from({ length: 8 }, (_, i) =>
      '<div class="category-card"><div class="category-card-icon"></div><div class="category-card-name">测试电台' + (i + 1) + '</div></div>').join('') + '</div>';
  }
  const card = document.querySelector('.explore-results .category-grid .category-card');
  if (!card) return { err: 'no-explore-card' };
  const ico = card.querySelector('.category-card-icon');
  const cr = card.getBoundingClientRect(), ir = ico.getBoundingClientRect();
  return {
    cardW: Math.round(cr.width), cardH: Math.round(cr.height),
    iconW: Math.round(ir.width), iconH: Math.round(ir.height),
    iconRatio: Number((ir.width / cr.width * 100).toFixed(1)),
    square: Math.abs(ir.width - ir.height) <= 1,
    cols: cs(card.closest('.category-grid')).gridTemplateColumns.split(' ').length,
  };
};

const browser = await chromium.launch();
const lines = [];
let fails = 0;
const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};

const collect = async (compact) => {
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await page.addInitScript((c) => { try { localStorage.setItem('bCompactView', c ? '1' : '0'); } catch (e) {} }, compact);
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);
  const home = await page.evaluate(MEASURE_HOME);
  await page.waitForTimeout(600);
  const exp = await page.evaluate(MEASURE_EXPLORE);
  await page.waitForTimeout(900);
  const exp2 = await page.evaluate(MEASURE_EXPLORE);
  await page.close();
  await ctx.close();
  return { home, exp: (exp.err ? exp2 : exp), errs };
};

const OFF = await collect(false);
const ON = await collect(true);

lines.push(`[紧凑 OFF] 首页=${JSON.stringify(OFF.home)}`);
lines.push(`[紧凑 OFF] 探索=${JSON.stringify(OFF.exp)}`);
lines.push(`[紧凑 ON ] 首页=${JSON.stringify(ON.home)}`);
lines.push(`[紧凑 ON ] 探索=${JSON.stringify(ON.exp)}`);

if (ON.home.err || ON.exp.err || OFF.home.err || OFF.exp.err) {
  ck('页面可测量', false, JSON.stringify({ on: ON.home.err || ON.exp.err, off: OFF.home.err || OFF.exp.err }));
} else {
  // 核心：图标必须是正方形（历史 bug 是 46×22）
  ck('紧凑ON-首页图标为正方形', ON.home.square, `${ON.home.iconW}x${ON.home.iconH}`);
  ck('紧凑ON-首页图标高≠22px', ON.home.iconH !== 22, `实际=${ON.home.iconH}px（22 是历史 bug 指纹）`);
  ck('紧凑ON-与探索页同口径', Math.abs(ON.home.iconRatio - ON.exp.iconRatio) <= 1.5,
    `首页=${ON.home.iconRatio}% 探索=${ON.exp.iconRatio}%`);
  ck('紧凑ON-图标未被过度缩小', ON.home.iconW >= OFF.home.iconW * 0.68,
    `ON=${ON.home.iconW} OFF=${OFF.home.iconW} 比=${(ON.home.iconW / OFF.home.iconW * 100).toFixed(0)}%`);
  ck('紧凑ON-两页列数一致', ON.home.cols === ON.exp.cols, `首页=${ON.home.cols} 探索=${ON.exp.cols}`);
  ck('紧凑ON-名称未被裁', ON.home.nameClipped === false, `scrollH>clientH=${ON.home.nameClipped}`);
  // 卡高差距：首页含 meta 行，允许差异但不该过大
  const dh = Math.abs(ON.home.cardH - ON.exp.cardH);
  ck('紧凑ON-卡高差距合理', dh <= 44, `首页=${ON.home.cardH} 探索=${ON.exp.cardH} 差=${dh}px`);

  // 不回归：OFF 下仍为正方形且两页同尺寸
  ck('紧凑OFF-首页图标正方形', OFF.home.square, `${OFF.home.iconW}x${OFF.home.iconH}`);
  ck('紧凑OFF-探索图标正方形', OFF.exp.square, `${OFF.exp.iconW}x${OFF.exp.iconH}`);
  ck('紧凑OFF-两页图标同宽', Math.abs(OFF.home.iconW - OFF.exp.iconW) <= 2,
    `首页=${OFF.home.iconW} 探索=${OFF.exp.iconW}`);
  ck('无 JS 报错', ON.errs.length === 0 && OFF.errs.length === 0,
    [...ON.errs, ...OFF.errs].slice(0, 2).join(' | '));
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('→ ' + OUT);
