// 迷你播放栏「台名滚动」回归探针（1550）
//
// 需求（用户）：「迷你播放栏上的电台名称滚动没有了。修一下」
//
// 根因（实测）：styles.css:7878 有
//   `.spp-mini.playing .spp-mini-text { animation: none !important; }`
//   把滚动动画整个关掉了（1453 界面审计为「台名不跑马」所加）。
//   且同一提交给 .spp-mini-text 加了 overflow:hidden + text-overflow:ellipsis，
//   而旧滚动机制依赖 padding-left:100% —— 文字会被自身裁掉，
//   所以单纯删掉 animation:none 也滚不起来。
//
// 现方案：
//   · JS（station-player-page.js `_syncMiniMarquee`）只判断「文本是否真的超出」，
//     超出才打 .spp-scrolling，并写入 --spp-scroll-dist（= -溢出宽度）/ --spp-scroll-dur；
//   · 动画交给 CSS，并由 .spp-mini.playing 门控；
//   · 尊重 prefers-reduced-motion。
//
// 判据：
//   1 长台名（远超容器宽）→ 有 .spp-scrolling、有 --spp-scroll-dist/dur、animationName 正确
//   2 位移量 == 溢出宽度（|dist| == 文本自然宽 - 容器宽，±2px）
//   3 短台名 → **无** .spp-scrolling、animation 为 none（不空转）
//   4 非播放态（去掉 .playing）→ animation 为 none（门控生效）
//   5 文本未被裁成 ellipsis 空显示（滚动时要 overflow:visible、text-overflow:clip）
//   6 台名改写后自动重算（MutationObserver 生效）
//   7 prefers-reduced-motion 下不滚动
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-mini-marquee-1550.txt';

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
  const txt = document.getElementById('sppMiniText');
  const mini = txt ? txt.closest('.spp-mini') : null;
  const box = txt ? txt.parentElement : null;
  if (!txt || !mini || !box) return { error: 'missing' };
  const cs = getComputedStyle(txt);
  return {
    text: txt.textContent,
    hasScrolling: txt.classList.contains('spp-scrolling'),
    miniPlaying: mini.classList.contains('playing'),
    animName: cs.animationName,
    animDur: cs.animationDuration,
    dist: cs.getPropertyValue('--spp-scroll-dist').trim(),
    overflow: cs.overflow,
    textOverflow: cs.textOverflow,
    textAlign: cs.textAlign,
    boxW: Math.round(box.clientWidth),
    naturalW: Math.round(txt.scrollWidth),
  };
};

const browser = await chromium.launch();
const lines = [];
let fails = 0;

const run = async (label, viewport, prep) => {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  });
  await prep(page);
  await page.waitForTimeout(500);
  const r = await page.evaluate(MEASURE);
  r.errs = errs;
  lines.push(`[${label}] ${JSON.stringify(r)}`);
  console.log(`[${label}] 滚动=${r.hasScrolling} anim=${r.animName} dist=${r.dist} 容器=${r.boxW} 文本=${r.naturalW} 溢出=${r.naturalW - r.boxW} dur=${r.animDur}`);
  // 不立即关闭：A 组还要用它采样动画推进；统一在断言后关闭
  r._page = page; r._ctx = ctx;
  return r;
};

const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};
const setText = (t) => `(() => {
  const txt = document.getElementById('sppMiniText');
  const mini = txt.closest('.spp-mini');
  mini.classList.add('playing');
  txt.textContent = ${JSON.stringify(t)};
})()`;

// A. 长台名 → 应滚动
const A = await run('长台名', { width: 350, height: 805 }, async (page) => {
  await page.evaluate(setText('中央人民广播电台中国之声经济之声音乐之声特别节目'));
});
const pA = A._page;
ck('长名-有滚动标记', A.hasScrolling === true, `class=${A.hasScrolling}`);
ck('长名-动画生效', /spp-mini-scroll-x/.test(A.animName), `anim=${A.animName}`);
const ofA = A.naturalW - A.boxW;
const distA = Math.abs(parseFloat(A.dist) || 0);
ck('长名-位移=溢出宽', Math.abs(distA - ofA) <= 2, `dist=${distA} 溢出=${ofA}`);
ck('长名-滚动时不被ellipsis裁', A.overflow === 'visible' && A.textOverflow === 'clip', `overflow=${A.overflow} textOverflow=${A.textOverflow}`);
// ★ 关键：必须真的在动，且开头的静默期不能过长
// （曾把首尾停顿设成 8%，配合 18–24s 时长等于静止 1.4–1.7s，观感上像「根本没滚」）
{
  const t1 = await pA.evaluate(() => getComputedStyle(document.getElementById('sppMiniText')).transform);
  await pA.waitForTimeout(1600);
  const t2 = await pA.evaluate(() => getComputedStyle(document.getElementById('sppMiniText')).transform);
  ck('长名-动画确实推进', t1 !== t2, `t1=${t1} t2=${t2}`);
  const durS = parseFloat(A.animDur) || 0;
  // 1.6s 应已明显走过停顿区（2% × durS 通常 < 0.4s）
  ck('长名-开头静默不过长', durS > 0 && 0.02 * durS < 0.6, `时长=${durS}s 停顿≈${(0.02*durS).toFixed(2)}s`);
}
await A._page.close(); await A._ctx.close();

// 其余组测完即关（避免上下文堆积）
for (const grp of []) { /* placeholder */ }

// B. 短台名 → 不滚
const B = await run('短台名', { width: 350, height: 805 }, async (page) => {
  await page.evaluate(setText('中国之声'));
});
ck('短名-无滚动标记', B.hasScrolling === false, `class=${B.hasScrolling}`);
ck('短名-动画为none', B.animName === 'none', `anim=${B.animName}`);

// C. 长名但非播放态 → 门控关闭
const C = await run('长名-未播放', { width: 350, height: 805 }, async (page) => {
  await page.evaluate(`(() => {
    const txt = document.getElementById('sppMiniText');
    txt.closest('.spp-mini').classList.remove('playing');
    txt.textContent = '中央人民广播电台中国之声经济之声音乐之声特别节目';
  })()`);
});
ck('未播放-动画为none', C.animName === 'none', `anim=${C.animName} playing=${C.miniPlaying}`);

// D. 台名改写后重算（MutationObserver）
const D = await run('改写后重算', { width: 350, height: 805 }, async (page) => {
  await page.evaluate(setText('中国之声'));
  // 先确认短名不滚
  await page.waitForTimeout(300);
  // 再改成超长名，应自动开始滚
  await page.evaluate(`(() => {
    document.getElementById('sppMiniText').textContent = '中央人民广播电台中国之声经济之声音乐之声特别节目';
  })()`);
});
ck('改写后自动开始滚动', D.hasScrolling === true && /spp-mini-scroll-x/.test(D.animName),
  `class=${D.hasScrolling} anim=${D.animName}`);

// E. 宽屏（内屏）短名仍不滚
const E = await run('内屏-短名', { width: 691, height: 763 }, async (page) => {
  await page.evaluate(setText('中国之声'));
});
ck('宽屏短名-不滚', E.hasScrolling === false, `class=${E.hasScrolling}`);

// F. prefers-reduced-motion 下不滚
{
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true,
    locale: 'zh-CN', reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  });
  await page.evaluate(setText('中央人民广播电台中国之声经济之声音乐之声特别节目'));
  await page.waitForTimeout(500);
  const r = await page.evaluate(MEASURE);
  lines.push(`[减少动效] ${JSON.stringify(r)}`);
  ck('减少动效-不滚动', r.animName === 'none', `anim=${r.animName}`);
  await page.close();
  await ctx.close();
}

ck('无 JS 报错', [A, B, C, D, E].every((x) => x.errs && x.errs.length === 0),
  [A, B, C, D, E].map((x) => (x.errs || []).join(';')).filter(Boolean).slice(0, 2).join(' | '));

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(`\nFAILS=${fails}`);
console.log('PROBE_DONE -> ' + OUT);
