"use strict";
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
const fs = require("fs");
const outDir = "/Users/apple/.hermes/cache/scratch/en-preview";
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const browser = await require("/Users/apple/radio-pwa/node_modules/playwright-core").chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: 1125, height: 2436 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", e => errors.push(String(e)));
  try {
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(3500);
    const text = await page.evaluate(() => document.body ? document.body.innerText : "");
    const s2 = await page.content();
    fs.writeFileSync("/Users/apple/.hermes/cache/scratch/en-preview/text-home.txt", text, "utf8");
    await page.screenshot({ path: "/Users/apple/.hermes/cache/scratch/en-preview/en-home.png", fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
    fs.writeFileSync("/Users/apple/.hermes/cache/scratch/en-preview/en-home.json", JSON.stringify({ text, errors }), "utf8");

    const checks = [
      ["Recommend", /Recommend/i], ["History", /History/i], ["Mine", /Mine/i],
      ["VIP", /VIP/i], ["Login", /Login/i], ["Search", /Search/i], ["Favorite", /Favorite/i],
      ["推荐", /推荐/], ["电台", /电台/i], ["网络", /网络/i]
    ];
    for (const c of checks) {
      const [label, re] = c;
      const found = re.test(text) || re.test(s2);
      console.log((found ? "OK " : "no") + " " + label);
    }
    console.log("console errors:", errors.slice(0, 4).join(" | "));
  } catch (e) {
    console.error("ERR", e.message, e.stack);
  } finally {
    await browser.close();
  }
  console.log("DONE");
})();
