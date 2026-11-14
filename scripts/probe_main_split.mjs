// 探针：主界面折叠双栏（按需触发 / 方向分流）
// 口径（用户 2026-11-14，历经 1572 → 1573 → 1574 三次修正）：
//   1572「内屏展开时初始显示宽屏单栏，点迷你播放栏右端箭头后，右栏极简播放页、
//         左栏主页/探索/我的」；
//   1574「左右分屏限定在一个屏幕方向，另外一个上下分屏」→ 用户拍板：
//        · h（左右方向，auto 档=横屏）→ 主界面左右双栏；
//        · v（上下方向，auto 档=竖屏）→ 不进主界面双栏，点箭头打开全屏极简页的
//          上下分栏（pl-fold-split：上半屏身份 + 下半屏主体，三页循环）。
//   分栏方向设置沿用 brFoldAxis：auto=横左右/竖上下，swap=互换，h=总是左右，v=总是上下。
// 断言顺序：
//   ①~⑪ 左右方向：单栏启动 / 点箭头进双栏 / 左栏可交互 / VIP 门控 / 窄屏退出 /
//         × 关闭回单栏 / resize 不弹回；
//   ⑫⑬ 1573 回归：780×700 内屏能进双栏且极简页不叠加 pl-fold-*；
//   ⑭ 1574：竖屏方向不进主界面双栏，VIP 全屏极简页挂 pl-fold-split；
//   ⑮ 1574：swap 档方向互换；⑯ h/v 强制档。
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

// 1574：主流程必须跑在「左右方向」（横屏），否则按新口径会落到上下方向。
window.innerWidth = 1000;  // 横屏：宽 1000 ≥ 620、短边 900 ≥ 560
window.innerHeight = 900;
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

// ① 展开态启动 → 单栏（不自动劈）
await wait(80);
check('① 展开态启动仍为单栏（不挂 br-main-split）', !cls().includes('br-main-split'), cls());
check('① 启动时极简页未打开', !PL.isOpen(), String(PL.isOpen()));
check('① canMainSplit() 为 true（具备分栏能力）', PL.canMainSplit() === true);
check('① isMainSplit() 为 false', PL.isMainSplit() === false);

// ② 点箭头等价：ententerMainSplit()
const entered = PL.enterMainSplit();
await wait(60);
check('② enterMainSplit() 返回 true', entered === true, String(entered));
check('② 挂 html.br-main-split', cls().includes('br-main-split'), cls());
check('② 极简页挂 .pl-embed 且已激活',
    !!root() && root().classList.contains('pl-embed') && root().classList.contains('pl-active'));
check('② 极简页非 modal（无 aria-modal、role=region）',
    root().getAttribute('aria-modal') === null && root().getAttribute('role') === 'region');
check('② 右栏内部不叠加 pl-fold-*（互斥）', !/pl-fold-/.test(cls()), cls());

// ③ 左栏可交互：未 inert、未被 aria-hidden、body 未锁滚
const app = document.querySelector('.app-container');
const nav = document.getElementById('bottomNav');
check('③ 左栏 .app-container 未 inert', app.inert !== true && !app.hasAttribute('aria-hidden'));
check('③ 左栏底部导航未 inert', nav.inert !== true && !nav.hasAttribute('aria-hidden'));
check('③ body 未被锁滚（用 pl-embed-open 而非 pl-open）',
    document.body.classList.contains('pl-embed-open') && !document.body.classList.contains('pl-open'),
    document.body.className);

// ④ 非 VIP：停在封面、翻页被拦
check('④ 非 VIP 初始停在封面', dotOn(0));
document.getElementById('plDotNext').click();
check('④ 非 VIP 翻页被拦（仍封面）', dotOn(0) && !dotOn(1));
check('④ 非 VIP 弹出开通引导', prompts.length === 1 && prompts[0] === '电台信息与相似电台', JSON.stringify(prompts));

// ⑤ VIP：可翻到信息 / 相似
window.__vip = true;
document.getElementById('plDotNext').click();
check('⑤ VIP 可翻到信息页', dotOn(1));
document.getElementById('plDotNext').click();
check('⑤ VIP 可翻到相似页', dotOn(2));

// ⑥ VIP 中途降级 → 内嵌态不关闭、但归一回到封面
await wait(700);
window.__vip = false;
await wait(800);
check('⑥ 降级后内嵌页仍在（不关闭）', PL.isOpen() && root().classList.contains('pl-embed'));
check('⑥ 降级后自动归一回归封面（不再停在 VIP 页）', dotOn(0));

// ⑦ 视口收窄到「不够分栏」（560 < MAIN_SPLIT_MIN_W=620）→ 能力失效，自动退出双栏
window.innerWidth = 560;
window.innerHeight = 900;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑦ 窄屏自动退出双栏（无 br-main-split）', !cls().includes('br-main-split'), cls());
check('⑦ 退出双栏后极简页关闭且摘掉 .pl-embed', !PL.isOpen() && !root().classList.contains('pl-embed'));
check('⑦ 退出双栏后 body 无 pl-embed-open', !document.body.classList.contains('pl-embed-open'));
check('⑦ 窄屏下 canMainSplit() 为 false', PL.canMainSplit() === false);

// ⑧ 能力不足时 enterMainSplit() 必须返回 false（调用方据此退回全屏极简页）
check('⑧ 窄屏 enterMainSplit() 返回 false', PL.enterMainSplit() === false);

// ⑨ 回到展开态 → 不自动重开（意图已被能力失效清掉）
window.innerWidth = 1200;
window.innerHeight = 900;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑨ 回展开态不自动双栏（仍单栏）', !cls().includes('br-main-split'), cls());
check('⑨ 回展开态极简页未打开', !PL.isOpen());

// ⑩ 再次点箭头 → 双栏恢复
check('⑩ 再次 enterMainSplit() 恢复双栏', PL.enterMainSplit() === true && cls().includes('br-main-split'), cls());
check('⑩ 右栏重新常驻', PL.isOpen() && root().classList.contains('pl-embed'));

// ⑪ 点右栏 × → 退出双栏、回单栏；resize 不弹回
document.getElementById('plCloseBtn').click();
await wait(60);
check('⑪ 点 × 后摘掉 br-main-split', !cls().includes('br-main-split'), cls());
check('⑪ 点 × 后极简页关闭、摘掉 .pl-embed', !PL.isOpen() && !root().classList.contains('pl-embed'));
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑪ 退出后 resize 不自动重开双栏', !cls().includes('br-main-split'), cls());
check('⑪ 左栏解除一切限制（无 pl-embed-open）', !document.body.classList.contains('pl-embed-open'));

// ⑫ 1573 核心回归：折叠内屏典型尺寸（780×700，宽 < 旧阈值 840）
//    a) 必须判定为可双栏；b) 未进双栏时「全屏极简页」不得再自带 pl-fold-*，
//    否则用户看到的就是「左半封面 + 右半信息页」（老非报的困惑）。
window.innerWidth = 780;
window.innerHeight = 700;
window.dispatchEvent(new window.Event('resize'));
await wait(260);
check('⑫ 780x700 内屏 canMainSplit() 为 true（旧 840 门槛已修复）', PL.canMainSplit() === true);
window.__vip = true;
PL.open();                       // 全屏（非内嵌）呼出
await wait(60);
check('⑫ 全屏极简页不挂 pl-fold-*（形态互斥）', !/pl-fold-/.test(cls()), cls());
check('⑫ 全屏极简页为单页形态（pl-active、无 pl-embed）',
    root().classList.contains('pl-active') && !root().classList.contains('pl-embed'));
document.getElementById('plDotNext').click();
check('⑫ 单页形态下 VIP 可直接翻到信息页', dotOn(1));
PL.close();
await wait(60);

// ⑬ 同一尺寸下点箭头 → 进双栏，右栏仍单页三页循环
check('⑬ 780x700 enterMainSplit() 成功', PL.enterMainSplit() === true && cls().includes('br-main-split'), cls());
check('⑬ 双栏下仍无 pl-fold-*', !/pl-fold-/.test(cls()), cls());
document.getElementById('plDotNext').click();
check('⑬ 右栏可翻信息页（三页循环）', dotOn(1));

// ⑭ 1575：旋转 h → v **直接切换形态、不经过满屏状态**
//   迁移前状态：780×700 双栏、右栏已翻到信息页（dotOn(1)）。
//   旧实现会先 closeEmbed() 关掉整个播放页露出主界面，用户得重新点箭头；
//   现要求：摘 br-main-split、挂 pl-fold-split，播放页全程不关、pane 不重置。
window.__vip = true;             // 保持信息页可达，便于验证 pane 迁移
window.innerWidth = 700;
window.innerHeight = 1000;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
check('⑭ 竖屏 getSplitDirection() = v', PL.getSplitDirection() === 'v', PL.getSplitDirection());
check('⑭ 竖屏 canMainSplit() 为 false（左右双栏只在一个方向）', PL.canMainSplit() === false);
check('⑭ 转竖屏摘掉 br-main-split', !cls().includes('br-main-split'), cls());
check('⑭ 迁移全程播放页未关闭（不经过满屏）', PL.isOpen() === true, String(PL.isOpen()));
check('⑭ 迁移后 pane 保留（仍在信息页）', dotOn(1), document.querySelectorAll('.pl-dot-on').length + '');
check('⑭ 迁移后挂 pl-fold-split（上下分屏）', cls().includes('pl-fold-split'), cls());
check('⑭ 上下方向不挂 pl-fold-vsplit（左右分栏被限定在另一方向）', !cls().includes('pl-fold-vsplit'), cls());
check('⑭ 迁移后为全屏 modal（非内嵌）',
    root().getAttribute('aria-modal') === 'true' && !root().classList.contains('pl-embed'));
check('⑭ 上下分栏态 × 读作「关闭双栏」',
    document.getElementById('plCloseBtn').getAttribute('aria-label') === '关闭双栏',
    document.getElementById('plCloseBtn').getAttribute('aria-label'));
check('⑭ 竖屏 enterMainSplit() 返回 true（接管上下分栏，不再 fallback）', PL.enterMainSplit() === true);

// ⑰ 1575：反向旋转 v → h，直接切回主界面左右双栏
window.innerWidth = 1000;
window.innerHeight = 700;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
check('⑰ 转横屏 getSplitDirection() = h', PL.getSplitDirection() === 'h', PL.getSplitDirection());
check('⑰ 直接挂回 br-main-split', cls().includes('br-main-split'), cls());
check('⑰ 反向迁移全程播放页未关闭', PL.isOpen() === true, String(PL.isOpen()));
check('⑰ 反向迁移后 pane 保留（仍在信息页）', dotOn(1));
check('⑰ 极简页回到内嵌右栏（pl-embed、非 modal）',
    root().classList.contains('pl-embed') && root().getAttribute('aria-modal') === null);
check('⑰ 摘掉 pl-fold-*（两套分栏互斥）', !/pl-fold-/.test(cls()), cls());
check('⑰ 左栏解除 inert、body 未被锁滚',
    app.inert !== true && !document.body.classList.contains('pl-open'), document.body.className);
PL.exitMainSplit();
await wait(60);
check('⑰ × 退出后彻底回单栏（意图已清、页面已关）',
    !PL.isOpen() && !cls().includes('br-main-split'), cls());

// ⑮ 1574：swap 档 → 方向互换（竖屏变左右、横屏变上下）
//   ⑰ 结束时视口停在横屏 1000×700，这里先切回竖屏再验证 swap。
window.innerWidth = 700;
window.innerHeight = 1000;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
PL.setFoldAxis('swap');
await wait(300);
check('⑮ swap 档竖屏 → h（左右方向）', PL.getSplitDirection() === 'h', PL.getSplitDirection());
check('⑮ swap 档竖屏可进主界面双栏', PL.canMainSplit() === true && PL.enterMainSplit() === true);
PL.exitMainSplit();
await wait(60);
window.innerWidth = 1000;
window.innerHeight = 700;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
check('⑮ swap 档横屏 → v（上下方向）', PL.getSplitDirection() === 'v', PL.getSplitDirection());
check('⑮ swap 档横屏不进主界面双栏', PL.canMainSplit() === false);

// ⑯ 1574：h / v 强制档，不随转屏变化
PL.setFoldAxis('h');
await wait(300);
check('⑯ h 档横屏仍为左右方向', PL.getSplitDirection() === 'h' && PL.canMainSplit() === true);
window.innerWidth = 700;
window.innerHeight = 1000;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
check('⑯ h 档竖屏仍为左右方向', PL.getSplitDirection() === 'h', PL.getSplitDirection());
PL.setFoldAxis('v');
await wait(300);
check('⑯ v 档竖屏为上下方向、不进双栏', PL.getSplitDirection() === 'v' && PL.canMainSplit() === false);
window.innerWidth = 1000;
window.innerHeight = 700;
window.dispatchEvent(new window.Event('resize'));
await wait(300);
check('⑯ v 档横屏仍为上下方向、不进双栏', PL.getSplitDirection() === 'v' && PL.canMainSplit() === false);
PL.setFoldAxis('auto');
await wait(300);
check('⑯ 恢复 auto 档后横屏回到左右方向', PL.getSplitDirection() === 'h' && PL.canMainSplit() === true);

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails ? 1 : 0);
