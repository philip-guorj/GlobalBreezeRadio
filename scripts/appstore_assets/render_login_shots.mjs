#!/usr/bin/env node
/**
 * 登录页 App Store 截屏（品牌版式）
 *
 * 产出：中/英 × 4 种 App Store 支持尺寸（共 8 张）
 *   1179x2556 / 1206x2622（竖）
 *   2556x1179 / 2622x1206（横）
 *
 * 版式：品牌渐变底 + 左上 App 图标与名称 + 大标题口号 + 真实登录卡片（隐藏卡内重复标题）
 *   zh：寰宇听风 / 电台也体检、越听越舒服
 *   en：GlobalBreezeRadio / Healthy Stations, Happier Ears
 *
 * 用法：
 *   node scripts/appstore_assets/render_login_shots.mjs
 *   node scripts/appstore_assets/render_login_shots.mjs --base=https://dev.breezeradio.com.cn/
 *
 * 依赖：Playwright + 本机 Chrome（channel=chrome）；输出到 docs/appstore-assets/screenshots/<size>/
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_ROOT = path.join(ROOT, 'docs', 'appstore-assets', 'screenshots');
const APP_ICON = path.join(ROOT, 'www', 'app-icon.png');
const argBase = process.argv.find((a) => a.startsWith('--base='));
const BASE = argBase ? argBase.slice('--base='.length) : 'http://localhost:8080/';
const TMP = os.tmpdir();

const COPY = {
  zh: { brand: '寰宇听风', headline: '电台也体检、\n越听越舒服' },
  en: { brand: 'GlobalBreezeRadio', headline: 'Healthy Stations,\nHappier Ears' },
};

const SIZES = [
  { w: 1179, h: 2556, orientation: 'portrait' },
  { w: 1206, h: 2622, orientation: 'portrait' },
  { w: 2556, h: 1179, orientation: 'landscape' },
  { w: 2622, h: 1206, orientation: 'landscape' },
];

const dataUrl = (file) => 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');

const CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden}
body{
  font-family:"PingFang SC","Hiragino Sans GB","Helvetica Neue",Helvetica,Arial,"Microsoft YaHei",sans-serif;
  color:#fff;-webkit-font-smoothing:antialiased;
  background:#a52d1e;
  background-image:
    radial-gradient(85% 65% at 10% 2%, rgba(255,186,152,.92) 0%, rgba(255,186,152,0) 58%),
    radial-gradient(70% 80% at 95% 98%, #6b180e 0%, rgba(107,24,14,0) 62%),
    linear-gradient(152deg,#ef6a4a 0%,#d5432f 36%,#a52d1e 72%,#7a1e12 100%);
}
.stage{position:relative;height:100%;display:flex}
body.portrait .stage{flex-direction:column;padding:6% 7% 5%}
body.landscape .stage{flex-direction:row;align-items:center;padding:0 6.5%}

.copy{flex:none;display:flex;flex-direction:column;justify-content:center}
body.landscape .copy{flex:1.1;padding-right:3%}

.brand{display:flex;align-items:center;gap:2.2vh;width:100%}
body.landscape .brand{gap:3vh}
.logo{flex:none;border-radius:24%;overflow:hidden;box-shadow:0 1vh 2.6vh rgba(70,12,6,.4)}
.logo img{width:100%;height:100%;display:block}
body.portrait .logo{width:8.6vh;height:8.6vh}
body.landscape .logo{width:13vh;height:13vh}
.brand-name{font-weight:800;letter-spacing:.01em;flex:1;min-width:0;white-space:nowrap;overflow:hidden}
body.portrait .brand-name{font-size:3.4vh}
body.landscape .brand-name{font-size:5vh}

.headline{font-weight:800;letter-spacing:-.01em;line-height:1.24;white-space:pre-line;
  text-shadow:0 .4vh 2.2vh rgba(80,18,8,.32);margin-top:3.4vh}
body.portrait .headline{font-size:6.4vh;margin-top:2.8vh}
body.landscape .headline{font-size:11.4vh;margin-top:3.2vh}

.cardwrap{min-height:0;display:flex}
body.portrait .cardwrap{flex:1;margin-top:3.8vh;justify-content:center;align-items:flex-start;overflow:hidden}
body.landscape .cardwrap{flex:1;height:86%;justify-content:flex-end}
.card{position:relative;overflow:hidden;background:#fff6f2}
body.portrait .card{width:100%;height:auto;border-radius:4.4vh;box-shadow:0 3.4vh 8vh rgba(56,10,5,.45)}
body.landscape .card{flex:none;height:100%;border-radius:5vh;box-shadow:0 3.4vh 8vh rgba(56,10,5,.5)}
.card img{width:100%;height:auto;display:block}
body.landscape .card img{height:100%;width:auto;display:block}
`;

function slideHtml(lang, orientation, cardSrc, iconSrc) {
  const c = COPY[lang];
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
<body class="${orientation}">
  <div class="stage">
    <div class="copy">
      <div class="brand">
        <div class="logo"><img src="${iconSrc}" alt=""></div>
        <div class="brand-name">${c.brand}</div>
      </div>
      <div class="headline">${c.headline.replace(/\n/g, '<br>')}</div>
    </div>
    <div class="cardwrap"><div class="card"><img src="${cardSrc}" alt=""></div></div>
  </div>
  <script>
    (function(){
      function fit(el){
        if(!el) return;
        el.style.whiteSpace='nowrap';
        var fs=parseFloat(getComputedStyle(el).fontSize);
        var guard=0;
        while(el.scrollWidth>el.clientWidth && fs>8 && guard++<500){ fs-=1; el.style.fontSize=fs+'px'; }
      }
      function run(){
        document.querySelectorAll('.brand-name,.headline').forEach(fit);
        window.__brFitDone=true;
      }
      if(document.fonts && document.fonts.ready){ document.fonts.ready.then(run); } else { run(); }
    })();
  </script>
</body></html>`;
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  // —— 1. 抓取真实登录卡（隐藏卡内重复的标题区），保证与当前配色一致 ——
  const cardFiles = {};
  for (const lang of ['zh', 'en']) {
    const ctx = await browser.newContext({
      viewport: { width: 440, height: 956 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      locale: lang === 'zh' ? 'zh-CN' : 'en-US',
    });
    await ctx.addInitScript((lang) => {
      try { localStorage.clear(); localStorage.setItem('radioLanguage', lang); } catch (e) {}
    }, lang);
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      if (!document.getElementById('brAuthOverlay') && window.showLogin) window.showLogin();
    });
    await page.waitForSelector('#authCard', { timeout: 20000 });
    await page.waitForTimeout(1000);
    await page.addStyleTag({
      content: `.auth-hero{display:none!important}
                .auth-card{max-height:none!important;overflow:visible!important;margin:0!important}`,
    });
    await page.evaluate(() => {
      try { if (document.activeElement) document.activeElement.blur(); } catch (e) {}
      var btn = document.querySelector('.auth-submit-btn');
      if (btn) btn.disabled = false;
    });
    await page.waitForTimeout(300);
    const el = await page.$('#authCard');
    const out = path.join(TMP, `login-card-${lang}.png`);
    await el.screenshot({ path: out, animations: 'disabled' });
    cardFiles[lang] = out;
    console.log('card', lang, out);
    await ctx.close();
  }

  // —— 2. 按四种尺寸出图 ——
  const iconSrc = dataUrl(APP_ICON);
  for (const size of SIZES) {
    const dir = path.join(OUT_ROOT, `${size.w}x${size.h}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const lang of ['zh', 'en']) {
      const html = slideHtml(lang, size.orientation, dataUrl(cardFiles[lang]), iconSrc);
      const page = await browser.newPage({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => window.__brFitDone === true, { timeout: 10000 });
      await page.waitForTimeout(200);
      const out = path.join(dir, `${lang}-10-Login_${size.w}x${size.h}.png`);
      await page.screenshot({ path: out, animations: 'disabled' });
      console.log('saved', out);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
