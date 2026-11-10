"use strict";
// 多屏 EN 捕获驱动：按截屏名导航到对应页面、等待数据、截图。
// 用法：node scripts/capture_en.js <工作目录>
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
const fs = require("fs");
const path = require("path");

const ROOT = "/Users/apple/radio-pwa";
const OUT = "/Users/apple/.hermes/cache/scratch/en-capture";   // 暂存
const SRC = "/Volumes/BR-DEV/radio-pwa/docs/截图1030/最终提交包/screenshots";
const DST = "/Volumes/BR-DEV/radio-pwa/docs/appstore-assets/screenshots/1206x2622";
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DST, { recursive: true });

// 映射：截屏文件名（英文名） -> 到达该页的浏览器操作
const SCRIPTS = {
  // 01-主页推荐
  "01-主页推荐.png": async (page) => {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2500);
    // 按住语言选择
    await dismissModals(page);
    // 首页默认就是推荐
    await page.waitForFunction(() => {
      const s = document.getElementById("stationList");
      return s && s.querySelector(".station-item, .station-card, [class*='station']");
    }, { timeout: 20000 });
    await page.waitForTimeout(2000);
  },
  // 03-分类入口
  "03-分类入口.png": async (page) => {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2000);
    await dismissModals(page);
    await page.click("button[data-category='category']", { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.getElementById("categoryList") || document.getElementById("stationList");
      return el && el.querySelector(".category-item, .station-item, [class*='category']");
    }, { timeout: 20000 });
    await page.waitForTimeout(2000);
  },
  // 04-收听历史
  "04-收听历史.png": async (page) => {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2000);
    await dismissModals(page);
    await page.click("#navHistory", { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.getElementById("historyList");
      return el && el.querySelector(".history-item, .station-item, [class*='history']");
    }, { timeout: 20000 });
    await page.waitForTimeout(2000);
  },
  // 05-个人中心
  "05-个人中心.png": async (page) => {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2000);
    await dismissModals(page);
    await page.click("#navMine", { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.getElementById("mineAccountCard");
      return el && el.querySelector("[class*='mine']");
    }, { timeout: 20000 });
    await page.waitForTimeout(2000);
  },
  // 08-搜索页
  "08-搜索页.png": async (page) => {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2000);
    await dismissModals(page);
    await page.click("#navSearch", { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.getElementById("stationList") || document.getElementById("exploreList");
      return el && el.querySelector(".station-item, .search-result, [class*='search']");
    }, { timeout: 20000 });
    await page.waitForTimeout(2000);
  }
};

async function dismissModals(page) {
  // 语言选择/欢迎/登录等浮层：点掉
  await page.waitForTimeout(300);
  for (let attempt = 0; attempt < 8; attempt++) {
    const list = await page.locator(
      "button:has-text('Start listening'), button:has-text('Skip for now'), button:has-text('Listen anyway'), button:has-text('Rock & Roll')");
    const n = await list.count();
    if (n === 0) break;
    const el = await list.nth(0);
    const txt = (await el.textContent()).trim();
    if (/^(Start listening|Skip for now|Listen anyway|Rock & Roll)$/i.test(txt)) {
      await el.click({ timeout: 4000 }).catch(() => {});
    } else {
      break;
    }
  }
}

(async () => {
  const browser = await require(`${ROOT}/node_modules/playwright-core`).chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: 1125, height: 2436 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const [file, fn] of Object.entries(SCRIPTS)) {
    try {
      await fn(page);
      const png = await page.screenshot({ path: `${OUT}/${file.replace(".png", "")}_en.png`, fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
      console.log("OK  ", file, "->", png, "(" + fs.statSync(`${OUT}/${file.replace(".png", "")}_en.png`).size + " bytes)");
    } catch (e) {
      console.error("FAIL", file, "->", e.message);
    }
  }
  await browser.close();
})().catch(e => { console.error("ERR", e); process.exit(1); });
