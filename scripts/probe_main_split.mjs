// 探针：1570 主界面折叠双栏（左栏主界面 + 右栏极简播放页）
// 口径（用户 2026-11-14）：
//   ① 宽屏/展开态（≥840px，短边 ≥600）→ 主界面切左右双栏，右栏 = 极简页封面；
//   ② 左栏可继续用底部导航切页（本探针只验「左栏没被 inert / body 没被锁滚」）；
//   ③ 非 VIP：右栏只停封面，翻页被拦 + 弹开通引导；VIP：可翻到信息 / 相似；
//   ④ 双栏与 pl-fold-* 互斥（右栏内部必须单页三页循环，不能再劈两半）；
//   ⑤ 窄屏 / 矮横屏不启用双栏，且退出双栏后极简页回到常规（关闭）状态。
import { JSDOM } from 'jsdom';
import fs from 'fs';

const dom = new JSDOM(
    '<!doctype html><html><head></head><body>' +
    '<header id="stickyHeader"></header>' +
    '<div class="app-container"><main id="mainContent"></main></div>' +
    '<nav id="bottomNav" class="bottom-nav"></nav>' +
    '<div id="bottomPlayerBar" class="bottom-player-bar"></div>' +
    '</body></html>',
    { url: 'https://dev.breezeradio.com.cn/', pretendToBeVisual: true, runScripts: 'outside-only' }
);
const { window } = dom;
const document = window.document;

window.innerWidth = 900;   // 展开态：宽 900 ≥ 840、短边 900 ≥ 600
window.innerHeight = 1000;
// 双栏只在已登录时启用（未登录 .app-container 是 display:none !important）
document.body.classList.add('br-authenticated');
if (!window.matchMedia) {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
}

const prompts = [];
window.Entitlement = { isVip: () => !!window.__vip, showVipPrompt: (f) => prompts.push(String(f)) };
window.__vip = false;
window.t = (k, fb) => fb || k;
window.currentPlayingNow = () => false;
window.stations = [];
window.currentStationIndex = -1;
window.isFavorite = () => false;

window.eval(fs.readFileSync('/Users/apple/radio-pwa/www/pure-listen.js', 'utf8'));
const PL = window.PureListen;
if (!PL) { console.error('FAIL PureListen 未导出'); process.exit(1); }

let fails = 0;
const check = (name, cond, extra = '') => {
    console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  :: ' + extra : ''));
    if (!cond) fails++;
};
const cls = () => document.documentElement.className;
const root = () => document.getElementById('pureListenView');
const dotOn = (i) => document.querySelectorAll('.pl-dot')[i].classList.contains('pl-dot-on');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ① 启动即双栏（模块自带 initMainSplit，setTimeout 0 触发）
await wait(60);
check('① 展开态挂 html.br-main-split', cls().includes('br-main-split'), cls());
check('① 极简页挂 .pl-embed 且已激活',
    !!root() && root().classList.contains('pl-embed') && root().classList.contains('pl-active'));
check('① 极简页非 modal（无 aria-modal、role=region）',
    root().getAttribute('aria-modal') === null && root().getAttribute('role') === 'region');
check('① 右栏内部不叠加 pl-fold-*（互斥）', !/pl-fold-/.test(cls()), cls());

// ② 左栏可交互：未 inert、未被 aria-hidden、body 未锁滚
const app = document.querySelector('.app-container');
const nav = document.getElementById('bottomNav');
check('② 左栏 .app-container 未 inert', app.inert !== true && !app.hasAttribute('aria-hidden'));
check('② 左栏底部导航未 inert', nav.inert !== true && !nav.hasAttribute('aria-hidden'));
check('② body 未被锁滚（用 pl-embed-open 而非 pl-open）',
    document.body.classList.contains('pl-embed-open') && !document.body.classList.contains('pl-open'),
    document.body.className);

// ③ 非 VIP：停在封面、翻页被拦
check('③ 非 VIP 初始停在封面', dotOn(0));
document.getElementById('plDotNext').click();
check('③ 非 VIP 翻页被拦（仍封面）', dotOn(0) && !dotOn(1));
check('③ 非 VIP 弹出开通引导', prompts.length === 1 && prompts[0] === '电台信息与相似电台', JSON.stringify(prompts));

// ④ VIP：可翻到信息 / 相似
window.__vip = true;
document.getElementById('plDotNext').click();
check('④ VIP 可翻到信息页', dotOn(1));
document.getElementById('plDotNext').click();
check('④ VIP 可翻到相似页', dotOn(2));

// ⑤ VIP 中途降级 → 内嵌态不关闭、但归一回到封面
await wait(700);
window.__vip = false;
await wait(800);
check('⑤ 降级后内嵌页仍在（不关闭）', PL.isOpen() && root().classList.contains('pl-embed'));
check('⑤ 降级后自动归一回归封面（不再停在 VIP 页）', dotOn(0));

// ⑥ 视口收窄到手机宽（700 < 840）→ 退出双栏，极简页关闭
window.innerWidth = 700;
window.innerHeight = 900;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑥ 窄屏退出双栏（无 br-main-split）', !cls().includes('br-main-split'), cls());
check('⑥ 退出双栏后极简页关闭且摘掉 .pl-embed', !PL.isOpen() && !root().classList.contains('pl-embed'));
check('⑥ 退出双栏后 body 无 pl-embed-open', !document.body.classList.contains('pl-embed-open'));

// ⑦ 矮横屏（844×390，够宽但太矮）不启用双栏
window.innerWidth = 844;
window.innerHeight = 390;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑦ 矮横屏不劈（无 br-main-split）', !cls().includes('br-main-split'), cls());

// ⑧ 回到展开态 → 双栏恢复、右栏重新常驻
window.innerWidth = 1200;
window.innerHeight = 900;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑧ 回展开态恢复双栏', cls().includes('br-main-split') && PL.isOpen() && root().classList.contains('pl-embed'),
    cls());

// ⑨ 1571：点右栏 × → 关闭双栏、恢复单栏；且 resize 不会把它弹回来
document.getElementById('plCloseBtn').click();
await wait(60);
check('⑨ 点 × 后摘掉 br-main-split', !cls().includes('br-main-split'), cls());
check('⑨ 点 × 后极简页关闭、摘掉 .pl-embed', !PL.isOpen() && !root().classList.contains('pl-embed'));
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑨ 手动关闭后 resize 不自动重开双栏', !cls().includes('br-main-split'), cls());
check('⑨ 左栏解除一切限制（无 pl-embed-open）', !document.body.classList.contains('pl-embed-open'));

// ⑩ API 可手动恢复双栏
check('⑩ setMainSplit(true) 恢复双栏', PL.setMainSplit(true) === true && cls().includes('br-main-split'), cls());

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails ? 1 : 0);
