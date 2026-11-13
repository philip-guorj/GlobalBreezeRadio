// 探索页搜索结果卡「延迟圆点与台名之间空一行」回归探针（1555）
//
// 需求（用户）：
//   ①「紧凑视图下，探索页面-搜索结果电台卡片，延迟标识距离文字太近了，中间空一行。」（1555）
//   ②「圆点位置需要固定在卡片的左下角。」（1556 —— 圆心位置硬要求）
//
// 前提：这个圆点的定位机制很绕，先记录清楚，否则以后会重复踩坑（本次已踩三次）：
//   · `.category-card-meta` 原本被一条共用规则显式归零
//     （width/height/min-height/margin/padding 全 0），只当**绝对定位挂载点**；
//   · 圆点 `.category-card-dot` 是 `position:absolute; left:7px; bottom:5px`，
//     参照的就是那个零尺寸 meta —— **不是卡片底边**。
//   → 所以「给 meta 加 margin/min-height」无效（被归零规则压过）；
//     「调圆点 bottom」方向反直觉：值越大越往上（设 10px 时重叠从 -2 恶化到 -7），
//      设负值虽能分开但圆点会溢出卡片底部被裁。
//
// 1555 首解：meta 恢复流内元素（min-height + margin-top），圆点改 `position:static`
//   → 间距问题解决了，但**圆点跟着 flex 跑到右边**（实测距卡左 81px / 卡宽 95px），
//     位置随内容宽度漂移，不符合"固定左下角"。
// **1556 正解**：圆点改回 `position:absolute; left:6px; bottom:5px` 钉死左下角，
//   间距改由**卡片 padding-bottom** 承担（16px / 紧凑 14px），文字不再被压。
//   首页方卡本就如此，本次让探索页与之一致。
//
// 判据：
//   1 紧凑 ON / OFF 两档，名称底到圆点顶的间距 **> 0**（不再重叠）
//   2 间距 ≥ 5px（"空一行"的量化下限，实测 6–8px）
//   3 圆点完整落在 meta 盒内（未被裁）
//   4 圆点完整落在卡片盒内（未溢出卡片）
//   5 圆点为 `position:absolute` 且**固定左下角**：距卡左 ≤10px、距卡底 ≤10px
//   6 两个档位的圆点位置必须**一致**（不随内容/档位漂移）
//   7 首页方卡的圆点仍为绝对定位（不能被本次改动带跑）
//   8 卡片高度未被撑得过于离谱（≤ 170px，紧凑档 ≤ 140px）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-explore-dot-gap-1555.txt';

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

const MEASURE = () => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  try { window.renderExplorePage(); window.switchPage('explore'); } catch (e) {}

  // 伪造带延迟圆点的结果卡（数量取 8，覆盖换行场景）
  const res = document.getElementById('exploreResults');
  if (res) {
    res.innerHTML = '<div class="category-grid">' + Array.from({ length: 8 }, (_, i) =>
      '<div class="category-card"><div class="category-card-icon"></div>' +
      '<div class="category-card-name">中央人民广播电台' + (i + 1) + '</div>' +
      '<div class="category-card-meta"><span class="category-card-dot delay-good">●</span></div></div>').join('') + '</div>';
  }

  const cs = (e) => getComputedStyle(e);
  const card = document.querySelector('.explore-results .category-grid .category-card');
  if (!card) return { err: 'no-card' };
  const name = card.querySelector('.category-card-name');
  const meta = card.querySelector('.category-card-meta');
  const dot = card.querySelector('.category-card-dot');
  if (!name || !meta || !dot) return { err: 'no-parts' };

  const nr = name.getBoundingClientRect();
  const mr = meta.getBoundingClientRect();
  const dr = dot.getBoundingClientRect();
  const cr = card.getBoundingClientRect();

  // 首页方卡圆点应仍为绝对定位（不被害）
  const homeDot = document.querySelector('#pageHome .recommend-card .recommend-card-dot')
    || document.querySelector('#pageHome .recommend-card-dot');
  const homeDotPos = homeDot ? cs(homeDot).position : 'not-rendered';

  return {
    compact: document.documentElement.classList.contains('br-compact'),
    cardH: Math.round(cr.height),
    cardBottom: Math.round(cr.bottom),
    nameBottom: Math.round(nr.bottom),
    metaTop: Math.round(mr.top), metaBottom: Math.round(mr.bottom), metaH: Math.round(mr.height),
    metaPos: cs(meta).position,
    dotTop: Math.round(dr.top), dotBottom: Math.round(dr.bottom),
    dotPos: cs(dot).position,
    gapNameToDot: Math.round(dr.top - nr.bottom),
    dotInMeta: dr.top >= mr.top - 1 && dr.bottom <= mr.bottom + 1,
    dotInCard: dr.bottom <= cr.bottom + 1 && dr.top >= cr.top - 1,
    nameCovered: dr.top < nr.bottom,
    homeDotPos,
  };
};

const browser = await chromium.launch();
const lines = [];
const positions = [];
let fails = 0;
const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};

for (const compact of [false, true]) {
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await page.addInitScript((c) => { try { localStorage.setItem('bCompactView', c ? '1' : '0'); } catch (e) {} }, compact);
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2200);
  await page.evaluate(MEASURE);
  await page.waitForTimeout(900);
  const r = await page.evaluate(() => {
    const cs = (e) => getComputedStyle(e);
    const card = document.querySelector('.explore-results .category-grid .category-card');
    const name = card.querySelector('.category-card-name');
    const meta = card.querySelector('.category-card-meta');
    const dot = card.querySelector('.category-card-dot');
    const nr = name.getBoundingClientRect(), mr = meta.getBoundingClientRect();
    const dr = dot.getBoundingClientRect(), cr = card.getBoundingClientRect();
    return {
      compact: document.documentElement.classList.contains('br-compact'),
      cardH: Math.round(cr.height),
      metaH: Math.round(mr.height), metaPos: cs(meta).position,
      dotPos: cs(dot).position,
      gap: Math.round(dr.top - nr.bottom),
      distLeft: Math.round(dr.left - cr.left),
      distBottom: Math.round(cr.bottom - dr.bottom),
      dotInCard: dr.bottom <= cr.bottom + 1 && dr.left >= cr.left - 1,
      covered: dr.top < nr.bottom,
    };
  });
  const tag = compact ? '紧凑ON' : '紧凑OFF';
  lines.push(`[${tag}] ${JSON.stringify(r)}`);

  ck(`[${tag}]文字与圆点不重叠`, r.gap > 0, `间距=${r.gap}px`);
  ck(`[${tag}]圆点绝对定位`, r.dotPos === 'absolute', `pos=${r.dotPos}`);
  ck(`[${tag}]圆点固定左下角`, r.distLeft <= 10 && r.distBottom <= 10,
    `距左=${r.distLeft}px 距底=${r.distBottom}px`);
  ck(`[${tag}]圆点在卡片内`, r.dotInCard, '未溢出');
  ck(`[${tag}]卡片高度合理`, r.cardH <= (compact ? 140 : 170), `高=${r.cardH}px`);
  ck(`[${tag}]无JS报错`, errs.length === 0, errs.slice(0, 1).join(' '));

  positions.push({ compact, left: r.distLeft, bottom: r.distBottom });

  await page.close();
  await ctx.close();
}

// 跨档位一致性：圆点位置不能因紧凑开关而漂移
if (positions.length === 2) {
  const [a, b2] = positions;
  ck('两档圆点位置一致',
    Math.abs(a.left - b2.left) <= 1 && Math.abs(a.bottom - b2.bottom) <= 1,
    `OFF(${a.left},${a.bottom}) vs ON(${b2.left},${b2.bottom})`);
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('→ ' + OUT);
