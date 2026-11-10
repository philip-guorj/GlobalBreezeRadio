"use strict";
// 单独抓 搜索页-最终（稳健版）：探索页输入框 -> 搜"中" -> 截图。
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
const fs = require("fs");
(async () => {
  const browser = await require("/Users/apple/radio-pwa/node_modules/playwright-core").chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: 1125, height: 2436 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  try {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2000);
    // 点掉浮层
    for (let a = 0; a < 8; a++) {
      const list = await page.locator("button:has-text('Start listening'), button:has-text('Skip for now'), button:has-text('Listen anyway')");
      const n = await list.count();
      if (n === 0) break;
      const el = await list.nth(0);
      const t = (await el.textContent()).trim();
      if (/^(Start listening|Skip for now|Listen anyway)$/i.test(t)) { await el.click({ timeout: 4000 }).catch(() => {}); } else break;
    }
    // 等底部导航可见
    await page.waitForSelector("#navSearch", { state: "visible", timeout: 20000 }).catch(() => {});
    await page.click("#navSearch", { timeout: 8000 }).catch(() => {});
    // 等探索页数据
    for (let i = 0; i < 8; i++) {
      const has = await page.evaluate(() => !!(document.getElementById("stationList") && document.querySelector("#stationList .station-item, #stationList .search-result")));
      if (has) break;
      await page.waitForTimeout(800);
    }
    // 输入框
    const input = await page.$("input[type='search'], input:not([type]), [class*='search']");
    if (input) { await input.fill("中"); await input.press("Enter"); }
    await page.waitForTimeout(2500);
    const png = await page.screenshot({ path: "/Users/apple/.hermes/cache/scratch/en-capture2/搜索页-最终_en.png", fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
    console.log("OK  搜索页-最终 ->", fs.statSync("/Users/apple/.hermes/cache/scratch/en-capture2/搜索页-最终_en.png").size, "bytes");
  } catch (e) {
    console.error("FAIL", e.message.split("\n")[0]);
  }
  await browser.close();
  console.log("DONE");
})().catch(e => { console.error("ERR", e); process.exit(1); });
