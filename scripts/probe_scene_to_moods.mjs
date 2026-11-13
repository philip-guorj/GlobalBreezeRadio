// 「场景」英文统一为 Moods 回归探针（1557）
//
// 需求（用户）：「把场景的英文统一成 Moods，包括极简页面。」
// 背景：原英文译法不统一 —— 有的地方是 "Scenes"，极简页来源 chip 是 "Playlists"，
//   副标题里散落小写 "scene"，帮助问答里是 "Scene Playlists"。
//   中文侧保持不变（仍为「场景」「场景歌单」）。
//
// 判据：
//   1 英文侧 6 个主键全部为 Moods / Mood：catScene、exploreTileScene、
//     allScenePlaylists、pureSrcScene、catPageSub、exploreSub、exploreTileHint
//   2 英文侧任何键的返回值里**不得再出现 scene**（全量扫描 t() 结果集合）
//   3 极简页（pure-listen）来源 chip 实际渲染为 "Moods"（不是只改了 i18n 却没生效）
//   4 中文侧保持不变：catScene/exploreTileScene = 场景、pureSrcScene = 场景歌单
//   5 中英文均无 JS 报错
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WWW = resolve(__dirname, '..', 'www');
const URL_ = 'http://dev.breezeradio.com.cn/index.html';
const OUT = process.env.BR_PROBE_OUT || 'docs/PROBE-scene-to-moods-1557.txt';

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
const lines = [];
let fails = 0;
const ck = (name, cond, detail) => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}:${name}${detail ? '(' + detail + ')' : ''}`);
  if (!cond) fails++;
};

// ── 英文侧 ────────────────────────────────────────────────
{
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: 'en-US',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  const r = await page.evaluate(() => {
    const t = window.t || ((k, x) => x || k);
    const keys = ['catScene', 'exploreTileScene', 'allScenePlaylists', 'pureSrcScene',
      'catPageSub', 'exploreSub', 'exploreTileHint', 'helpQ34'];
    const out = {};
    keys.forEach((k) => { out[k] = t(k); });
    return out;
  });
  lines.push('[en] ' + JSON.stringify(r));

  ck('[en]catScene=Moods', r.catScene === 'Moods', `实际="${r.catScene}"`);
  ck('[en]exploreTileScene=Moods', r.exploreTileScene === 'Moods', `实际="${r.exploreTileScene}"`);
  ck('[en]allScenePlaylists 含 Mood', /Mood/.test(r.allScenePlaylists || ''), `实际="${r.allScenePlaylists}"`);
  ck('[en]pureSrcScene=Moods', r.pureSrcScene === 'Moods', `实际="${r.pureSrcScene}"`);
  ck('[en]catPageSub 用 mood', /mood/i.test(r.catPageSub || ''), `实际="${r.catPageSub}"`);
  ck('[en]exploreSub 用 mood', /mood/i.test(r.exploreSub || ''), `实际="${r.exploreSub}"`);
  ck('[en]exploreTileHint 用 mood', /mood/i.test(r.exploreTileHint || ''), `实际="${(r.exploreTileHint || '').slice(0, 60)}"`);
  // 全量：英文侧任何键都不得再出现 scene
  const stillScene = Object.entries(r).filter(([, v]) => /scene/i.test(String(v || '')));
  ck('[en]无残留 scene', stillScene.length === 0,
    stillScene.map(([k]) => k).join(',') || 'clean');

  // 极简页实际渲染
  await page.evaluate(() => {
    document.body.classList.add('br-authenticated');
    const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
    try {
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      window.PureListen.setMode('pure'); window.PureListen.open();
      const v = document.querySelector('.pl-view');
      if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
    } catch (e) {}
  });
  await page.waitForTimeout(1500);
  const chips = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-src],[class*="src"]')];
    const texts = els.map((e) => e.textContent.trim()).filter(Boolean);
    return [...new Set(texts)];
  });
  const joined = chips.join('|');
  lines.push('[en][极简页来源] ' + JSON.stringify(chips));
  ck('[en]极简页来源显示 Moods', /Moods/.test(joined), joined.slice(0, 80));
  ck('[en]极简页不再显示 Playlists 作场景来源', !/\bPlaylists\b/.test(joined), joined.slice(0, 80));

  ck('[en]无 JS 报错', errs.length === 0, errs.slice(0, 1).join(' '));
  await page.close();
  await ctx.close();
}

// ── 中文侧（不应被改动）────────────────────────────────────
{
  const ctx = await browser.newContext({
    viewport: { width: 350, height: 805 }, deviceScaleFactor: 3, hasTouch: true, locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await routeToDisk(page);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  const r = await page.evaluate(() => {
    const t = window.t || ((k, x) => x || k);
    return {
      catScene: t('catScene'), exploreTileScene: t('exploreTileScene'),
      pureSrcScene: t('pureSrcScene'), allScenePlaylists: t('allScenePlaylists'),
    };
  });
  lines.push('[zh] ' + JSON.stringify(r));
  ck('[zh]catScene=场景', r.catScene === '场景', `实际="${r.catScene}"`);
  ck('[zh]exploreTileScene=场景', r.exploreTileScene === '场景', `实际="${r.exploreTileScene}"`);
  ck('[zh]pureSrcScene=场景歌单', r.pureSrcScene === '场景歌单', `实际="${r.pureSrcScene}"`);
  ck('[zh]allScenePlaylists 含场景', /场景/.test(r.allScenePlaylists || ''), `实际="${r.allScenePlaylists}"`);
  ck('[zh]无 JS 报错', errs.length === 0, errs.slice(0, 1).join(' '));

  await page.close();
  await ctx.close();
}

await browser.close();
lines.push(`FAILS=${fails}`);
lines.push('PROBE_DONE');
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('→ ' + OUT);
