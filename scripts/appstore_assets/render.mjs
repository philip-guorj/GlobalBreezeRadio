#!/usr/bin/env node
/**
 * 寰宇听风 App Store 产品页素材渲染器
 *
 * 用途：用 HTML + CSS 描述 9 个产品页画面（中/英双语），再用 Playwright/Chromium
 * 按 App Store Connect 要求的像素尺寸逐个截图输出 PNG。
 *
 * 输出：
 *   - App 截屏  1179x2556 / 2556x1179 / 1206x2622 / 2622x1206（用户指定）
 *                1320x2868 / 2868x1320（Apple 现行必需，附带生成）
 *                2064x2752 / 2752x2064（iPad 13"，TARGETED_DEVICE_FAMILY=1,2 必需）
 *   - App 预览封面  1920x886 / 886x1920（用户指定）
 *   - 标题与搜索结果  5244x2950 / 3840x1646（用户指定）
 *
 * 用法：
 *   node scripts/appstore_assets/render.mjs                # 全部
 *   node scripts/appstore_assets/render.mjs --only=hero    # 只渲染某一类
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'appstore-assets');

const BASE = 'https://api.appstoreconnect.apple.com/v1';

/* ============================================================
 * 1. 文案数据（中文取自 docs/AppStore上架文案.md）
 *    ⚠️ 宣传红线：只用「高音质 / 高码率」，禁止写「无损」
 * ========================================================== */
const SLIDES = [
  {
    id: '01', slug: 'Welcome', widget: 'welcome',
    zh: {
      title: '无广告，舒服听\n更懂你的收音机',
      sub: '电台也体检，越听越舒服。打开即听，纯净无打扰。',
      bullets: ['电台也体检，越听越舒服', '高音质频道 2,900+', '用大白话也能找到台'],
    },
    en: {
      title: 'Ad-free radio.\nBeautifully simple.',
      sub: 'Tens of thousands of stations worldwide — press play and relax.',
      bullets: ['Worldwide station coverage', '2,900+ high-bitrate channels', 'Search in plain language'],
    },
  },
  {
    id: '02', slug: 'Home', widget: 'home',
    zh: { title: '海量电台\n一搜即达', sub: '按国家、语言、流派浏览，或直接说出你想听的感觉。', bullets: ['智能搜索 · 大白话找台', '正在播放与推荐同屏', '一键收藏'] },
    en: { title: 'Every station,\none search away', sub: 'Browse by country, language or genre — or just describe the mood.', bullets: ['Natural-language search', 'Now playing & recommendations', 'One-tap favorites'] },
  },
  {
    id: '03', slug: 'Categories', widget: 'categories',
    zh: { title: '按分类浏览\n发现新声音', sub: '新闻、音乐、爵士、古典、电子、放松……总有一种适合此刻的你。', bullets: ['20+ 内容分类', '国家 / 语言双维筛选', '越听越懂你的推荐'] },
    en: { title: 'Browse by\ncategory', sub: 'News, jazz, classical, electronic and more — pick what fits the moment.', bullets: ['20+ curated categories', 'Filter by country or language', 'Personalized discovery'] },
  },
  {
    id: '04', slug: 'NowPlaying', widget: 'nowplaying',
    zh: { title: '高音质 320kbps+\n听得见的差别', sub: '精选高码率频道，声音更纯净细腻；后台播放与锁屏控制一样好用。', bullets: ['320kbps 及以上高码率', '后台播放 / 锁屏控制', '稳定性与省流模式'] },
    en: { title: '320kbps+ sound\nyou can hear', sub: 'Carefully selected high-bitrate streams, plus effortless background and lock-screen controls.', bullets: ['320kbps and above', 'Background & lock-screen control', 'Adaptive streaming & data saver'] },
  },
  {
    id: '05', slug: 'Record', widget: 'record',
    zh: { title: '边听边录\n好内容不再错过', sub: '听到喜欢的节目，一键录下来，随时回听。', bullets: ['一键录制正在播放', '录音可回放与管理', '自动生成节目片段'] },
    en: { title: 'Record while\nyou listen', sub: 'Hear something you love? Capture it in one tap and replay anytime.', bullets: ['One-tap recording', 'Manage & replay clips', 'Automatic show snippets'] },
  },
  {
    id: '06', slug: 'Me', widget: 'me',
    zh: { title: '收藏云端同步\n多设备随行', sub: '手机上收藏的电台，换台设备照样在，会员状态实时同步。', bullets: ['收藏多设备同步', '登录状态与权益同步', '偏好设置随身'] },
    en: { title: 'Favorites synced\nacross devices', sub: 'Your saved stations, membership and preferences follow you everywhere.', bullets: ['Cloud-synced favorites', 'Membership stays with you', 'Preferences carried over'] },
  },
  {
    id: '07', slug: 'History', widget: 'history',
    zh: { title: '收听历史\n回味每一次相遇', sub: '自动记录听过的电台，随时找回刚才那个好听的声音。', bullets: ['自动记录播放历史', '按时间快速回听', '一键收藏 / 清理'] },
    en: { title: 'Listening history,\nalways at hand', sub: 'Everything you played is remembered — find that great station back in a second.', bullets: ['Automatic play log', 'Replay by time', 'Save or clear with one tap'] },
  },
  {
    id: '08', slug: 'VIP', widget: 'vip',
    zh: { title: '解锁完整\n收听体验', sub: '开通即开放全部功能（含高音质电台），无需额外设备。', bullets: ['全部功能开放', '高音质电台全量收听', '优先更新与支持'] },
    en: { title: 'Unlock the full\nlistening experience', sub: 'Everything opens at once — including every high-bitrate channel.', bullets: ['All features included', 'Full high-quality catalog', 'Priority updates & support'] },
  },
  {
    id: '09', slug: 'CategoriesLang', widget: 'lang',
    zh: { title: '用你的语言\n听懂世界', sub: '几十种语言的电台，语言学习、母语乡音，都能在这里找到。', bullets: ['数十种语言分类', '语言学习利器', '全球华人电台'] },
    en: { title: 'The world,\nin your language', sub: 'Stations in dozens of languages — perfect for learning, or for hearing home.', bullets: ['Dozens of language hubs', 'Great for language learning', 'Global community stations'] },
  },
];

/* 真实电台样本（来自 www/builtin_stations.json），保证截图内容真实可信 */
const STATIONS = [
  { name: '102.7 KIIS FM', tag: '流行 · Top 40', tagEn: 'Pop · Top 40', cc: 'US' },
  { name: 'BBC World Service', tag: '新闻 · News', tagEn: 'News', cc: 'UK' },
  { name: 'Radio Paradise 320k', tag: '摇滚 · Rock', tagEn: 'Rock', cc: 'US' },
  { name: '101 SMOOTH JAZZ', tag: '爵士 · Jazz', tagEn: 'Jazz', cc: 'US' },
  { name: 'Deep House Radio', tag: '电子 · House', tagEn: 'House', cc: 'BG' },
];

/* ============================================================
 * 2. 公共 CSS
 *    竖版 / 横版 / 大图三种版式，尺寸全部用 vh-vw 与容器查询单位，
 *    因此同一套 DOM 在任意目标像素尺寸下都能自适应，不需要缩放贴图。
 * ========================================================== */
const CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden}
body{
  font-family:"PingFang SC","Hiragino Sans GB","Helvetica Neue",Helvetica,Arial,"Microsoft YaHei",sans-serif;
  color:#fff;-webkit-font-smoothing:antialiased;
  background:#a52d1e;
  background-image:
    radial-gradient(85% 65% at 10% 2%, rgba(255,186,152,.92) 0%, rgba(255,186,152,0) 58%),
    radial-gradient(70% 80% at 95% 98%, #6b180e 0%, rgba(107,24,14,0) 62%),
    linear-gradient(152deg,#ef6a4a 0%,#d5432f 36%,#a52d1e 72%,#7a1e12 100%);
}
.stage{position:relative;height:100%;display:flex;gap:4%}
body.portrait .stage{flex-direction:column;padding:6% 7% 5%}
body.landscape .stage{flex-direction:row;align-items:center;padding:0 6.5%}
body.hero .stage{flex-direction:row;align-items:center;padding:0 6%}

.copy{flex:none;display:flex;flex-direction:column;justify-content:center}
body.landscape .copy{flex:1.05}
body.hero .copy{flex:1}

.brand{display:flex;align-items:center;gap:2.2vh}
body.landscape .brand{gap:3vh}
body.hero .brand{gap:3.2vh}
.logo{flex:none;border-radius:24%;background:linear-gradient(135deg,#fffaf7 0%,#ffd9cd 100%);
  display:grid;place-items:center;box-shadow:0 1vh 2.6vh rgba(70,12,6,.4)}
.logo svg{width:60%;height:60%}
body.portrait .logo{width:8.2vh;height:8.2vh}
body.landscape .logo,body.hero .logo{width:12.6vh;height:12.6vh}
.brand-name{font-weight:800;letter-spacing:.01em}
body.portrait .brand-name{font-size:3.1vh}
body.landscape .brand-name,body.hero .brand-name{font-size:4.8vh}

.headline{font-weight:800;letter-spacing:-.01em;line-height:1.24;white-space:pre-line;
  text-shadow:0 .4vh 2.2vh rgba(80,18,8,.32);margin-top:3.4vh}
body.portrait .headline{font-size:5.6vh;margin-top:2.6vh}
body.landscape .headline{font-size:10.6vh;margin-top:3vh}
body.hero .headline{font-size:12.5vh;margin-top:3.4vh}
.sub{margin-top:2.4vh;line-height:1.5;opacity:.9}
body.portrait .sub{font-size:2.7vh;margin-top:2vh}
body.landscape .sub{font-size:4.6vh}
body.hero .sub{font-size:5.4vh}
.bullets{list-style:none;margin-top:3.6vh;display:flex;flex-direction:column;gap:1.9vh}
.bullets li{display:flex;gap:1.6vh;align-items:flex-start;line-height:1.35;opacity:.95}
body.portrait .bullets{margin-top:2.4vh;gap:1.3vh}
body.portrait .bullets li{font-size:2.5vh;gap:1.1vh}
body.landscape .bullets li{font-size:4.2vh}
body.hero .bullets li{font-size:4.8vh}
.tick{flex:none;border-radius:50%;background:rgba(255,255,255,.2);display:grid;place-items:center}
.tick svg{width:52%;height:52%}
body.portrait .tick{width:3.9vh;height:3.9vh}
body.landscape .tick{width:5.4vh;height:5.4vh}
body.hero .tick{width:6vh;height:6vh}

.cardwrap{min-height:0;display:flex}
body.portrait .cardwrap{flex:1;margin-top:3.6vh}
/* 横版/大图：必须给显式高度，否则 .card{height:100%} 在 row 布局里会解析成 0 */
body.landscape .cardwrap{flex:1.25;height:80%;justify-content:flex-end}
body.hero .cardwrap{flex:1.25;height:78%;justify-content:flex-end}
.card{position:relative;width:100%;height:100%;background:#fff6f2;overflow:hidden;container-type:size}
body.portrait .card{border-radius:4.4vh;box-shadow:0 3.4vh 8vh rgba(56,10,5,.45)}
body.landscape .card,body.hero .card{border-radius:5vh;box-shadow:0 3.4vh 8vh rgba(56,10,5,.5)}
.hero-cards{flex:1.5;display:flex;gap:2.4%;align-items:center;justify-content:center;height:74%}
.hero-cards .card{flex:1;transform-origin:bottom center}
.hero-cards .card:nth-child(1){transform:translateY(6%) rotate(-2.5deg)}
.hero-cards .card:nth-child(3){transform:translateY(6%) rotate(2.5deg)}
.hero-cards .card:nth-child(2){transform:translateY(-2%) scale(1.06);z-index:2}

/* ---------- 卡片内部的 UI 元件（全部使用容器查询单位） ---------- */
.ui{position:absolute;inset:0;padding:3.4cqh 4cqw;display:flex;flex-direction:column;gap:2.4cqh;color:#2b1a16}
.ui-dark{background:linear-gradient(160deg,#2b1410,#4a211a)}
.dim{color:#8a6a62}
.row{display:flex;align-items:center;gap:2.4cqw;padding:2cqh 2.4cqw;background:#fff;border-radius:2.2cqh;
  box-shadow:0 .5cqh 1.6cqh rgba(150,60,40,.09)}
.logo-box{flex:none;width:8.4cqh;height:8.4cqh;border-radius:1.6cqh;display:grid;place-items:center;
  font-weight:800;color:#fff;font-size:3.2cqh;letter-spacing:-.02em}
.name{font-size:3.2cqh;font-weight:700;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{font-size:2.4cqh;margin-top:.5cqh}
.badge{flex:none;font-size:2.2cqh;font-weight:700;color:#c0432d;background:#fdeae5;
  border-radius:.9cqh;padding:.7cqh 1.2cqh}
.pill{flex:none;height:7cqh;border-radius:3.5cqh;background:#f3e3dd;display:grid;place-items:center;
  font-size:3cqh;color:#8a6a62}
.grid{display:grid;gap:2cqh 2cqw;flex:1}
.grid>div{background:#fff;border-radius:2.2cqh;padding:2cqh;display:flex;flex-direction:column;
  justify-content:center;align-items:flex-start;gap:.8cqh;box-shadow:0 .5cqh 1.6cqh rgba(150,60,40,.09)}
.grid .gname{font-size:2.9cqh;font-weight:700}
.grid .gmeta{font-size:2.1cqh;color:#a07e75}
.gicon{width:5.4cqh;height:5.4cqh;border-radius:1.4cqh;display:grid;place-items:center;margin-bottom:.4cqh}
@container (min-aspect-ratio: 1.05/1){.grid{grid-template-columns:repeat(3,1fr)}}
@container (min-aspect-ratio: 1.55/1){.grid{grid-template-columns:repeat(4,1fr)}}
@container (max-aspect-ratio: 1/1){.grid{grid-template-columns:repeat(2,1fr)}}

/* ---------- App Store 产品页 / 搜索结果卡（模拟苹果商店真实页面外观） ---------- */
body.store,body.search{background:#f5f5f7;color:#1d1d1f}
.store-wrap{height:100%;display:flex;flex-direction:column;padding:4.5% 3.5%}
.store-head{display:flex;align-items:center;gap:2.4vh}
.store-icon{flex:none;width:20vh;height:20vh;border-radius:22%;
  background:linear-gradient(135deg,#ff8f6d,#d5432f);display:grid;place-items:center;
  box-shadow:0 1vh 3vh rgba(120,40,25,.35)}
.store-icon svg{width:52%;height:52%}
.store-title{font-size:8.4vh;font-weight:800;letter-spacing:-.01em;line-height:1.12}
.store-sub{font-size:4.2vh;color:#6e6e73;margin-top:1.2vh;line-height:1.3}
.store-get{margin-left:auto;display:flex;flex-direction:column;align-items:center;gap:1.2vh}
.store-get .btn{padding:1.6vh 7vh;border-radius:6vh;background:#0a84ff;color:#fff;font-size:4.6vh;font-weight:700}
.store-get .iap{font-size:2.6vh;color:#6e6e73}
.store-strip{flex:1;display:flex;gap:1.8%;align-items:center;margin-top:4.5vh;min-height:0}
.store-strip img{height:100%;width:auto;border-radius:2.6vh;box-shadow:0 2vh 5vh rgba(0,0,0,.2)}

body.search .search-wrap{height:100%;display:flex;align-items:center;gap:4%;padding:6% 4%}
body.search .search-left{flex:none;width:24%;display:flex;flex-direction:column;gap:1.8vh}
body.search .search-icon{width:24vh;height:24vh;border-radius:22%;
  background:linear-gradient(135deg,#ff8f6d,#d5432f);display:grid;place-items:center;
  box-shadow:0 1vh 3vh rgba(120,40,25,.35)}
body.search .search-icon svg{width:52%;height:52%}
body.search .search-right{flex:1;display:flex;gap:2.2%;align-items:center;justify-content:center;height:100%;min-height:0}
body.search .search-right img{height:100%;width:auto;border-radius:2.2vh;box-shadow:0 1.6vh 4vh rgba(0,0,0,.2)}
`;

/* ============================================================
 * 3. UI 元件（每个画面一张卡）
 * ========================================================== */
const ICON = {
  tick: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.2 5.2L20 6.8"/></svg>',
  radio: '<svg viewBox="0 0 24 24" fill="none" stroke="#d5432f" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6" fill="#d5432f" stroke="none"/><path d="M12 3a9 9 0 000 18M3 12h18"/></svg>',
  radioWhite: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6" fill="#fff" stroke="none"/><path d="M12 3a9 9 0 000 18M3 12h18"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="#a07e75" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4.6 4.6"/></svg>',
  play: (c = '#fff') => `<svg viewBox="0 0 24 24" fill="${c}"><path d="M7 4.6v14.8l12.4-7.4z"/></svg>`,
  pause: '<svg viewBox="0 0 24 24" fill="#fff"><rect x="6" y="4.6" width="4.2" height="14.8" rx="1.4"/><rect x="13.8" y="4.6" width="4.2" height="14.8" rx="1.4"/></svg>',
  heart: (f = 'none') => `<svg viewBox="0 0 24 24" fill="${f}" stroke="#d5432f" stroke-width="2.2"><path d="M12 20.4S3.6 15.4 3.6 9.6A4.6 4.6 0 0112 7.5a4.6 4.6 0 018.4 2.1c0 5.8-8.4 10.8-8.4 10.8z"/></svg>`,
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="#c9b0a8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="#c9b0a8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v3"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="#ffd479"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.4L12 17.4l-5.8 3 1.1-6.4-4.7-4.6 6.5-.9z"/></svg>',
  eq: '<svg viewBox="0 0 24 24" fill="#fff"><rect x="3" y="10" width="3" height="4" rx="1.2"><animate attributeName="height" values="4;12;4" dur="1.1s" repeatCount="indefinite"/><animate attributeName="y" values="10;2;10" dur="1.1s" repeatCount="indefinite"/></rect><rect x="10.5" y="6" width="3" height="12" rx="1.2"><animate attributeName="height" values="12;4;12" dur="0.9s" repeatCount="indefinite"/><animate attributeName="y" values="6;14;6" dur="0.9s" repeatCount="indefinite"/></rect><rect x="18" y="8" width="3" height="8" rx="1.2"><animate attributeName="height" values="8;14;8" dur="1.3s" repeatCount="indefinite"/><animate attributeName="y" values="8;2;8" dur="1.3s" repeatCount="indefinite"/></rect></svg>',
};

const accentRing = (n) => {
  const palette = ['linear-gradient(135deg,#ff8f6d,#d5432f)', 'linear-gradient(135deg,#5aa9e6,#3d6fb4)',
    'linear-gradient(135deg,#f2c14e,#d98324)', 'linear-gradient(135deg,#7ed0a5,#3f9e72)',
    'linear-gradient(135deg,#a78bfa,#6d4fd6)', 'linear-gradient(135deg,#ff9ec4,#d7548c)',
    'linear-gradient(135deg,#8fd1ff,#4b8fd1)', 'linear-gradient(135deg,#ffb37a,#e0703a)'];
  return palette[n % palette.length];
};

const eqBars = (n, colors) => Array.from({ length: n }, (_, i) => {
  const h = [38, 72, 52, 88, 44, 66, 30, 60, 50, 78][i % 10];
  return `<span style="width:.9cqh;height:${h}%;border-radius:.5cqh;background:${colors[i % colors.length]}"></span>`;
}).join('');

/** 界面文案的中/英取值器 */
const L = (lang, zh, en) => (lang === 'en' ? en : zh);

/** App Store 副标题（产品页标题区用，≤30 字） */
const STORE_SUBTITLE = {
  zh: '电台也体检，越听越舒服',
  en: '40,000+ verified radio stations',
};

/** 取电台名首字母用于 logo 方块（跳过数字，如 "102.7 KIIS FM" -> "K"） */
const initial = (name) => (name.match(/[A-Za-z]/) || [name.slice(0, 1)])[0];

function row(s, i, lang = 'zh') {
  return `<div class="row">
    <div class="logo-box" style="background:${accentRing(i)}">${initial(s.name)}</div>
    <div style="flex:1;min-width:0">
      <div class="name">${s.name}</div>
      <div class="meta dim">${L(lang, s.tag, s.tagEn)}</div>
    </div>
    <span class="badge">${s.cc}</span>
  </div>`;
}

const WIDGETS = {
  welcome: (lang) => `<div class="ui" style="justify-content:center;align-items:center;text-align:center;gap:3cqh">
      <div class="logo-box" style="width:22cqh;height:22cqh;border-radius:5cqh;background:linear-gradient(135deg,#ff8f6d,#d5432f)">${ICON.radio}</div>
      <div style="font-size:6.4cqh;font-weight:800;letter-spacing:-.01em">${L(lang, '寰宇听风', 'GlobalBreezeRadio')}</div>
      <div class="dim" style="font-size:3.1cqh;line-height:1.5">${L(lang, '无广告 · 电台也体检，越听越舒服 · 高音质', 'Ad-free · 40,000+ verified stations · High fidelity')}<br/>${L(lang, '打开即听的世界之声', "The world's radio, ready to play")}</div>
      <div style="display:flex;align-items:center;justify-content:center;gap:1.6cqh;padding:2.6cqh 5cqh;border-radius:5cqh;background:linear-gradient(135deg,#e2543a,#c03a26);color:#fff;font-size:3.4cqh;font-weight:700;box-shadow:0 1.4cqh 3cqh rgba(180,50,30,.35)">
        ${ICON.play()} ${L(lang, '开始收听', 'Start listening')}
      </div>
      <div style="display:flex;gap:1.6cqh;flex-wrap:wrap;justify-content:center">
        ${[L(lang, '全球电台', 'Worldwide'), L(lang, '高音质', 'High fidelity'), L(lang, '智能搜索', 'Smart search'), L(lang, '云同步', 'Cloud sync')].map((t) => `<span style="font-size:2.5cqh;padding:1.2cqh 2cqh;border-radius:1.4cqh;background:#f7e6e0;color:#a2553f">${t}</span>`).join('')}
      </div>
    </div>`,

  home: (lang) => `<div class="ui">
      <div class="pill" style="height:8cqh;justify-content:flex-start;padding-left:3cqw;display:flex;gap:1.6cqw">
        <span style="width:4cqh;display:grid;place-items:center">${ICON.search}</span>${L(lang, '搜索电台、国家、流派……', 'Search stations, countries, genres…')}
      </div>
      <div style="padding:2.6cqh 2.6cqw;border-radius:2.6cqh;background:linear-gradient(135deg,#e2543a,#a52d1e);color:#fff;display:flex;align-items:center;gap:2.4cqw">
        <span style="width:6cqh;height:6cqh;flex:none">${ICON.eq}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:3.2cqh;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">BBC World Service</div>
          <div style="font-size:2.3cqh;opacity:.85">${L(lang, '正在播放 · 128 kbps', 'Now playing · 128 kbps')}</div>
        </div>
        <span style="width:6cqh;height:6cqh;flex:none">${ICON.pause}</span>
      </div>
      ${STATIONS.map((s, i) => row(s, i, lang)).join('')}
    </div>`,

  categories: (lang) => {
    const cats = [
      ['新闻', 'News', '#5aa9e6'], ['流行', 'Pop', '#ff9ec4'], ['摇滚', 'Rock', '#f2c14e'],
      ['爵士', 'Jazz', '#a78bfa'], ['古典', 'Classical', '#7ed0a5'], ['电子', 'Electronic', '#ffb37a'],
      ['NPR/谈话', 'Talk', '#c9a227'], ['体育', 'Sports', '#8fd1ff'], ['放松', 'Chill', '#9ad9c0'],
      ['乡村', 'Country', '#e08a5a'], ['雷鬼', 'Reggae', '#7fc98a'], ['世界音乐', 'World', '#b98ce0'],
    ];
    return `<div class="ui">
      <div style="display:flex;align-items:center;gap:2cqw">
        <span style="width:5cqh;height:5cqh">${ICON.back}</span>
        <div style="font-size:3.6cqh;font-weight:800">${L(lang, '分类浏览', 'Categories')}</div>
      </div>
      <div class="grid">
        ${cats.map(([n, e, color]) => `<div><div class="gicon" style="background:${color}33;color:${color}">${ICON.star}</div>
          <div class="gname">${lang === 'en' ? e : n}</div>${lang === 'en' ? '' : `<div class="gmeta">${e}</div>`}</div>`).join('')}
      </div>
    </div>`;
  },

  nowplaying: (lang) => `<div class="ui" style="align-items:center;justify-content:center;text-align:center;gap:2.6cqh">
      <div style="width:34cqh;height:34cqh;border-radius:4cqh;background:linear-gradient(135deg,#ff9ec4,#a52d1e);display:grid;place-items:center;box-shadow:0 2cqh 5cqh rgba(180,60,40,.35)">
        <span style="width:9cqh;height:9cqh;opacity:.95">${ICON.radio}</span>
      </div>
      <div style="font-size:4.6cqh;font-weight:800">Radio Paradise Main Mix</div>
      <div class="dim" style="font-size:2.8cqh">United States · Rock</div>
      <span class="badge" style="font-size:2.6cqh;padding:1cqh 1.8cqh">${L(lang, '320 kbps 高码率', '320 kbps high bitrate')}</span>
      <div style="display:flex;align-items:flex-end;gap:.8cqh;height:8cqh;padding:0 2cqw;width:100%;justify-content:center">
        ${eqBars(22, ['#d5432f', '#e8897a'])}
      </div>
      <div style="display:flex;align-items:center;gap:5cqh;margin-top:1cqh">
        <span style="width:5cqh;height:5cqh;color:#c9b0a8">${ICON.back}</span>
        <span style="width:11cqh;height:11cqh;border-radius:50%;background:linear-gradient(135deg,#e2543a,#c03a26);display:grid;place-items:center;box-shadow:0 1.4cqh 3.4cqh rgba(180,50,30,.4)">${ICON.pause}</span>
        <span style="width:5cqh;height:5cqh;color:#c9b0a8">${ICON.chev}</span>
      </div>
      <div style="display:flex;gap:3cqh;margin-top:1cqh;color:#d5432f">
        <span style="width:4.6cqh;height:4.6cqh">${ICON.heart('#fdeae5')}</span>
        <span style="width:4.6cqh;height:4.6cqh">${ICON.mic}</span>
      </div>
    </div>`,

  record: (lang) => `<div class="ui">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <div style="font-size:3.6cqh;font-weight:800">${L(lang, '边听边录', 'Record while listening')}</div>
        <span style="display:flex;align-items:center;gap:1cqh;font-size:2.6cqh;font-weight:700;color:#fff;background:#c0432d;padding:1cqh 1.8cqh;border-radius:1.2cqh">
          <span style="width:1.6cqh;height:1.6cqh;border-radius:50%;background:#fff"></span>REC 00:42:18
        </span>
      </div>
      <div style="display:flex;align-items:flex-end;gap:.7cqh;height:16cqh">
        ${eqBars(40, ['#d5432f', '#ff9f7d', '#f5cbc3'])}
      </div>
      <div class="dim" style="font-size:2.6cqh">${L(lang, '正在录制：Jazz Night Show · 320 kbps', 'Recording: Jazz Night Show · 320 kbps')}</div>
      <div style="flex:1;display:flex;flex-direction:column;gap:1.8cqh;min-height:0">
        ${['Jazz Night Show — 42:18', 'Morning News — 18:05', 'Late Night Beats — 12:44'].map((t, i) => `<div class="row">
          <div class="logo-box" style="background:${accentRing(i + 2)};width:7cqh;height:7cqh">${ICON.mic}</div>
          <div class="name" style="flex:1;min-width:0">${t}</div>
          <span style="width:4cqh;height:4cqh;display:grid;place-items:center;color:#c9b0a8">${ICON.chev}</span>
        </div>`).join('')}
      </div>
    </div>`,

  me: (lang) => {
    const rows = lang === 'en'
      ? [['My Favorites', '128 stations'], ['Listening History', 'Last 30 days'], ['Cloud Sync', 'Enabled'], ['Data & Quality', 'Data saver']]
      : [['我的收藏', '128 个电台'], ['收听历史', '近 30 天'], ['云端同步', '已开启'], ['数据与音质', '省流模式']];
    return `<div class="ui">
      <div style="padding:2.8cqh 2.6cqw;border-radius:2.6cqh;background:linear-gradient(135deg,#e2543a,#a52d1e);color:#fff;display:flex;align-items:center;gap:2.4cqw">
        <div style="width:12cqh;height:12cqh;border-radius:50%;background:rgba(255,255,255,.22);display:grid;place-items:center;font-size:5cqh;font-weight:800">${L(lang, '听', 'W')}</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:3.6cqh;font-weight:800">${L(lang, '听风的旅人', 'Wind Listener')}</div>
          <div style="font-size:2.4cqh;opacity:.85;margin-top:.6cqh">${L(lang, '会员有效期至 2027-04-18', 'Membership valid until 2027-04-18')}</div>
        </div>
        <span class="badge" style="background:rgba(255,255,255,.24);color:#fff">VIP</span>
      </div>
      ${rows.map(([t, s], i) => `<div class="row">
        <div class="logo-box" style="background:${accentRing(i + 1)};width:7.4cqh;height:7.4cqh">${ICON.star}</div>
        <div style="flex:1;min-width:0"><div class="name" style="font-size:3cqh">${t}</div><div class="meta dim">${s}</div></div>
        <span style="width:4cqh;height:4cqh;display:grid;place-items:center;color:#c9b0a8">${ICON.chev}</span>
      </div>`).join('')}
    </div>`;
  },

  history: (lang) => {
    const items = lang === 'en'
      ? [['Today 22:14', 'Radio Paradise Main Mix'], ['Today 09:02', 'BBC World Service'], ['Yesterday 21:37', '101 SMOOTH JAZZ'], ['Yesterday 08:15', 'KEXP 90.3 FM'], ['Mon 19:48', 'Deep House Radio']]
      : [['今天 22:14', 'Radio Paradise Main Mix'], ['今天 09:02', 'BBC World Service'], ['昨天 21:37', '101 SMOOTH JAZZ'], ['昨天 08:15', 'KEXP 90.3 FM'], ['周一 19:48', 'Deep House Radio']];
    return `<div class="ui">
      <div style="font-size:3.6cqh;font-weight:800">${L(lang, '收听历史', 'Listening History')}</div>
      ${items.map(([t, n], i) => `<div class="row">
        <div class="logo-box" style="background:${accentRing(i + 3)};width:7.4cqh;height:7.4cqh">${initial(n)}</div>
        <div style="flex:1;min-width:0"><div class="name" style="font-size:3cqh">${n}</div><div class="meta dim">${t}</div></div>
        <span style="width:4.4cqh;height:4.4cqh;display:grid;place-items:center;color:#d5432f">${ICON.heart('#fdeae5')}</span>
      </div>`).join('')}
    </div>`;
  },

  vip: (lang) => {
    const perks = lang === 'en'
      ? ['Unlimited high-bitrate stations', 'Sync favorites across devices', 'Record while listening — 2× storage', 'Early access to new features']
      : ['高品质电台，不限量收听', '跨设备云同步收藏与偏好', '边听边录，容量翻倍', '优先体验新功能'];
    return `<div class="ui">
      <div style="padding:3cqh 2.8cqw;border-radius:2.8cqh;background:linear-gradient(135deg,#3a1a14,#5d2a20);color:#fff;display:flex;flex-direction:column;gap:1cqh">
        <div style="display:flex;align-items:center;gap:1.4cqh;font-size:3.4cqh;font-weight:800;color:#ffd479">
          <span style="width:4.6cqh;height:4.6cqh">${ICON.star}</span>${L(lang, 'VIP 会员', 'VIP Member')}
        </div>
        <div style="font-size:2.7cqh;opacity:.9;line-height:1.45">${L(lang, '已开放全部功能（含高音质电台）', 'All features unlocked (incl. high-quality stations)')}</div>
      </div>
      <div style="flex:1;display:flex;flex-direction:column;gap:1.6cqh;min-height:0">
        ${perks.map((t, i) => `<div class="row">
          <div class="logo-box" style="background:${accentRing(i)};width:6.6cqh;height:6.6cqh">${ICON.tick}</div>
          <div class="name" style="flex:1;min-width:0;font-size:2.9cqh;font-weight:600;white-space:normal">${t}</div>
        </div>`).join('')}
      </div>
    </div>`;
  },

  lang: (lang) => {
    const langs = [['中文', 'Chinese', '#e2543a'], ['English', '英语', '#5aa9e6'], ['日本語', 'Japanese', '#f2c14e'],
      ['Français', '法语', '#a78bfa'], ['Deutsch', '德语', '#7ed0a5'], ['Español', '西班牙语', '#ff9ec4'],
      ['Русский', '俄语', '#8fd1ff'], ['한국어', '韩语', '#ffb37a'], ['Português', '葡萄牙语', '#9ad9c0'],
      ['Italiano', '意大利语', '#b98ce0'], ['العربية', '阿拉伯语', '#c9a227'], ['Türkçe', '土耳其语', '#7fc98a']];
    return `<div class="ui">
      <div style="display:flex;align-items:center;gap:2cqw">
        <span style="width:5cqh;height:5cqh">${ICON.back}</span>
        <div style="font-size:3.6cqh;font-weight:800">${L(lang, '语言电台', 'Language Stations')}</div>
      </div>
      <div class="grid">
        ${langs.map(([n, e, c]) => `<div><div class="gicon" style="background:${c}33;color:${c};width:6cqh;height:6cqh;font-size:3cqh;font-weight:800">${n.slice(0, 1)}</div>
          <div class="gname">${lang === 'en' ? e : n}</div><div class="gmeta">${lang === 'en' ? n : e}</div></div>`).join('')}
      </div>
    </div>`;
  },
};

/* ============================================================
 * 4. 页面组装
 * ========================================================== */
function copyBlock(c, lang, { showBullets = true } = {}) {
  return `<div class="copy">
    <div class="brand">
      <div class="logo">${ICON.radio}</div>
      <div class="brand-name">${L(lang, '寰宇听风', 'GlobalBreezeRadio')}</div>
    </div>
    <div class="headline">${c.title}</div>
    <div class="sub">${c.sub}</div>
    ${showBullets ? `<ul class="bullets">${c.bullets.map((b) => `<li><span class="tick">${ICON.tick}</span><span>${b}</span></li>`).join('')}</ul>` : ''}
  </div>`;
}

function buildSlidePage(slide, lang, orient, opts = {}) {
  const c = slide[lang];
  const card = `<div class="cardwrap"><div class="card">${WIDGETS[slide.widget](lang)}</div></div>`;
  const body = `${copyBlock(c, lang)}${card}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
    <body class="${orient}"><div class="stage">${body}</div></body></html>`;
}

/** 大图中并排的“迷你卡片”内容：行数刻意精简，保证小尺寸下不被裁切 */
function miniCards(lang) {
  return {
  home: `<div class="ui" style="gap:1.8cqh">
      <div class="pill" style="height:7cqh;justify-content:flex-start;padding-left:3cqw;display:flex;gap:1.6cqw">
        <span style="width:3.4cqh;display:grid;place-items:center">${ICON.search}</span>${L(lang, '搜索电台…', 'Search stations…')}
      </div>
      <div style="padding:2.2cqh 2.4cqw;border-radius:2.2cqh;background:linear-gradient(135deg,#e2543a,#a52d1e);color:#fff">
        <div style="font-size:3cqh;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">BBC World Service</div>
        <div style="font-size:2.2cqh;opacity:.85">${L(lang, '正在播放', 'Now playing')}</div>
      </div>
      ${STATIONS.slice(0, 3).map((s, i) => row(s, i, lang)).join('')}
    </div>`,
  nowplaying: `<div class="ui" style="align-items:center;justify-content:center;text-align:center;gap:2cqh">
      <div style="width:26cqh;height:26cqh;border-radius:3.4cqh;background:linear-gradient(135deg,#ff9ec4,#a52d1e);display:grid;place-items:center">
        <span style="width:7cqh;height:7cqh">${ICON.radio}</span>
      </div>
      <div style="font-size:3.8cqh;font-weight:800">Radio Paradise</div>
      <span class="badge">320 kbps</span>
      <div style="display:flex;align-items:flex-end;gap:.8cqh;height:6cqh;justify-content:center">${eqBars(16, ['#d5432f', '#e8897a'])}</div>
      <div style="display:flex;align-items:center;gap:4cqh">
        <span style="width:4cqh;height:4cqh;color:#c9b0a8">${ICON.back}</span>
        <span style="width:9cqh;height:9cqh;border-radius:50%;background:linear-gradient(135deg,#e2543a,#c03a26);display:grid;place-items:center">${ICON.pause}</span>
        <span style="width:4cqh;height:4cqh;color:#c9b0a8">${ICON.chev}</span>
      </div>
    </div>`,
  vip: `<div class="ui" style="gap:1.8cqh">
      <div style="padding:2.4cqh 2.4cqw;border-radius:2.4cqh;background:linear-gradient(135deg,#3a1a14,#5d2a20);color:#fff">
        <div style="display:flex;align-items:center;gap:1.2cqh;font-size:3cqh;font-weight:800;color:#ffd479">
          <span style="width:4cqh;height:4cqh">${ICON.star}</span>${L(lang, 'VIP 会员', 'VIP Member')}
        </div>
        <div style="font-size:2.2cqh;opacity:.9;margin-top:.6cqh">${L(lang, '全部功能已开放', 'All features unlocked')}</div>
      </div>
      ${[L(lang, '高音质电台不限量', 'Unlimited high-quality stations'), L(lang, '跨设备云同步', 'Sync across devices')].map((t, i) => `<div class="row">
        <div class="logo-box" style="background:${accentRing(i)};width:6cqh;height:6cqh">${ICON.tick}</div>
        <div class="name" style="flex:1;font-size:2.6cqh;font-weight:600;white-space:normal">${t}</div>
      </div>`).join('')}
      <div class="row">
        <div class="logo-box" style="background:${accentRing(3)};width:6cqh;height:6cqh">${ICON.mic}</div>
        <div class="name" style="flex:1;font-size:2.6cqh;font-weight:600;white-space:normal">${L(lang, '边听边录', 'Record while listening')}</div>
      </div>
    </div>`,
  };
}

function heroPage(lang, orient) {
  const c = SLIDES[1][lang];
  const cards = miniCards(lang);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
    <body class="${orient}"><div class="stage">
      ${copyBlock(c, lang)}
      <div class="hero-cards">
        ${[cards.home, cards.nowplaying, cards.vip].map((m) => `<div class="card">${m}</div>`).join('')}
      </div>
    </div></body></html>`;
}

/** 已渲染好的竖版截屏路径（产品页里展示的是真实截屏文件） */
const SHOT_SIZE = '1179x2556';
function shotFile(lang, id) {
  const s = SLIDES.find((x) => x.id === id);
  return `screenshots/${SHOT_SIZE}/${lang}-${s.id}-${s.slug}_${SHOT_SIZE}.png`;
}

/** 标题大图：App Store 产品页主页面（5244×2950，16:9） */
function storePageHero(lang) {
  const ids = ['01', '02', '03', '04', '05'];
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
    <body class="store"><div class="store-wrap">
      <div class="store-head">
        <div class="store-icon">${ICON.radioWhite}</div>
        <div>
          <div class="store-title">${L(lang, '寰宇听风', 'GlobalBreezeRadio')}</div>
          <div class="store-sub">${STORE_SUBTITLE[lang]}</div>
        </div>
        <div class="store-get">
          <div class="btn">${L(lang, '获取', 'GET')}</div>
          <div class="iap">${L(lang, 'App 内购买', 'In-App Purchases')}</div>
        </div>
      </div>
      <div class="store-strip">
        ${ids.map((id) => `<img src="${shotFile(lang, id)}">`).join('')}
      </div>
    </div></body></html>`;
}

/** 搜索结果大图：搜索结果里的产品页缩略卡（3840×1646，约 2.33:1） */
function storeSearchCard(lang) {
  const ids = ['01', '02', '03'];
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
    <body class="search"><div class="search-wrap">
      <div class="search-left">
        <div class="search-icon">${ICON.radioWhite}</div>
        <div class="store-title">${L(lang, '寰宇听风', 'GlobalBreezeRadio')}</div>
        <div class="store-sub">${STORE_SUBTITLE[lang]}</div>
      </div>
      <div class="search-right">
        ${ids.map((id) => `<img src="${shotFile(lang, id)}">`).join('')}
      </div>
    </div></body></html>`;
}

/* ============================================================
 * 5. 渲染规格
 * ========================================================== */
const SPECS = [
  // 用户指定的 App 截屏尺寸
  { group: 'screenshots', note: 'required', w: 1179, h: 2556, orient: 'portrait' },
  { group: 'screenshots', note: 'required', w: 2556, h: 1179, orient: 'landscape' },
  { group: 'screenshots', note: 'required', w: 1206, h: 2622, orient: 'portrait' },
  { group: 'screenshots', note: 'required', w: 2622, h: 1206, orient: 'landscape' },
  // Apple 官方「必需」尺寸（iPhone 6.9" 与 iPad 13"，TARGETED_DEVICE_FAMILY=1,2）
  { group: 'screenshots', note: 'apple-required', w: 1320, h: 2868, orient: 'portrait' },
  { group: 'screenshots', note: 'apple-required', w: 2868, h: 1320, orient: 'landscape' },
  { group: 'screenshots', note: 'ipad-13', w: 2064, h: 2752, orient: 'portrait' },     // iPad 13" 竖
  { group: 'screenshots', note: 'ipad-13', w: 2752, h: 2064, orient: 'landscape' },    // iPad 13" 横
  { group: 'screenshots', note: 'ipad-12.9', w: 2048, h: 2732, orient: 'portrait' },   // iPad 12.9" 竖
  { group: 'screenshots', note: 'ipad-12.9', w: 2732, h: 2048, orient: 'landscape' },  // iPad 12.9" 横
];

const PREVIEW_SPECS = [
  { group: 'preview', w: 1920, h: 886, orient: 'landscape' },
  { group: 'preview', w: 886, h: 1920, orient: 'portrait' },
  { group: 'preview', w: 1600, h: 1200, orient: 'landscape' },  // iPad App 预览 横
  { group: 'preview', w: 1200, h: 1600, orient: 'portrait' },   // iPad App 预览 竖
];

const HERO_SPECS = [
  // 标题大图：App Store 产品页主页面
  { group: 'hero', note: '标题大图·产品页', w: 5244, h: 2950, kind: 'store', base: 'storepage' },
  // 搜索结果大图：搜索结果里的产品页缩略卡
  { group: 'hero', note: '搜索结果大图', w: 3840, h: 1646, kind: 'search', base: 'searchresult' },
];

/* ============================================================
 * 6. 主流程
 * ========================================================== */
async function shoot(page2, html, w, h, file) {
  // 以 file:// 加载，产品页里的真实截屏图片才能作为相对路径被读取
  const tmp = path.join(OUT, '_tmp.html');
  fs.writeFileSync(tmp, html);
  await page2.setViewportSize({ width: w, height: h });
  await page2.goto('file://' + tmp, { waitUntil: 'load' });
  await page2.evaluate(() => document.fonts.ready);
  // 自适应收缩：整体版面先贴合视口，再逐张卡片收缩内部 UI，
  // 保证任何目标像素尺寸下都不会出现被裁切的内容。
  await page2.evaluate(() => {
    const body = document.body;
    for (let i = 0; i < 30; i++) {
      const ratio = Math.max(body.scrollWidth / window.innerWidth, body.scrollHeight / window.innerHeight);
      if (ratio <= 1.002) break;
      const z = parseFloat(body.style.zoom || '1') * 0.985;
      body.style.zoom = String(z);
    }
    document.querySelectorAll('.card').forEach((card) => {
      const inner = card.firstElementChild;
      if (!inner) return;
      inner.style.zoom = '1';
      for (let i = 0; i < 40; i++) {
        const over = inner.getBoundingClientRect().height / card.getBoundingClientRect().height;
        if (over <= 1.004) break;
        const z = parseFloat(inner.style.zoom || '1') * 0.985;
        inner.style.zoom = String(z);
      }
      // 卡片内部 UI 收缩后上下居中留白
      const leftover = card.clientHeight - inner.getBoundingClientRect().height;
      if (leftover > 2) inner.style.top = `${leftover / 2}px`;
    });
  });

  // 溢出自检（用渲染后真实尺寸，避免 overflow:hidden 把 layout scrollHeight 压平造成误报）
  const overflow = await page2.evaluate(() => {
    const bad = [];
    const over = (el, parent) => {
      const r = el.getBoundingClientRect();
      const p = (parent || el.parentElement).getBoundingClientRect();
      if (r.width > p.width + 4) bad.push(`W:${el.className} ${Math.round(r.width)}>${Math.round(p.width)}`);
      if (r.height > p.height + 4) bad.push(`H:${el.className} ${Math.round(r.height)}>${Math.round(p.height)}`);
    };
    document.querySelectorAll('.card').forEach((card) => {
      const inner = card.firstElementChild;
      if (inner) over(inner, card);
    });
    const sb = document.body.getBoundingClientRect();
    if (sb.width > window.innerWidth + 4) bad.push(`W:body ${Math.round(sb.width)}>${window.innerWidth}`);
    if (sb.height > window.innerHeight + 4) bad.push(`H:body ${Math.round(sb.height)}>${window.innerHeight}`);
    return bad.slice(0, 6);
  });
  if (overflow.length) console.warn(`      ⚠️ 溢出 ${path.basename(file)}:`, overflow.join(' | '));
  await page2.screenshot({ path: file });
  fs.unlinkSync(tmp);
}

async function main() {
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
  fs.mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const launchOpts = fs.existsSync(CHROME) ? { executablePath: CHROME } : {};
  const browser = await chromium.launch(launchOpts);
  const ctx = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 1179, height: 2556 } });
  const page = await ctx.newPage();
  let n = 0;

  for (const spec of SPECS) {
    if (only && only !== spec.group) continue;
    const dir = path.join(OUT, spec.group, `${spec.w}x${spec.h}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const lang of ['zh', 'en']) {
      for (const s of SLIDES) {
        const file = path.join(dir, `${lang}-${s.id}-${s.slug}_${spec.w}x${spec.h}.png`);
        await shoot(page, buildSlidePage(s, lang, spec.orient), spec.w, spec.h, file);
        n++;
      }
      console.log(`  ✅ ${spec.group} ${spec.w}x${spec.h} ${lang} (${spec.note})`);
    }
  }

  for (const spec of PREVIEW_SPECS) {
    if (only && only !== spec.group) continue;
    const dir = path.join(OUT, spec.group, `${spec.w}x${spec.h}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const lang of ['zh', 'en']) {
      const file = path.join(dir, `preview-${lang}_${spec.w}x${spec.h}.png`);
      await shoot(page, heroPage(lang, spec.orient), spec.w, spec.h, file);
      n++;
      console.log(`  ✅ preview ${spec.w}x${spec.h} ${lang}`);
    }
  }

  for (const spec of HERO_SPECS) {
    if (only && only !== spec.group) continue;
    const dir = path.join(OUT, spec.group, `${spec.w}x${spec.h}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const lang of ['zh', 'en']) {
      const html = spec.kind === 'store' ? storePageHero(lang) : storeSearchCard(lang);
      const file = path.join(dir, `${spec.base}-${lang}_${spec.w}x${spec.h}.png`);
      await shoot(page, html, spec.w, spec.h, file);
      n++;
      console.log(`  ✅ hero ${spec.w}x${spec.h} ${lang} (${spec.note})`);
    }
  }

  await browser.close();
  console.log(`\n全部完成：${n} 张 → ${OUT}`);
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });

export { SLIDES, STORE_SUBTITLE, buildSlidePage, heroPage, storePageHero, storeSearchCard };
