import { chromium } from 'playwright';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = '/Users/apple/radio-pwa';
const FILE = 'file://' + resolve(ROOT, 'www/index.html');

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 951, height: 669 }, deviceScaleFactor: 3 });
const page = await ctx.newPage();
page.on('pageerror', e => {});
await page.goto(FILE, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(500);
await page.evaluate(() => {
  document.body.classList.add('br-authenticated');
  const ov = document.getElementById('brAuthOverlay');
  if (ov) ov.style.display = 'none';
  try {
    window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
    if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
  } catch (e) {}
});
await page.waitForTimeout(600);
await page.evaluate(() => { try { document.getAnimations().forEach(a => a.finish()); } catch (e) {} });
await page.waitForTimeout(200);

const r = await page.evaluate(() => {
  const out = {};
  const q = s => document.querySelector(s);
  const rect = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }; };
  const cs = el => { if (!el) return null; const c = getComputedStyle(el); return { position: c.position, left: c.left, right: c.right, width: c.width, transform: c.transform, marginLeft: c.marginLeft, marginRight: c.marginRight, alignSelf: c.alignSelf, alignItems: c.alignItems, paddingL: c.paddingLeft, paddingR: c.paddingRight, boxSizing: c.boxSizing }; };
  for (const sel of ['.pl-viewport', '.pl-track', '.pl-panel-cover', '.pl-panel-info', '.pl-hero', '.pl-dial', '.pl-name', '.pl-src', '.pl-ctrls', '.pl-play', '.pl-dots', '.pl-hint']) {
    out[sel] = { rect: rect(q(sel)), cs: cs(q(sel)) };
  }
  out.htmlCls = document.documentElement.className;
  out.foldX = document.documentElement.style.getPropertyValue('--pl-fold-x');
  out.hingeX = getComputedStyle(document.documentElement).getPropertyValue('--pl-hinge-x');
  return out;
});
console.log(JSON.stringify(r, null, 1));
await browser.close();
