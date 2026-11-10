"use strict";
// 探索页的输入框元素枚举
const { chromium } = require("/Users/apple/radio-pwa/node_modules/playwright-core");
(async () => {
  const b = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const p = await b.newPage();
  await p.goto("http://localhost:8080/index.html?lang=en", { waitUntil: "domcontentloaded", timeout: 45000 });
  await p.waitForTimeout(2000);
  await p.click("#navSearch", { timeout: 8000 });
  await p.waitForTimeout(2500);
  const inputs = await p.evaluate(() => {
    const out = [];
    document.querySelectorAll("input").forEach(el => {
      const t = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || el.getAttribute("type") || "").toString();
      const s = el.className || "";
      out.push({ tag: el.tagName, id: el.id, cls: s.slice(0, 30), t: t.slice(0, 20) });
    });
    return out;
  });
  console.log(JSON.stringify(inputs, null, 2));
  await b.close();
})().catch(e => console.error("ERR", e));
