import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import path from 'path';
const here = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
async function shoot(htmlClass, outPng) {
  const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 750, height: 800 } });
  await page.goto('file://' + path.join(here, 'xianyu-page.html'));
  if (htmlClass) await page.evaluate((c) => document.body.parentElement.classList.add(c), htmlClass);
  await page.waitForTimeout(500);
  const wrap = await page.$('.wrap');
  await wrap.screenshot({ path: path.join(here, outPng) });
  await page.close();
  return outPng;
}
// 方形首图 750×750：裁 hero
const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 750, height: 750 } });
await page.goto('file://' + path.join(here, 'xianyu-page.html'));
await page.waitForTimeout(500);
const hero = await page.$('.hero');
await hero.screenshot({ path: path.join(here, 'xianyu-hero-750.png') });
await page.close();
await shoot('', 'xianyu-page.png');          // 深色整页
await shoot('light', 'xianyu-page-light.png'); // 亮色整页
await browser.close();
console.log('OK: xianyu-hero-750.png / xianyu-page.png / xianyu-page-light.png');
