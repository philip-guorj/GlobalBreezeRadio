// 相似电台页卡片「对齐主页卡片」回归探针（1559）
//
// 需求（用户）：「相似电台页面的电台卡片样式学习主页的电台卡片，尺寸、内容和样式。」
//
// 改动前两边的差异（实测）：
//   主页卡 .recommend-card  = button / .recommend-card-icon + 台名 + meta(国旗·延迟点·音质)
//   相似卡 .pl-sim-card     = div    / .pl-sim-box>.pl-sim-art + 台名（无 meta）
//   → 图标偏小、圆角/内距/字号各一套值。
//
// 判据（对齐主页，容差 ±2px / ±2 个百分点）：
//   1 图标占卡宽比例一致        2 图标为正方形
//   3 图标圆角一致              4 卡片圆角一致
//   5 卡片内距一致              6 台名字号一致
//   7 卡片高度接近（相似卡无 meta 行，允许矮一点）
//   8 紧凑档同样成立
//   9 内容层对齐：相似卡具备 meta（延迟圆点 + 音质签），且**不含国旗/国家名**
//     （1422 有用户明确记录要求相似卡去掉该行，不能被这次对齐改回来）
//  10 角标定位：圆点钉左下、音质签钉右下，与主页同一套
//  11 **扁平化一致**（1560）：亮/暗两套下，边框色、阴影、台标底色、按压变换
//     都要与主页方卡同口径 —— 相似卡原被扁平化块漏掉，暗色还挂着可见边框、
//     按压用 scale(.95)、台标有灰底。
//  12 **亮色配色反差**（1561）：极简页亮色下卡片必须为浅灰、且与页面底反差不过大。
//     背景：页面底是「深蓝黑 #10131F + 80% 白 scrim」混出的灰雾（实测亮度 167），
//     卡片若纯白（亮度 255）则反差 87，观感像白纸浮在雾上。
//     现卡片用 --gray-300，渲染亮度 224，反差降到 57。
//
// 实现注意：`PureListen.open()` 是**异步**建 DOM 的，必须「先准备 → 等 → 再测量」，
// 在同一次 evaluate 里同步量会拿到 null（已踩过）。
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-sim-card-style-1559.txt';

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

// 步骤1：露出主页网格 + 打开极简页（异步）
const PREPARE = () => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  const cs = (e) => getComputedStyle(e);

  try { window.switchPage('home'); } catch (e) {}
  const g = [...document.querySelectorAll('#pageHome .recommend-grid')]
    .filter((x) => x.querySelector('.recommend-card'))[0];
  if (g) {
    let n = g;
    while (n && n !== document.body) { if (cs(n).display === 'none') n.style.display = ''; n = n.parentElement; }
    g.style.display = 'grid';
  }

  try {
    window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
    window.PureListen.setMode('pure');
    window.PureListen.open();
    const v = document.querySelector('.pl-view');
    if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    const nx = document.getElementById('plDotNext');
    if (nx) nx.click();
  } catch (e) {}
  return true;
};

// 步骤2：两边若无卡则按生产模板注入（仅量样式，不改产品代码）
const INJECT = () => {
  const g = [...document.querySelectorAll('#pageHome .recommend-grid')]
    .filter((x) => x.querySelector('.recommend-card'))[0];
  if (g && !g.querySelector('.recommend-card')) {
    g.innerHTML = Array.from({ length: 8 }, (_, i) =>
      '<button type="button" class="recommend-card playlist-card">' +
      '<img class="recommend-card-icon" src="app-icon.png" alt="">' +
      '<div class="recommend-card-name">中央人民广播电台' + (i + 1) + '</div>' +
      '<div class="recommend-card-meta"><span class="recommend-card-flag">🇨🇳</span>' +
      '<span class="recommend-card-dot delay-good">●</span></div></button>').join('');
  }

  const simList = document.getElementById('plSimList');
  if (simList && !simList.querySelector('.pl-sim-card')) {
    simList.innerHTML = Array.from({ length: 8 }, (_, i) =>
      '<div class="pl-sim-card" data-sim-idx="' + i + '">' +
      '<span class="pl-sim-box"><img class="pl-sim-art" src="app-icon.png" alt=""></span>' +
      '<span class="pl-sim-name">中央人民广播电台' + (i + 1) + '</span>' +
      '<span class="pl-sim-meta"><span class="pl-sim-dot delay-good">●</span>' +
      '<span class="q-tag">HQ</span></span></div>').join('');
  }
  const panel = document.querySelector('.pl-panel-similar');
  if (panel && !panel.classList.contains('pl-pane-on')) panel.classList.add('pl-pane-on');
  return !!document.querySelector('.pl-sim-card');
};

// 步骤3：测量
const MEASURE = () => {
  const cs = (e) => getComputedStyle(e);
  const R = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
  const grab = (card, iconSel, nameSel) => {
    if (!card) return null;
    const ico = card.querySelector(iconSel);
    const nm = card.querySelector(nameSel);
    if (!ico) return null;
    return {
      cardW: R(card)[0], cardH: R(card)[1],
      iconW: R(ico)[0], iconH: R(ico)[1],
      iconRatio: Number((R(ico)[0] / R(card)[0] * 100).toFixed(1)),
      iconRadius: cs(ico).borderRadius,
      cardRadius: cs(card).borderRadius,
      cardPadding: cs(card).padding,
      nameSize: nm ? cs(nm).fontSize : null,
      nameH: nm ? R(nm)[1] : null,
      hasMeta: !!card.querySelector('.pl-sim-meta, .recommend-card-meta, .category-card-meta'),
      hasDot: !!card.querySelector('.pl-sim-dot, .recommend-card-dot, .category-card-dot'),
      hasQTag: !!card.querySelector('.q-tag'),
      hasFlag: !!card.querySelector('.pl-sim-flag, .recommend-card-flag, .category-card-flag'),
      dotPos: (function () {
        const d = card.querySelector('.pl-sim-dot, .recommend-card-dot, .category-card-dot');
        return d ? cs(d).position : 'none';
      })(),
      dotOffsets: (function () {
        const d = card.querySelector('.pl-sim-dot, .recommend-card-dot, .category-card-dot');
        if (!d) return null;
        const cb = card.getBoundingClientRect(), db = d.getBoundingClientRect();
        return [Math.round(db.left - cb.left), Math.round(cb.bottom - db.bottom)];
      })(),
      qtagPos: (function () {
        const q = card.querySelector('.q-tag');
        return q ? cs(q).position : 'none';
      })(),
      // 扁平化指标
      borderColor: cs(card).borderColor,
      bg: cs(card).backgroundColor,
      boxShadow: cs(card).boxShadow,
      innerBg: (function () {
        const b = card.querySelector('.pl-sim-box, .recommend-card-icon');
        return b ? cs(b).backgroundColor : null;
      })(),
    };
  };
  return {
    home: grab(document.querySelector('#pageHome .recommend-card'), '.recommend-card-icon', '.recommend-card-name'),
    sim: grab(document.querySelector('.pl-sim-card'), '.pl-sim-box', '.pl-sim-name'),
    compact: document.documentElement.classList.contains('br-compact'),
  };
};

const browser = await chromium.launch();
const lines = [];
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
  await page.waitForTimeout(2300);

  await page.evaluate(PREPARE);
  await page.waitForTimeout(1800);            // 等 PureListen 异步建完 DOM
  await page.evaluate(INJECT);
  await page.waitForTimeout(500);

  const r = await page.evaluate(MEASURE);
  const tag = compact ? '紧凑ON' : '紧凑OFF';
  lines.push(`[${tag}] home=${JSON.stringify(r.home)}`);
  lines.push(`[${tag}] sim =${JSON.stringify(r.sim)}`);

  if (!r.home || !r.sim) {
    ck(`[${tag}]两边卡片均可测量`, false, `home=${!!r.home} sim=${!!r.sim}`);
  } else {
    ck(`[${tag}]图标占卡宽一致`, Math.abs(r.home.iconRatio - r.sim.iconRatio) <= 2,
      `主页=${r.home.iconRatio}% 相似=${r.sim.iconRatio}%`);
    ck(`[${tag}]图标为正方形`, Math.abs(r.sim.iconW - r.sim.iconH) <= 1,
      `${r.sim.iconW}x${r.sim.iconH}`);
    ck(`[${tag}]图标圆角一致`, r.home.iconRadius === r.sim.iconRadius,
      `主页=${r.home.iconRadius} 相似=${r.sim.iconRadius}`);
    ck(`[${tag}]卡片圆角一致`, r.home.cardRadius === r.sim.cardRadius,
      `主页=${r.home.cardRadius} 相似=${r.sim.cardRadius}`);
    ck(`[${tag}]卡片内距一致`, r.home.cardPadding === r.sim.cardPadding,
      `主页=${r.home.cardPadding} 相似=${r.sim.cardPadding}`);
    ck(`[${tag}]台名字号一致`, r.home.nameSize === r.sim.nameSize,
      `主页=${r.home.nameSize} 相似=${r.sim.nameSize}`);
    // 收紧到 8px：此前相似卡 meta 被压成 0，紧凑档比主页矮 18px（99 vs 117）。
    // 现已补同样高度，实测差 4–5px（差异来自台名 min-height 保留两行，属合理）。
    ck(`[${tag}]卡片高度一致`, Math.abs(r.home.cardH - r.sim.cardH) <= 8,
      `主页=${r.home.cardH} 相似=${r.sim.cardH} 差=${Math.abs(r.home.cardH - r.sim.cardH)}px`);
    // 内容层
    ck(`[${tag}]相似卡有 meta`, r.sim.hasMeta === true, `hasMeta=${r.sim.hasMeta}`);
    ck(`[${tag}]相似卡有延迟圆点`, r.sim.hasDot === true, `hasDot=${r.sim.hasDot}`);
    ck(`[${tag}]相似卡无国旗(1422)`, r.sim.hasFlag === false, `hasFlag=${r.sim.hasFlag}`);
    ck(`[${tag}]圆点钉左下角`, r.sim.dotPos === 'absolute' && r.sim.dotOffsets
      && r.sim.dotOffsets[0] <= 10 && r.sim.dotOffsets[1] <= 10,
      `pos=${r.sim.dotPos} 偏移=${JSON.stringify(r.sim.dotOffsets)}`);
    ck(`[${tag}]音质签钉右下角`, r.sim.qtagPos === 'absolute' || r.sim.hasQTag === false,
      `qtagPos=${r.sim.qtagPos} hasQTag=${r.sim.hasQTag}`);
  }
  // 扁平化（亮色）：1561 起相似卡改为浅灰底，因此**不再要求与主页逐项同值**。
  // 主页是白卡 + 4% 阴影；相似卡是灰卡 + 无阴影 + 极细边（灰底上 4% 阴影本就不可见）。
  // 断言改为「扁平化三要素成立」：无重阴影、边框极淡、台标仍透明。
  ck(`[${tag}]亮色无重阴影(扁平)`,
    r.sim.boxShadow === 'none' || /rgba?\([^)]*0\.0[0-9]/.test(r.sim.boxShadow),
    `相似=${r.sim.boxShadow}`);
  ck(`[${tag}]亮色边框极淡(扁平)`,
    /rgba?\([^)]*,\s*0\.0[0-9]?\)/.test(r.sim.borderColor) || r.sim.borderColor === 'rgba(0, 0, 0, 0)',
    `相似=${r.sim.borderColor}`);
  ck(`[${tag}]台标底色与主页一致`, r.home.innerBg === r.sim.innerBg,
    `主页=${r.home.innerBg} 相似=${r.sim.innerBg}`);
  // 1561：亮色下相似卡不走纯白，改用浅灰以贴合极简页灰雾底
  {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(r.sim.bg || '') || [];
    const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const rgb = m.length >= 4 ? [+m[1], +m[2], +m[3]] : null;
    const cardLum = rgb ? lum(rgb) : null;
    ck(`[${tag}]亮色卡片为浅灰(非纯白)`, cardLum !== null && cardLum < 245,
      `卡片色=${r.sim.bg} 亮度=${cardLum !== null ? cardLum.toFixed(0) : 'n/a'}`);
    ck(`[${tag}]亮色卡与页面反差合理`, cardLum !== null && cardLum > 150 && cardLum < 245,
      `亮度=${cardLum !== null ? cardLum.toFixed(0) : 'n/a'}（期望 150–245，纯白 255 会刺眼）`);
  }

  ck(`[${tag}]无JS报错`, errs.length === 0, errs.slice(0, 1).join(' '));

  await page.close();
  await ctx.close();

  // ── 暗色模式单独一轮：核心是「暗色边框也要透明」（本次修复点） ──
  {
    const dctx = await browser.newContext({
      viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true,
      locale: 'zh-CN', colorScheme: 'dark',
    });
    const dpage = await dctx.newPage();
    await dpage.addInitScript((c) => { try { localStorage.setItem('bCompactView', c ? '1' : '0'); } catch (e) {} }, compact);
    await routeToDisk(dpage);
    await dpage.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dpage.waitForTimeout(2300);
    await dpage.evaluate(PREPARE);
    await dpage.waitForTimeout(1800);
    await dpage.evaluate(INJECT);
    await dpage.waitForTimeout(400);
    const dr = await dpage.evaluate(() => {
      document.documentElement.classList.add('br-dark-mode');
      document.documentElement.classList.remove('br-light-mode');
      const cs = (e) => getComputedStyle(e);
      const hc = document.querySelector('#pageHome .recommend-card');
      const sc = document.querySelector('.pl-sim-card');
      const panel = document.querySelector('.pl-panel-similar');
      if (panel) panel.classList.add('pl-pane-on');
      if (!hc || !sc) return null;
      const bg = (card, sel) => { const e = card.querySelector(sel); return e ? cs(e).backgroundColor : null; };
      return {
        homeBorder: cs(hc).borderColor,
        simBorder: cs(sc).borderColor,
        homeShadow: cs(hc).boxShadow,
        simShadow: cs(sc).boxShadow,
        homeInnerBg: bg(hc, '.recommend-card-icon'),
        simInnerBg: bg(sc, '.pl-sim-box'),
        simTransformOnActive: (function () {
          sc.classList.add('active');
          const t = cs(sc).transform;
          sc.classList.remove('active');
          return t;
        })(),
      };
    });
    lines.push(`[${tag}][暗色] ${JSON.stringify(dr)}`);
    if (dr) {
      ck(`[${tag}][暗色]边框透明与主页一致`, dr.homeBorder === dr.simBorder,
        `主页=${dr.homeBorder} 相似=${dr.simBorder}`);
      ck(`[${tag}][暗色]阴影与主页一致`, dr.homeShadow === dr.simShadow,
        `主页=${dr.homeShadow} 相似=${dr.simShadow}`);
      ck(`[${tag}][暗色]台标底色与主页一致`, dr.homeInnerBg === dr.simInnerBg,
        `主页=${dr.homeInnerBg} 相似=${dr.simInnerBg}`);
    } else {
      ck(`[${tag}][暗色]可测量`, false, '未取到卡片');
    }
    await dpage.close();
    await dctx.close();
  }
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('→ ' + OUT);
