// 模拟 DOM + localStorage 环境，验证我的页面自动播放开关逻辑
'use strict';

const fs = require('fs');

// 1) 验证 index.html 已插入卡片
const html = fs.readFileSync('www/index.html', 'utf-8');
if (html.includes('mineAutoPlayCard') && html.includes('mineAutoPlayInfo')) {
    console.log('[PASS] index.html 已插入自动播放卡片 (mineAutoPlayCard/mineAutoPlayInfo)');
} else {
    console.log('[FAIL] index.html 缺少自动播放卡片');
    process.exit(1);
}

// 2) 提取 station-manager.js 中的自动播放段逻辑并模拟执行
const sm = fs.readFileSync('www/station-manager.js', 'utf-8');
const apStart = sm.indexOf('// ======== 5.5 自动播放开关 ========');
const fbStart = sm.indexOf('// 兜底：确保系统自动播放开关函数始终可用');
if (apStart < 0 || fbStart < 0) {
    console.log('[FAIL] 未找到自动播放初始化段或兜底段');
    process.exit(1);
}
const snippet = [sm.slice(apStart, fbStart)];
const fallbackCode = [sm.slice(fbStart, sm.indexOf('// ======== 6. 版本更新'))];

// 构建模拟环境
function makeEnv(localStorageValue) {
    const store = {};
    if (localStorageValue !== undefined) store.radioAutoPlay = localStorageValue;
    const fakeElements = {};
    const toggle = {
        checked: false,
        onchange: null,
    };
    const info = {
        _html: '',
        set innerHTML(v) { this._html = v; },
        get innerHTML() { return this._html; },
    };
    const fakeDoc = {
        getElementById(id) {
            if (id === 'mineAutoPlayInfo') return info;
            if (id === 'mineAutoPlayToggle') return toggle;
            return null;
        },
    };
    const win = {
        document: fakeDoc,
        localStorage: {
            getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem(k, v) { store[k] = v; },
        },
        t: (k) => k, // 直接返回 key 用于断言
        showToast: () => {},
    };
    win.window = win;
    return { win, toggle, info, store };
}

// 场景 A：无历史设置（默认开）
let env = makeEnv(undefined);
let code = snippet[0].replace(/\/\/ ======== 5\.5 自动播放开关 ========/, '')
    .replace(/var apInfo = document\.getElementById\('mineAutoPlayInfo'\);/,
        'var apInfo = window.document.getElementById(\'mineAutoPlayInfo\');')
    .replace(/var apToggle = document\.getElementById\('mineAutoPlayToggle'\);/,
        'var apToggle = window.document.getElementById(\'mineAutoPlayToggle\');')
    .replace(/if \(window\.showToast\)/, 'if (false && window.showToast)');
// 用 Function 构造作用域执行
let fn = new Function('window', 'document', 'localStorage', 't', code.replace(/localStorage\./g, 'window.localStorage.').replace(/window\.t\(/g, 't('));
fn(env.win, env.win.document, env.win.localStorage, env.win.t);
console.log(env.toggle.checked === true ? '[PASS] 场景A 无设置默认开启 (checked=true)' : `[FAIL] 场景A checked=${env.toggle.checked}`);
if (env.info.innerHTML.includes('br-toggle') && env.info.innerHTML.includes('settingsAutoPlayDesc')) {
    console.log('[PASS] 场景A 注入 desc + 开关 HTML');
} else {
    console.log('[FAIL] 场景A 注入 HTML 异常:', env.info.innerHTML);
}

// 场景 B：用户已关闭 (radioAutoPlay='false')
env = makeEnv('false');
fn = new Function('window', 'document', 'localStorage', 't', code.replace(/localStorage\./g, 'window.localStorage.').replace(/window\.t\(/g, 't('));
fn(env.win, env.win.document, env.win.localStorage, env.win.t);
console.log(env.toggle.checked === false ? '[PASS] 场景B localStorage=false → 关闭' : `[FAIL] 场景B checked=${env.toggle.checked}`);

// 场景 C：用户已开启 (radioAutoPlay='true')
env = makeEnv('true');
fn = new Function('window', 'document', 'localStorage', 't', code.replace(/localStorage\./g, 'window.localStorage.').replace(/window\.t\(/g, 't('));
fn(env.win, env.win.document, env.win.localStorage, env.win.t);
console.log(env.toggle.checked === true ? '[PASS] 场景C localStorage=true → 开启' : `[FAIL] 场景C checked=${env.toggle.checked}`);

// 场景 D：点击切换 → 写入 localStorage
env = makeEnv('true');
fn = new Function('window', 'document', 'localStorage', 't', code.replace(/localStorage\./g, 'window.localStorage.').replace(/window\.t\(/g, 't('));
fn(env.win, env.win.document, env.win.localStorage, env.win.t);
env.toggle.checked = false;
env.toggle.onchange.call(env.toggle);
console.log(env.store.radioAutoPlay === 'false' ? '[PASS] 场景D 点击关闭 → radioAutoPlay=false' : `[FAIL] 场景D store=${env.store.radioAutoPlay}`);

// 场景 E：兜底 isAutoPlayEnabled 函数
env = makeEnv('false');
env.win.isAutoPlayEnabled = undefined;
let fallbackFn = new Function('window', 'localStorage', fallbackCode[0].replace(/localStorage\./g, 'window.localStorage.'));
fallbackFn(env.win, env.win.localStorage);
console.log(typeof env.win.isAutoPlayEnabled === 'function' && env.win.isAutoPlayEnabled() === false
    ? '[PASS] 场景E 兜底 isAutoPlayEnabled 生效 (false→不自动播放)'
    : '[FAIL] 场景E 兜底异常');
env = makeEnv(undefined);
env.win.isAutoPlayEnabled = undefined;
fallbackFn = new Function('window', 'localStorage', fallbackCode[0].replace(/localStorage\./g, 'window.localStorage.'));
fallbackFn(env.win, env.win.localStorage);
console.log(env.win.isAutoPlayEnabled() === true
    ? '[PASS] 场景E2 兜底默认开启'
    : '[FAIL] 场景E2 兜底默认值异常');

console.log('\nRESULT: ALL DONE');
