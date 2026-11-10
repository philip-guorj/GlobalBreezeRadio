"use strict";
// 扩充版 EN 捕获驱动：覆盖全部可 Web 截屏。
// 用法：node scripts/capture_en2.js  [目标名...]
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
const fs = require("fs");
const ROOT = "/Users/apple/radio-pwa";
const OUT = "/Users/apple/.hermes/cache/scratch/en-capture2";
const DST = "/Volumes/BR-DEV/radio-pwa/docs/appstore-assets/screenshots/1206x2622";
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DST, { recursive: true });

const TARGETS = process.argv.slice(2).length ? process.argv.slice(2) : [
  "01-主页推荐","02-推荐热播","03-分类入口","04-收听历史","05-个人中心",
  "07-VIP购买页","08-搜索页","VIP购买推荐","VIP购买页","分类页面展开","分类页面折叠",
  "我的页面","推荐页面展开","推荐页面折叠","搜索页-最终","收听历史页面","收藏页面展开1个","登录页面"
];

const HOME = "http://localhost:8080/index.html?lang=en";

async function gotoEn(page) {
  await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(2000);
  await dismissModals(page);
}
async function dismissModals(page) {
  await page.waitForTimeout(300);
  for (let a = 0; a < 8; a++) {
    const list = await page.locator("button:has-text('Start listening'), button:has-text('Skip for now'), button:has-text('Listen anyway'), button:has-text('Rock & Roll')");
    const n = await list.count();
    if (n === 0) break;
    const el = await list.nth(0);
    const t = (await el.textContent()).trim();
    if (/^(Start listening|Skip for now|Listen anyway|Rock & Roll)$/i.test(t)) {
      await el.click({ timeout: 4000 }).catch(() => {});
    } else break;
  }
}
async function waitForData(page, selector, tries = 6) {
  for (let i = 0; i < tries; i++) {
    try { await page.waitForSelector(selector, { timeout: 2500 }); return true; } catch (e) { await page.waitForTimeout(600); }
  }
  return false;
}
async function clickText(page, label, opts = {}) {
  const el = await page.locator(`button:has-text("${label}"), [aria-label="${label}"]`).first();
  return el.click({ timeout: 6000, ...opts });
}
async function expandCategorySection(page) {
  // 分类页：点开第一个可展开类别
  await page.waitForTimeout(1200);
  const ok = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("button[aria-expanded], [data-expand]"));
    for (const b of els) {
      const t = (b.getAttribute("aria-label") || b.textContent || "").trim();
      if (t && t.length < 40) { b.click(); return true; }
    }
    return false;
  });
  return ok;
}
async function expandFavorite(page) {
  const ok = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("button[aria-expanded], [data-expand]"));
    for (const b of els) { const t = (b.getAttribute("aria-label") || b.textContent || "").trim(); if (t && t.length < 30) { b.click(); return true; } }
    return false;
  });
  return ok;
}
async function triggerLogin(page) {
  await page.waitForTimeout(1500);
  const ok = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("button:has-text('登录'), button:has-text('Login'), [role='button']"));
    for (const b of els) {
      const t = (b.textContent || "").trim();
      if (/^(登录|Login)$/i.test(t)) { b.click(); return true; }
    }
    return false;
  });
  return ok;
}
async function searchInput(page, q) {
  const input = await page.$("input[type='search'], input:not([type]), [data-search-input]");
  if (input) { await input.fill(q); await input.press("Enter"); }
}
async function openVip(page) {
  // 首页点击 VIP/会员按钮
  await page.waitForTimeout(800);
  const ok = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("button, [role='button'], [data-vip]"));
    for (const b of els) {
      const t = (b.getAttribute("aria-label") || b.textContent || "").trim();
      if (t && /vip|会员|购买|rail.*vip/i.test(t)) { b.click(); return true; }
    }
    // fallback: 点击「VIP购买」链接
    const link = document.querySelector("a[data-vip]");
    if (link) { link.click(); return true; }
    return false;
  });
  return ok;
}

const SEQ = {
  "01-主页推荐": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); },
  "02-推荐热播": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); await expandCategorySection(p); },
  "03-分类入口": async (p) => { await gotoEn(p); await waitForData(p, ".category-item, .station-item", 6); },
  "04-收听历史": async (p) => { await gotoEn(p); await waitForData(p, ".history-item, .station-item", 6); },
  "05-个人中心": async (p) => { await gotoEn(p); await waitForData(p, "#mineAccountCard", 6); },
  "07-VIP购买页": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); await openVip(p); },
  "08-搜索页": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .search-result", 6); },
  "VIP购买推荐": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); await openVip(p); },
  "VIP购买页": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); await openVip(p); },
  "分类页面展开": async (p) => { await gotoEn(p); await waitForData(p, ".category-item, .station-item", 6); await expandCategorySection(p); },
  "分类页面折叠": async (p) => { await gotoEn(p); await waitForData(p, ".category-item, .station-item", 6); },
  "我的页面": async (p) => { await gotoEn(p); await waitForData(p, "#mineAccountCard", 6); },
  "推荐页面展开": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); await expandCategorySection(p); },
  "推荐页面折叠": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .station-card", 6); },
  "搜索页-最终": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .search-result", 6); await searchInput(p, "中"); },
  "收听历史页面": async (p) => { await gotoEn(p); await waitForData(p, ".history-item, .station-item", 6); },
  "收藏页面展开1个": async (p) => { await gotoEn(p); await waitForData(p, ".station-item, .favorite-item", 6); await expandFavorite(p); },
  "登录页面": async (p) => { await gotoEn(p); await triggerLogin(p); },
};

(async () => {
  const browser = await require(`${ROOT}/node_modules/playwright-core`).chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: 1125, height: 2436 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const target of TARGETS) {
    try {
      const fn = SEQ[target];
      if (!fn) { console.log("SKIP (unknown)", target); continue; }
      await fn(page);
      const png = await page.screenshot({ path: `${OUT}/${target}_en.png`, fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
      console.log("OK  ", target, "->", fs.statSync(`${OUT}/${target}_en.png`).size, "bytes");
    } catch (e) {
      console.error("FAIL", target, "->", e.message.split("\n")[0]);
    }
  }
  await browser.close();
  console.log("DONE");
})().catch(e => { console.error("ERR", e); process.exit(1); });
