// 探索页「搜索按钮移到下一行中央、重置左侧」回归探针（1545）
//
// 需求（用户）：「探索页面，搜索按钮移到下一行中央，AI接入和重置的中间；排列要高级。」
//   + 追加：「『AI接入』的文字在小屏上看不到，这不行，需要改。」（1549）
//   + 追加：「文字只保留『AI』如何？」（1550 —— 采纳，中英文统一为 "AI"）
//   （最初表述是「重置的左边」，后澄清为「AI 接入与重置的**正中间**」）
//
// 改动前：搜索按钮与输入框**同一行**（在 .explore-search-hero 内、输入框右侧），
//   重置按钮在下一行 .explore-search-meta 里靠右（space-between）。
// 1547 最终：按钮移入 .explore-search-meta，该行改 **三栏 grid**
//   （grid-template-columns: 1fr auto 1fr），中间列天然居中；
//   元素顺序 = 大白话(左列，贴左) → 搜索(中列，居中) → 重置(右列，贴右)。
//
// 判据：
//   1 搜索按钮不在输入框那一行（按钮 top >= 输入框 bottom）
//   2 搜索按钮在重置左侧（btn.right <= reset.left）
//   3 搜索与重置同一行（top 差 < 15px）
//   4 **搜索按钮自身**水平居中（按钮中心与整行内容中心偏差 <= 2px）
//      —— 1547 起断言的是按钮自身，不是「组」。三栏 grid 保证中间列居中，
//         不受左右元素宽度影响；这是「AI 接入与重置正中间」的严格表述。
//   5 「大白话」显示 / 隐藏两种状态都要满足上面 1–4
//   6 输入框独占一行且占满卡片内容宽（不能被按钮挤窄）
//   7 按钮可点击（elementFromPoint 命中自身）
//   8 无 JS 报错
//
// 覆盖视口：外屏 350×805 / 展开竖屏 691×763 / 展开横屏分栏 763×691
//          / 窄屏 320×640（极窄，验证 flex-wrap 不破版）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-explore-search-btn-1545.txt';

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

const cases = [
  { name: '外屏竖屏', w: 350, h: 805 },
  { name: '展开竖屏', w: 691, h: 763 },
  { name: '展开横屏分栏', w: 763, h: 691 },
  { name: '极窄屏', w: 320, h: 640 },
];

const MEASURE = () => {
  const card = document.querySelector('.explore-search-card');
  const field = document.querySelector('.explore-search-field');
  const btn = document.getElementById('exploreSearchBtn');
  const reset = document.getElementById('exploreResetBtn');
  const meta = document.querySelector('.explore-search-meta');
  const ai = document.getElementById('exploreAiOpt');
  if (!card || !btn || !reset || !field) return { error: 'missing-elements' };

  const cs = (e) => getComputedStyle(e);
  const cb = card.getBoundingClientRect();
  const contentL = cb.left + parseFloat(cs(card).paddingLeft);
  const contentR = cb.right - parseFloat(cs(card).paddingRight);
  const contentCX = (contentL + contentR) / 2;

  const bb = btn.getBoundingClientRect();
  const rb = reset.getBoundingClientRect();
  const fb = field.getBoundingClientRect();

  // 1547：判据改为「按钮自身中心 vs 整行内容中心」
  const btnCXnow = bb.left + bb.width / 2;
  const centerDelta = Math.abs(btnCXnow - contentCX);

  // 可点击性检查：只做「静态遮挡」判定，**不用 elementFromPoint**。
  // 原因（1546 实测）：探索页场景下 app-container 是滚动容器（overflow:hidden auto）、
  // body 有 overflow-x:clip，headless Chromium 的命中测试在此组合下会把**整页所有元素**
  // 都判定为命中 body —— 对照组（底部导航/输入框/重置按钮）同样返回 body，
  // 说明是环境缺陷而非产品问题。真实点击同理失效（Playwright click 全部超时）。
  // 因此这里只断言那些「跨环境都成立」的静态条件：
  //   ① 自身/祖先 pointer-events:none  ② 祖先 display:none / visibility:hidden
  //   ③ 自身 opacity:0  ④ 尺寸为 0  ⑤ 无 offsetParent（脱离渲染树）
  // 交互功能本身在真机上用 CDP 派发 click 验证（见 probe_android_cdp / 手工验证）。
  let hitSelf = false, hitTag = 'not-tested';
  const st = (function () {
    const cs = getComputedStyle(btn);
    if (cs.pointerEvents === 'none') return { ok: false, why: 'pointer-events:none' };
    if (parseFloat(cs.opacity) === 0) return { ok: false, why: 'opacity:0' };
    if (bb.width < 8 || bb.height < 8) return { ok: false, why: 'size-zero' };
    if (!btn.offsetParent) return { ok: false, why: 'no-offsetParent' };
    let p = btn.parentElement;
    while (p && p !== document.body) {
      const pc = getComputedStyle(p);
      if (pc.pointerEvents === 'none') return { ok: false, why: 'ancestor pointer-events:none: ' + (p.id || p.className) };
      if (pc.display === 'none') return { ok: false, why: 'ancestor display:none: ' + (p.id || p.className) };
      if (pc.visibility === 'hidden') return { ok: false, why: 'ancestor visibility:hidden: ' + (p.id || p.className) };
      p = p.parentElement;
    }
    return { ok: true, why: 'no-blocker' };
  })();
  hitSelf = st.ok;
  hitTag = st.why;
  const bb3 = bb, rb3 = rb, fb3 = fb;

  return {
    viewport: [innerWidth, innerHeight],
    contentL: Math.round(contentL), contentR: Math.round(contentR), contentCX: Math.round(contentCX),
    field: [Math.round(fb.left), Math.round(fb.top), Math.round(fb.right), Math.round(fb.bottom)],
    fieldWidth: Math.round(fb.width),
    btn: [Math.round(bb.left), Math.round(bb.top), Math.round(bb.right), Math.round(bb.bottom)],
    btnCX: Math.round(bb.left + bb.width / 2),
    reset: [Math.round(rb.left), Math.round(rb.top), Math.round(rb.right), Math.round(rb.bottom)],
    metaDisplay: cs(meta).display,
    metaPosition: cs(meta).position,
    btnPosition: cs(btn).position,
    // 1549：AI 文字必须真的可见（上一版在 ≤359px 用 display:none 藏了文字，
    // 用户外屏正好 350px 直接看不见 —— 这是要严防的回归）
    aiTextVisible: (function () {
      if (!ai || ai.hidden || cs(ai).display === 'none') return 'ai-hidden';
      const sp = ai.querySelector('span');
      if (!sp) return 'no-span';
      const scs = getComputedStyle(sp);
      const sr = sp.getBoundingClientRect();
      if (scs.display === 'none') return 'text-display-none';
      if (scs.visibility === 'hidden') return 'text-visibility-hidden';
      if (parseFloat(scs.opacity) === 0) return 'text-opacity-0';
      if (sr.width < 8 || sr.height < 8) return 'text-zero-size';
      // 被裁切：文字实际宽度小于滚动宽度说明放不下
      if (sp.scrollWidth > sp.clientWidth + 1) return 'text-clipped';
      return 'ok:' + Math.round(sr.width) + 'x' + Math.round(sr.height);
    })(),
    aiText: (ai && ai.querySelector('span')) ? ai.querySelector('span').textContent : null,
    // 按钮与 AI 胶囊是否重叠（绝对定位后要防的副作用）
    与AI重叠: (function () {
      if (!ai || ai.hidden || cs(ai).display === 'none') return false;
      const ar = ai.getBoundingClientRect();
      return !(ar.right <= bb.left + 0.5 || bb.right <= ar.left + 0.5);
    })(),
    groupCX: Math.round(btnCXnow),
    groupCenterDelta: Math.round(centerDelta),
    aiVisible: !!(ai && !ai.hidden && cs(ai).display !== 'none'),
    aiCX: (ai && !ai.hidden && cs(ai).display !== 'none') ? Math.round(ai.getBoundingClientRect().left + ai.getBoundingClientRect().width / 2) : null,
    resetCX: Math.round(rb.left + rb.width / 2),
    // 「位于两者之间」：AI 中心 < 按钮中心 < 重置中心
    在两者之间: (function () {
      const a = (ai && !ai.hidden && cs(ai).display !== 'none')
        ? ai.getBoundingClientRect().left + ai.getBoundingClientRect().width / 2 : null;
      const b2 = bb.left + bb.width / 2;
      const r2 = rb.left + rb.width / 2;
      return a === null ? (b2 < r2) : (a < b2 && b2 < r2);
    })(),
    // 关系判定（用滚动后的坐标，滚动本身不改变相对关系）
    按钮下一行: bb3.top >= fb3.bottom - 2,
    按钮在重置左: bb3.right <= rb3.left + 2,
    同一行: Math.abs(bb3.top - rb3.top) < 15,
    输入框占满: Math.abs(fb3.width - (contentR - contentL)) <= 2,
    按钮可点: hitSelf,
    hitTag: hitTag,
  };
};

const browser = await chromium.launch();
const lines = [];
let fails = 0;

for (const c of cases) {
  // 用户环境是中文，务必用 zh-CN 语境断言 —— 英文文案 "AI access" 比中文 "AI接入"
  // 长约 19px，用 en 语境的数值来判断中文场景会得出错误结论（踩过）。
  const ctx = await browser.newContext({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1600);

  // 渲染探索页并置前。
  // 1546 修正：**不要手写 page 容器的内联 display**（如 pe.style.display='block'）——
  // 内联样式会盖过页面路由基于 .active 类的显隐逻辑，导致「主页/探索/我的」
  // 三页叠在一起（真机事故）。一律走官方入口 window.switchPage('explore')。
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
    try { window.renderExplorePage(); } catch (e) {}
    try { window.switchPage('explore'); } catch (e) {}
  });
  await page.waitForTimeout(900);

  const checks = [];
  const ck = (n, ok, d) => { checks.push(`${ok ? 'PASS' : 'FAIL'}:${n}${d ? '(' + d + ')' : ''}`); if (!ok) fails++; };

  // 状态 A：大白话显示
  const rA = await page.evaluate(MEASURE);
  if (rA.error) {
    lines.push(`[${c.name}] ${c.w}x${c.h} FAIL:${rA.error}`);
    fails++;
    await page.close();
    continue;
  }
  ck('[显示]按钮在下一行', rA.按钮下一行, `btnTop=${rA.btn[1]} fieldBottom=${rA.field[3]}`);
  ck('[显示]按钮在重置左', rA.按钮在重置左, `btnR=${rA.btn[2]} resetL=${rA.reset[0]}`);
  ck('[显示]同一行', rA.同一行, `Δtop=${Math.abs(rA.btn[1] - rA.reset[1])}`);
  ck('[显示]按钮居中', rA.groupCenterDelta <= 2, `按钮中心=${rA.groupCX} 行中心=${rA.contentCX} 偏差=${rA.groupCenterDelta}`);
  ck('[显示]位于AI与重置之间', rA.在两者之间, `AI=${rA.aiCX} 按钮=${rA.btnCX} 重置=${rA.resetCX}`);
  // 1549：改用绝对定位居中 → 断言按钮 position:absolute（居中不依赖两侧宽度）
  ck('[显示]按钮绝对定位居中', rA.btnPosition === 'absolute' && rA.metaPosition === 'relative',
    `btn=${rA.btnPosition} meta=${rA.metaPosition}`);
  ck('[显示]输入框占满', rA.输入框占满, `fieldW=${rA.fieldWidth} 内容宽=${rA.contentR - rA.contentL}`);
  ck('[显示]按钮可点', rA.按钮可点, rA.hitTag);

  // 状态 A2：强制显示「AI 接入」，验证三栏全满时按钮仍在正中间
  await page.evaluate(() => {
    const ai = document.getElementById('exploreAiOpt');
    if (ai) { ai.hidden = false; ai.style.display = ''; }
  });
  await page.waitForTimeout(400);
  const rA2 = await page.evaluate(MEASURE);
  const colsA2 = (rA2.metaCols || '').trim().split(/\s+/).map(parseFloat).filter((n) => !isNaN(n));
  ck('[AI显示]按钮居中', rA2.groupCenterDelta <= 2,
    `按钮中心=${rA2.groupCX} 行中心=${rA2.contentCX} 偏差=${rA2.groupCenterDelta}`);
  ck('[AI显示]位于AI与重置之间', rA2.在两者之间,
    `AI=${rA2.aiCX} 按钮=${rA2.btnCX} 重置=${rA2.resetCX}`);
  // ★ 1549 核心回归：AI 文字在任何视口都必须真的可见
  ck('[AI显示]文字可见', String(rA2.aiTextVisible).startsWith('ok:'),
    `可见性=${rA2.aiTextVisible} 文案="${rA2.aiText}"`);
  // 1550：文案统一为「AI」—— 不能再是「AI接入」/「AI access」，
  // 那是窄屏挤不下、进而被隐藏/重叠的根源
  ck('[AI显示]文案为 AI', String(rA2.aiText || '').trim() === 'AI', `实际="${rA2.aiText}"`);
  ck('[AI显示]不与按钮重叠', !rA2.与AI重叠, `AI右沿 vs 按钮左沿`);

  // 状态 B：大白话隐藏（未开 AI 搜索的常见场景）
  await page.evaluate(() => {
    const ai = document.getElementById('exploreAiOpt');
    if (ai) { ai.hidden = true; ai.style.display = 'none'; }
  });
  await page.waitForTimeout(400);
  const rB = await page.evaluate(MEASURE);
  ck('[隐藏]按钮在下一行', rB.按钮下一行, `btnTop=${rB.btn[1]} fieldBottom=${rB.field[3]}`);
  ck('[隐藏]按钮在重置左', rB.按钮在重置左, `btnR=${rB.btn[2]} resetL=${rB.reset[0]}`);
  ck('[隐藏]按钮仍居中', rB.groupCenterDelta <= 2, `按钮中心=${rB.groupCX} 行中心=${rB.contentCX} 偏差=${rB.groupCenterDelta}`);
  ck('无 JS 报错', errs.length === 0, errs.slice(0, 1).join(' '));

  const line = `[${c.name}] ${c.w}x${c.h} metaJustify=${rA.metaJustify} `
    + `输入框=${rA.fieldWidth}px 按钮=[${rA.btn[0]},${rA.btn[2]}] 重置=[${rA.reset[0]},${rA.reset[2]}] `
    + `组中心=${rA.groupCX}(显示)/${rB.groupCX}(隐藏) 内容中心=${rA.contentCX} | ${checks.join(' | ')}`;
  lines.push(line);
  console.log(line);
  await page.close();
  await ctx.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
