"use strict";
// 剩 5 张 EN 截屏补捕获。
// 用法：node scripts/capture_en3.js
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
const fs = require("fs");
const ROOT = "/Users/apple/radio-pwa";
const OUT = "/Users/apple/.hermes/cache/scratch/en-capture2";
fs.mkdirSync(OUT, { recursive: true });

const HOME = "http://localhost:8080/index.html?lang=en";
async function gotoEn(page, cat) {
  await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(1500);
  await dismissModals(page);
  if (cat) {
    await page.evaluate((c) => {
      const el = document.querySelector(`button[data-category="${c}"], [data-category="${c}"]`);
      if (el) el.click();
    }, cat);
    await page.waitForTimeout(1200);
  }
}
async function dismissModals(page) {
  await page.waitForTimeout(300);
  for (let a = 0; a < 8; a++) {
    const list = await page.locator("button:has-text('Start listening'), button:has-text('Skip for now'), button:has-text('Listen anyway'), button:has-text('Rock & Roll')");
    const n = await list.count();
    if (n === 0) break;
    const el = await list.nth(0);
    const t = (await el.textContent()).trim();
    if (/^(Start listening|Skip for now|Listen anyway|Rock & Roll)$/i.test(t)) { await el.click({ timeout: 4000 }).catch(() => {}); } else break;
  }
}
async function waitForData(page, sel, tries = 6) {
  for (let i = 0; i < tries; i++) { try { await page.waitForSelector(sel, { timeout: 2500 }); return true; } catch (e) { await page.waitForTimeout(600); } }
  return false;
}
async function clickText(page, label, opts = {}) { const el = await page.locator(`button:has-text("${label}"), [aria-label="${label}"]`).first(); return el.click({ timeout: 6000, ...opts }); }

const SEQ = {
  "推荐页面折叠": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); },
  "搜索页-最终": async (p) => { await gotoEn(p, null); await waitForData(p, ".station-item, .search-result", 6); await p.$eval("input[type='search'], input:not([type]), [data-search-input]", (i) => i.focus()); await p.keyboard.type("中", { delay: 50 }); await p.keyboard.press("Enter"); await p.waitForTimeout(2500); },
  "收听历史页面": async (p) => { await gotoEn(p, null); await p.click("#navHistory", { timeout: 8000 }); await waitForData(p, ".history-item, .station-item", 6); },
  "收藏页面展开1个": async (p) => { await gotoEn(p, null); await p.click("button[data-category='favorites']", { timeout: 8000 }); await waitForData(p, ".station-item, .favorite-item", 6); await p.click("button[aria-expanded], [data-expand]", { timeout: 6000 }).catch(() => {}); },
  "登录页面": async (p) => { await gotoEn(p, null); await p.click("#navMine", { timeout: 8000 }); await waitForData(p, "#mineAccountCard", 6); await p.click("button:has-text('登录'), button:has-text('Login')", { timeout: 6000 }).catch(() => {}); }
};

const TARGETS = Object.keys(SEQ);
(async () => {
  const browser = await require(`${ROOT}/node_modules/playwright-core`).chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: 1125, height: 2436 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const t of TARGETS) {
    try {
      await SEQ[t](page);
      const png = await page.screenshot({ path: `${OUT}/${t}_en.png`, fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
      console.log("OK  ", t, "->", fs.statSync(`${OUT}/${t}_en.png`).size, "bytes");
    } catch (e) { console.error("FAIL", t, "->", e.message.split("\n")[0]); }
  }
  await browser.close();
  console.log("DONE");
})().catch(e => { console.error("ERR", e); process.exit(1); });
