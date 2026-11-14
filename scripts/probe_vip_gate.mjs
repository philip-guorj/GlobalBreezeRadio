// 探针：1569 极简播放页 VIP 边界改动验证（jsdom + 纯逻辑，不连网）
// 口径（用户 2026-11-14 拍板）：
//   ① 非 VIP 可以 open() 打开极简播放页（封面）；
//   ② 非 VIP 切到「电台信息(1)/相似电台(2)」被 setPane 拦截并弹开通引导；
//   ③ pl-fold-* 分栏形态仅 VIP；
//   ④ VIP 一切照常。
import { JSDOM } from 'jsdom';
import fs from 'fs';

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://dev.breezeradio.com.cn/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
});
const { window } = dom;
const document = window.document;

window.innerWidth = 610;
window.innerHeight = 900; // 竖屏、短边 610 >= DEV_FOLD_MIN_SHORT(600) → 命中极简页折叠分栏阈值
// 1573：宽度取 610（< MAIN_SPLIT_MIN_W=620），刻意避开「主界面双栏」的几何口径——
// 1573 起「几何够分栏」的设备极简页不再自带 pl-fold-*（形态互斥），
// 本探针要验的是「不可双栏设备上的全屏 modal 形态 + VIP 边界」（双栏另有 probe_main_split.mjs）。
if (!window.matchMedia) {
    window.matchMedia = function () {
        return { matches: false, addEventListener() {}, removeEventListener() {} };
    };
}

const prompts = [];
window.Entitlement = {
    isVip: () => !!window.__vip,
    showVipPrompt: (f) => { prompts.push(String(f)); },
};
window.__vip = false;
window.t = (k, fb) => fb || k;
window.currentPlayingNow = () => false;
window.stations = [];
window.currentStationIndex = -1;
window.isFavorite = () => false;

const src = fs.readFileSync('/Users/apple/radio-pwa/www/pure-listen.js', 'utf8');
window.eval(src);

const PL = window.PureListen;
if (!PL) { console.error('FAIL PureListen 未导出'); process.exit(1); }

let fails = 0;
function check(name, cond, extra = '') {
    console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  :: ' + extra : ''));
    if (!cond) fails++;
}
const dotOn = (i) => document.querySelectorAll('.pl-dot')[i].classList.contains('pl-dot-on');

// ① 非 VIP open
PL.open();
check('① 非 VIP open() 成功（页面打开）', PL.isOpen() === true);
check('① 初始停在封面页（dot0 亮）', dotOn(0));

// ② 非 VIP 尝试翻到下一页（信息页）
document.getElementById('plDotNext').click();
check('② 非 VIP 翻页被拦（仍停封面）', dotOn(0) && !dotOn(1));
check('② 弹出了开通引导', prompts.length === 1, JSON.stringify(prompts));
check('② 引导文案为「电台信息与相似电台」', prompts[0] === '电台信息与相似电台');

// ③ VIP 放行
window.__vip = true;
document.getElementById('plDotNext').click();
check('③ VIP 可翻到信息页（dot1 亮）', dotOn(1) && !dotOn(0));
check('③ VIP 翻页不再弹窗', prompts.length === 1);

// ④ VIP 中途降级 → 轮询静默关闭
await new Promise((r) => setTimeout(r, 700));
window.__vip = false;
await new Promise((r) => setTimeout(r, 800));
check('④ VIP 到期/退出后极简页自动关闭', PL.isOpen() === false);

// ⑤ 非 VIP 开页不带 pl-fold-* 类
PL.open();
check('⑤ 非 VIP 无任何 pl-fold-* 分栏类',
    !document.documentElement.className.includes('pl-fold-'),
    document.documentElement.className);

// ⑥ VIP 开页有 pl-fold-* 类（沙箱竖屏 → pl-fold-split）
PL.close();
window.__vip = true;
PL.open();
check('⑥ VIP 开页挂 pl-fold-*（竖屏 split）',
    /pl-fold-(split|vsplit)/.test(document.documentElement.className),
    document.documentElement.className);

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails ? 1 : 0);
