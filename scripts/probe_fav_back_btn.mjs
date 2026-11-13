// 收藏页「← 主页」返回按钮回归探针（1553）
//
// 需求（用户）：「收藏页面，没有了回主页的按钮。」
//
// 根因（实测）：按钮元素本身存在、display:block、visibility:visible，
//   但 rect = [0, 86, 24, 44] —— **宽仅 24px**，且 textContent 为**空字符串**。
//   i18n-manager 的 applyTranslations 里 `el.textContent = t.favBackHome`
//   而 favBackHome **只在英文块定义过**（'← Home'），中文块缺失 →
//   t('favBackHome') 返回 undefined → 文字被写成 '' → 按钮塌成窄条，
//   视觉上等于「没有返回按钮」。
//
// 判据：
//   1 收藏页返回按钮 display≠none、可见
//   2 按钮文字非空，且含「主页」/「Home」（随语言）
//   3 按钮宽度足以容纳文字（≥ 56px），不能被压成窄条
//   4 按钮点击后回到推荐视图（功能可用，不只是显示）
//   5 推荐视图下按钮应隐藏（不误显）
//   6 中英双语都要成立（favBackHome 两套文案都在）
//   7 全站 i18n 键中英齐备性抽检：中文块已有的键里，英文块不应缺失
//      （本次 bug 的反向版本；只报警不阻断，因为部分键允许单语言）
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-fav-back-btn-1553.txt';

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

const SNAP = () => {
  const btn = document.getElementById('favBackBtn');
  const tabs = document.getElementById('categoryTabs');
  const cs = (e) => (e ? getComputedStyle(e) : null);
  const r = btn ? btn.getBoundingClientRect() : null;
  return {
    exists: !!btn,
    text: btn ? (btn.textContent || '').trim() : null,
    display: btn ? cs(btn).display : null,
    visibility: btn ? cs(btn).visibility : null,
    width: r ? Math.round(r.width) : null,
    height: r ? Math.round(r.height) : null,
    left: r ? Math.round(r.left) : null,
    tabsDisplay: tabs ? cs(tabs).display : null,
    category: (typeof window.getCurrentCategory === 'function') ? window.getCurrentCategory() : '?',
  };
};

const browser = await chromium.launch();
const lines = [];
let fails = 0;
const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};

for (const loc of ['zh-CN', 'en-US']) {
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: loc,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2200);
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
  });
  await page.waitForTimeout(600);

  const tag = loc === 'zh-CN' ? '中文' : '英文';

  // 推荐视图：按钮应隐藏
  await page.evaluate(() => { try { window.switchPage('home'); window.switchCategory('recommend'); } catch (e) {} });
  await page.waitForTimeout(900);
  const rec = await page.evaluate(SNAP);
  ck(`[${tag}]推荐视图-按钮隐藏`, rec.display === 'none', `display=${rec.display}`);

  // 收藏视图：按钮应可见 + 有文字 + 够宽
  await page.evaluate(() => { try { window.switchCategory('favorites'); } catch (e) {} });
  await page.waitForTimeout(1100);
  const fav = await page.evaluate(SNAP);
  lines.push(`[${tag}]收藏视图 ${JSON.stringify(fav)}`);
  ck(`[${tag}]收藏视图-按钮可见`, fav.display !== 'none' && fav.visibility === 'visible',
    `display=${fav.display} visibility=${fav.visibility}`);
  ck(`[${tag}]收藏视图-文字非空`, !!fav.text && fav.text.length > 0, `文字="${fav.text}"`);
  ck(`[${tag}]收藏视图-含主页字样`,
    loc === 'zh-CN' ? /主页/.test(fav.text || '') : /home/i.test(fav.text || ''),
    `文字="${fav.text}"`);
  ck(`[${tag}]收藏视图-宽度足够`, (fav.width || 0) >= 56, `宽=${fav.width}px（塌成 24px 是历史 bug）`);

  // 功能：点击后回到推荐视图
  const back = await page.evaluate(() => {
    const btn = document.getElementById('favBackBtn');
    if (!btn) return { err: 'no-btn' };
    btn.click();
    return { clicked: true };
  });
  await page.waitForTimeout(900);
  const after = await page.evaluate(SNAP);
  ck(`[${tag}]点击后回到推荐`, after.category === 'recommend', `分类=${after.category}`);
  ck(`[${tag}]无 JS 报错`, errs.length === 0, errs.slice(0, 1).join(' '));

  await page.close();
  await ctx.close();
}

// i18n 抽检：**改用运行时实测**，不做源码正则分析。
// 原因：源码里语言块缩进不同、一行并列多个键、文本内容还可能含 "word:" 形态，
// 正则怎么做都会误报（本项目已实测踩过两次：先漏 17 个、后多 53 个）。
// 判据只针对「用户实际能看到」的那几个关键文案，用 t() 的真实返回值验证。
{
  const ctx = await browser.newContext({ viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN' });
  const page = await ctx.newPage();
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  const r = await page.evaluate(() => {
    const t = window.t || ((k) => k);
    const probe = (k) => {
      let v;
      try { v = t(k); } catch (e) { v = 'THROW:' + e.message; }
      // t() 未命中时通常原样返回键名
      return { key: k, val: v, ok: typeof v === 'string' && v.length > 0 && v !== k };
    };
    return {
      favBackHome: probe('favBackHome'),
      appTitle: probe('appTitle'),
      searchPlaceholder: probe('searchPlaceholder'),
      navHome: probe('navHome'),
    };
  });

  for (const [k, v] of Object.entries(r)) {
    ck(`[运行时]t('${k}') 有值`, v.ok, `返回="${v.val}"`);
  }
  await page.close();
  await ctx.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('→ ' + OUT);
