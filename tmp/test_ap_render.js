// 模拟真实 DOM，验证 refreshMinePage 5.5 段能否注入开关
const fs = require('fs');

// ---------- 最小 DOM 模拟 ----------
class FakeElement {
    constructor(id) { this.id = id; this.innerHTML = ''; this.checked = false; this.onchange = null; this.style = {}; }
    appendChild() {}
    querySelector() { return null; }
}
const elements = {};
function getElementById(id) {
    if (!elements[id]) elements[id] = new FakeElement(id);
    return elements[id];
}
const localStorageMock = (() => {
    let store = {};
    return {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
    };
})();
const fakeWin = {
    t: (k) => ({ settingsAutoPlayDesc: '启动时自动播放电台（老用户播最常听的）', settingsAutoPlay: '自动播放' }[k] || k),
    showToast: (msg) => { fakeWin._toast = msg; },
    isAutoPlayEnabled: undefined, // 模拟 settings.js 未定义时走兜底
    getElementById,
};
const fakeDoc = { getElementById, createElement: () => new FakeElement(), createTextNode: () => ({}) };

// ---------- 提取 station-manager.js 5.5 段和兜底段 ----------
const sm = fs.readFileSync('www/station-manager.js', 'utf-8');
const apStart = sm.indexOf('// ======== 5.5 自动播放开关 ========');
const fbStart = sm.indexOf('// 兜底：确保系统自动播放开关函数始终可用');
const v6Start = sm.indexOf('// ======== 6. 版本更新');
if (apStart < 0 || fbStart < 0) { console.log('[FAIL] 未找到注入段'); process.exit(1); }
const snippet = sm.slice(apStart, fbStart);
const fallbackCode = sm.slice(fbStart, v6Start);

// 预置 mineAutoPlayInfo 元素
elements['mineAutoPlayInfo'] = new FakeElement('mineAutoPlayInfo');
elements['mineAutoPlayToggle'] = new FakeElement('mineAutoPlayToggle');

// ---------- 执行 5.5 段 ----------
const run = new Function('window', 'document', 'localStorage', snippet.replace(/^\/\/ ======== 5\.5 自动播放开关 ========$/m, ''));
run(fakeWin, fakeDoc, localStorageMock);

const apInfo = elements['mineAutoPlayInfo'];
const apToggle = elements['mineAutoPlayToggle'];
const hasLabel = apInfo.innerHTML.includes('br-toggle');
const hasCheckbox = apInfo.innerHTML.includes('type="checkbox"');
const hasSlider = apInfo.innerHTML.includes('br-toggle-slider');
console.log('注入 innerHTML 含 br-toggle:', hasLabel);
console.log('注入 innerHTML 含 checkbox:', hasCheckbox);
console.log('注入 innerHTML 含 slider:', hasSlider);
if (hasLabel && hasCheckbox && hasSlider) console.log('[PASS] 5.5 段能注入完整开关 HTML');
else console.log('[FAIL] 开关 HTML 不完整');

// ---------- 测试点击切换 ----------
localStorageMock.setItem('radioAutoPlay', 'false');
apToggle.checked = false;
if (typeof apToggle.onchange === 'function') apToggle.onchange.call(apToggle);
console.log('点击后 radioAutoPlay:', localStorageMock.getItem('radioAutoPlay'), '(应为 true)');

// ---------- 执行兜底段 ----------
const runFallback = new Function('window', 'localStorage', fallbackCode.replace(/^\/\/ 兜底：确保系统自动播放开关函数始终可用.*$/m, ''));
runFallback(fakeWin, localStorageMock);
console.log('兜底 isAutoPlayEnabled 存在:', typeof fakeWin.isAutoPlayEnabled === 'function');
console.log('兜底默认值:', fakeWin.isAutoPlayEnabled(), '(应为 true)');

console.log('\n结论:', (hasLabel && hasCheckbox && hasSlider && typeof fakeWin.isAutoPlayEnabled === 'function') ? '注入逻辑本身正常，问题应在缓存/时序' : '注入逻辑有缺陷');
