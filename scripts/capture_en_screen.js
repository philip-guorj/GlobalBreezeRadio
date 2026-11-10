"use strict";
// EN 一条完整链路：欢迎页 -> 同意 -> 首页 -> 等待数据 -> 截图。
// 输出：EN 文字 + 截图 + 关键词检查。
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
    await page.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2500);

    // 看当前页是欢迎页还是首页
    const firstText = await page.evaluate(() => document.body ? document.body.innerText.slice(0, 120) : "");
    console.log("initial screen:", JSON.stringify(firstText));

    // 进入首页（点击 Listen anyway / 主页 tab）
    const clicked = [];
    try {
      const btns = await page.locator("button:has-text('Listen anyway'), button:has-text('Rock & Roll')");
      const n = await btns.count();
      console.log("welcome buttons:", n);
      for (let i = 0; i < Math.min(n, 2); i++) {
        const el = await btns.nth(i);
        await el.click({ timeout: 8000 });
        clicked.push(await el.textContent());
      }
    } catch (e) { console.log("click err", e.message); }

    await page.waitForTimeout(4000);

    // 找出现在是哪个页面
    const pg = await page.evaluate(() => {
      const ids = ["pageHome","pageExplore","pageHistory","pageMine"];
      for (const id of ids) if (document.getElementById(id)) return id;
      return "unknown";
    });
    console.log("current page:", pg);

    const text = await page.evaluate(() => document.body ? document.body.innerText : "");
    fs.writeFileSync(outDir + "/en-text.txt", text, "utf8");
    await page.screenshot({ path: outDir + "/en-home.png", fullPage: true, clip: { x: 0, y: 0, width: 1125, height: 2436 } });
    fs.writeFileSync(outDir + "/en-home.json", JSON.stringify({ text, errors }), "utf8");
    console.log("screenshot bytes:", fs.statSync(outDir + "/en-home.png").size);

    const checks = [
      ["Recommend", /Recommend/i], ["Search", /Search/i], ["History", /History/i], ["Mine", /Mine/i],
      ["Favorites", /Favorite/i], ["Categories", /Category/i], ["VIP", /VIP/i], ["Login", /Login/i],
      ["推荐", /推荐/], ["推荐热播", /推荐热播/], ["电台", /电台/i]
    ];
    for (const c of checks) {
      const [label, re] = c;
      console.log((re.test(text) || re.test(await page.content()) ? "OK " : "no") + " " + label);
    }
    console.log("errors:", errors.slice(0, 3).join(" | "));
  } catch (e) {
    console.error("ERR", e.message);
  } finally {
    await browser.close();
  }
  console.log("DONE");
})();
