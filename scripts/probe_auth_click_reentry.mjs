/**
 * 探针 2：登录页「二次出现」场景命中测试
 *
 * 动机：首次冷启动登录页在 Chromium 与真实 WKWebView 均已验证可点。
 * 用户症状更可能出现在「登录页第二次出现」——例如先跳过登录进入极简页（.pl-view 全屏 z=15000）、
 * 或手动 logout 后再次弹登录卡。此时若 .pl-view / .pl-pane-on 命中层残留，
 * 就会出现「卡片在、按钮点不动」。
 *
 * 场景：
 *  A 基准：清存储 → 冷启动登录页 → 命中测试
 *  B 极简页后：进入纯收听页 → 关闭 → 再 showLogin() → 命中测试
 *  C 登出后：设置跳过标记进入主页 → window.logout() → 命中测试
 *
 * 输出：docs/PROBE-auth-click-reentry.txt
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'www');
const PORT = 8097;
const OUT = path.join(ROOT, 'docs', 'PROBE-auth-click-reentry.txt');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const fp = path.join(WWW, p);
      if (!fp.startsWith(WWW) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(PORT, '127.0.0.1', () => resolve(srv));
  });
}

const HIT = () => {
  const d = (el) => {
    if (!el) return 'null';
    if (el === document.documentElement) return 'HTML';
    if (el === document.body) return 'BODY';
    const cs = getComputedStyle(el);
    const id = el.id ? '#' + el.id : '';
    const cls = (el.className && typeof el.className === 'string') ? '.' + el.className.trim().split(/\s+/).join('.') : '';
    return el.tagName.toLowerCase() + id + cls + ` [z=${cs.zIndex} pe=${cs.pointerEvents} op=${cs.opacity} pos=${cs.position}]`;
  };
  const out = { iw: innerWidth, ih: innerHeight, htmlCls: document.documentElement.className, bodyCls: document.body.className };
  const ovs = document.querySelectorAll('.br-auth-overlay');
  out.overlayCount = ovs.length;
  out.overlays = [...ovs].map((o) => {
    const cs = getComputedStyle(o); const r = o.getBoundingClientRect();
    return { id: o.id, cls: o.className, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], disp: cs.display, op: cs.opacity, pe: cs.pointerEvents, z: cs.zIndex };
  });
  const plv = document.querySelector('.pl-view');
  if (plv) {
    const cs = getComputedStyle(plv); const r = plv.getBoundingClientRect();
    out.plView = { cls: plv.className, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], op: cs.opacity, pe: cs.pointerEvents, z: cs.zIndex, inert: plv.hasAttribute('inert') };
    out.plPaneOn = [...plv.querySelectorAll('.pl-pane-on')].map((p) => {
      const c2 = getComputedStyle(p); return { cls: p.className, pe: c2.pointerEvents, op: c2.opacity };
    });
  }
  const skip = document.querySelector('.auth-skip-btn');
  const submit = document.getElementById('authSubmitBtn');
  out.hits = {};
  const hit = (el, label) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const st = document.elementsFromPoint(x, y);
    out.hits[label] = { xy: [Math.round(x), Math.round(y)], rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], top: d(st[0]), stack: st.slice(0, 5).map(d) };
  };
  hit(skip, 'skip');
  hit(submit, 'submit');
  const c = document.getElementById('authCard');
  if (c) { const r = c.getBoundingClientRect(); out.card = [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }
  return out;
};

const main = async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 466, height: 678 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  let report = '';

  const goto = async (label) => {
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3500);
    let res; try { res = await page.evaluate(HIT); } catch (e) { res = { error: e.message }; }
    report += `\n===== ${label} =====\n` + JSON.stringify(res, null, 2) + '\n';
    console.log(`[${label}] overlays=${res?.overlayCount} plView=${res?.plView ? res.plView.cls : 'none'} skipTop=${res?.hits?.skip?.top?.slice(0, 60)}`);
    return res;
  };

  // A 基准
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  await goto('A 基准：清存储冷启动登录页');

  // B 极简页后回到登录页
  await page.evaluate(() => { try { window.PureListen && window.PureListen.open && window.PureListen.open(); } catch (e) {} });
  await page.waitForTimeout(1500);
  report += '\n----- B 中间态：极简页已打开 -----\n' + JSON.stringify(await page.evaluate(HIT), null, 2) + '\n';
  await page.evaluate(() => {
    try { if (window.PureListen && window.PureListen.close) window.PureListen.close(); } catch (e) {}
    try { window.showLogin && window.showLogin(); } catch (e) {}
  });
  await page.waitForTimeout(1800);
  {
    let res; try { res = await page.evaluate(HIT); } catch (e) { res = { error: e.message }; }
    report += '\n===== B 极简页关闭后重弹登录页 =====\n' + JSON.stringify(res, null, 2) + '\n';
    console.log(`[B 重弹] overlays=${res?.overlayCount} plView=${res?.plView ? res.plView.cls : 'none'} skipTop=${res?.hits?.skip?.top?.slice(0, 60)}`);
  }

  // C 登出后
  await page.evaluate(() => { try { localStorage.setItem('brLoginSkipped', String(Date.now())); localStorage.setItem('brUserToken', 'dummy-token-for-logout-test'); } catch (e) {} });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(3000);
  await page.evaluate(() => { try { window.logout && window.logout(); } catch (e) {} });
  await page.waitForTimeout(2500);
  {
    let res; try { res = await page.evaluate(HIT); } catch (e) { res = { error: e.message }; }
    report += '\n===== C logout 后重弹登录页 =====\n' + JSON.stringify(res, null, 2) + '\n';
    console.log(`[C 登出后] overlays=${res?.overlayCount} plView=${res?.plView ? res.plView.cls : 'none'} skipTop=${res?.hits?.skip?.top?.slice(0, 60)}`);
  }

  report += `\nerrs(${errs.length}): ${JSON.stringify(errs.slice(0, 8))}\n`;
  await browser.close(); srv.close();
  fs.writeFileSync(OUT, report, 'utf8');
  console.log('\n报告：' + OUT);
};

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
