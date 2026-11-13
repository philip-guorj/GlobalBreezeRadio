/**
 * 探针：登录页点击命中测试（Duo 视口）
 *
 * 目的：用户报告「Duo 上登录页点击没有反应 / 卡片在，按钮点不动」。
 * 静态排查已排除高 z-index 静态层、passive 手势拦截、inert 祖先。
 * 本探针在 Duo 实测视口下清空 localStorage（强制弹登录卡），
 * 用 document.elementsFromPoint() 直接取出「点击落点上的完整层栈」，
 * 并逐个列出祖先链的 z-index / pointer-events / opacity / display，
 * 以定位是否有透明层压顶或 pointer-events 异常。
 *
 * 只读诊断：不改产品代码，仅清理本浏览器上下文的 localStorage。
 *
 * 用法：node scripts/probe_auth_click.mjs
 * 输出：docs/PROBE-auth-click.txt
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'www');
const PORT = 8099;
const OUT = path.join(ROOT, 'docs', 'PROBE-auth-click.txt');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const fp = path.join(WWW, p);
      if (!fp.startsWith(WWW) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404); res.end('nf'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(PORT, '127.0.0.1', () => resolve(srv));
  });
}

/** 页面内执行的命中测试 */
const HIT_TEST = () => {
  const desc = (el) => {
    if (!el) return 'null';
    if (el === document.documentElement) return 'HTML';
    if (el === document.body) return 'BODY';
    const cs = getComputedStyle(el);
    const id = el.id ? '#' + el.id : '';
    const cls = el.className && typeof el.className === 'string'
      ? '.' + el.className.trim().split(/\s+/).join('.') : '';
    return el.tagName.toLowerCase() + id + cls
      + ` [z=${cs.zIndex} pe=${cs.pointerEvents} op=${cs.opacity} disp=${cs.display} pos=${cs.position}]`;
  };

  const hitAt = (x, y, label) => {
    const stack = document.elementsFromPoint(x, y);
    return {
      label, x: Math.round(x), y: Math.round(y),
      top: desc(stack[0]),
      stack: stack.slice(0, 8).map(desc),
    };
  };

  const overlay = document.getElementById('brAuthOverlay');
  const card = document.getElementById('authCard');
  const skip = document.querySelector('.auth-skip-btn');
  const submit = document.getElementById('authSubmitBtn');
  const nameInput = document.getElementById('authNameInput');
  const emailInput = document.getElementById('authEmailInput');

  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
  };

  const results = {
    viewport: { iw: window.innerWidth, ih: window.innerHeight, dpr: devicePixelRatio },
    htmlClass: document.documentElement.className,
    bodyClass: document.body.className,
    bodyInert: document.body.hasAttribute('inert'),
    overlay: overlay ? {
      rect: rectOf(overlay),
      cls: overlay.className,
      style: overlay.getAttribute('style'),
      cs: (() => { const c = getComputedStyle(overlay); return { display: c.display, opacity: c.opacity, pe: c.pointerEvents, z: c.zIndex, overflow: c.overflow, transform: c.transform }; })(),
      // 祖先链
      ancestors: (() => {
        const out = []; let n = overlay.parentElement;
        while (n && n !== document.documentElement) { out.push(desc(n)); n = n.parentElement; }
        return out;
      })(),
    } : null,
    card: card ? { rect: rectOf(card), cls: card.className } : null,
    skip: skip ? { rect: rectOf(skip), text: (skip.textContent || '').trim() } : null,
    submit: submit ? { rect: rectOf(submit), text: (submit.textContent || '').trim() } : null,
    inputsVisible: { name: !!nameInput, email: !!emailInput },
    hits: [],
    // 全站 fixed/absolute 覆盖中心点的元素清单
    covering: [],
  };

  // 关键落点命中测试
  const pts = [];
  if (skip) { const r = skip.getBoundingClientRect(); pts.push([r.x + r.width / 2, r.y + r.height / 2, 'skip-btn-center']); }
  if (submit) { const r = submit.getBoundingClientRect(); pts.push([r.x + r.width / 2, r.y + r.height / 2, 'submit-btn-center']); }
  if (card) { const r = card.getBoundingClientRect(); pts.push([r.x + r.width / 2, r.y + Math.min(60, r.height / 2), 'card-top']); }
  pts.push([window.innerWidth / 2, window.innerHeight / 2, 'screen-center']);
  // 屏内 9 宫格
  for (const fy of [0.2, 0.5, 0.8]) {
    for (const fx of [0.2, 0.5, 0.8]) {
      pts.push([window.innerWidth * fx, window.innerHeight * fy, `grid-${fx}-${fy}`]);
    }
  }
  for (const [x, y, label] of pts) results.hits.push(hitAt(x, y, label));

  // 全网扫描：覆盖视口中心且 z-index 高的元素
  const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
  document.querySelectorAll('*').forEach((el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.width < window.innerWidth * 0.9 || r.height < window.innerHeight * 0.9) return;
    if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
    const z = parseInt(cs.zIndex, 10);
    results.covering.push({
      el: desc(el),
      z: isNaN(z) ? null : z,
      pe: cs.pointerEvents,
      op: cs.opacity,
      rect: rectOf(el),
    });
  });
  results.covering.sort((a, b) => (b.z || -1) - (a.z || -1));

  // 功能性判定：直接调用按钮 handler，看是否生效（排除「能点但逻辑坏」）
  try {
    if (skip) {
      const before = localStorage.getItem('brLoginSkipped');
      skip.click();
      results.skipClickWorks = localStorage.getItem('brLoginSkipped') !== before;
    }
  } catch (e) { results.skipClickWorks = 'err:' + e.message; }

  return results;
};

const main = async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  const cases = [
    { name: 'duo-outer-466x678', w: 466, h: 678 },
    { name: 'duo-inner-951x669', w: 951, h: 669 },
    { name: 'iphone-390x844', w: 390, h: 844 },
  ];
  let report = '';

  for (const c of cases) {
    const ctx = await browser.newContext({
      viewport: { width: c.w, height: c.h },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errs.push('console:' + m.text()); });

    // 清空存储 → 强制弹登录卡
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    // 页面会拉外部 API，load 事件可能长时间不触发 → 用 domcontentloaded + 显式等待
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 20000 })
      .catch(() => {});
    await page.waitForTimeout(4000);

    let res;
    try { res = await page.evaluate(HIT_TEST); } catch (e) { res = { error: e.message }; }

    report += `\n========== ${c.name} (${c.w}x${c.h}) ==========\n`;
    report += JSON.stringify(res, null, 2) + '\n';
    report += `errs(${errs.length}): ${JSON.stringify(errs.slice(0, 6))}\n`;
    console.log(`[${c.name}] done, errs=${errs.length}`);
    console.log(`  overlay=${res?.overlay ? 'found' : 'MISSING'} card=${res?.card ? 'found' : 'MISSING'} skip=${res?.skip ? 'found' : 'MISSING'}`);
    if (res?.hits) {
      const s = res.hits.find((h) => h.label === 'skip-btn-center');
      const su = res.hits.find((h) => h.label === 'submit-btn-center');
      console.log(`  skip-hit-top   : ${s?.top}`);
      console.log(`  submit-hit-top : ${su?.top}`);
      console.log(`  skipClickWorks : ${res.skipClickWorks}`);
    }

    await ctx.close();
  }

  await browser.close();
  srv.close();
  fs.writeFileSync(OUT, report, 'utf8');
  console.log('\n报告已写入 ' + OUT);
};

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
