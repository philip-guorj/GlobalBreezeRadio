/**
 * entitlement.js 设备级权益（5.1.1(v)）行为自测 —— node 环境 + 最小 DOM/window 桩
 * 运行：node tests/manual/device-entitlement.check.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeWindow(overrides) {
  const store = {};
  const listeners = {};
  const fn = function () { return ''; };
  const w = Object.assign({
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    addEventListener: (n, cb) => { (listeners[n] = listeners[n] || []).push(cb); },
    dispatchEvent: (ev) => { (listeners[ev.type] || []).forEach((cb) => cb(ev)); return true; },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = (o || {}).detail; } },
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve(null) }),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (cb) => { try { cb(); } catch (e) {} return 0; },
    console,
    navigator: { userAgent: 'test' },
    document: { getElementById: () => null, createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }), body: { appendChild() {} }, addEventListener() {} },
    t: fn,
    _t: fn,
    brT: fn,
  }, overrides || {});
  w.window = w;
  return w;
}

function load(win) {
  const code = fs.readFileSync(path.join(__dirname, '../../www/entitlement.js'), 'utf8');
  const ctx = vm.createContext(win);
  vm.runInContext(code, ctx);
  return win;
}

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond });
  console.log((cond ? '  ✅ ' : '  ❌ ') + name + (cond ? '' : '  ' + JSON.stringify(extra)));
}

// ---- 1) 未登录 + 设备级权益 → isVip 为 true ----
let win = load(makeWindow({ isLoggedIn: () => false }));
win.Entitlement._apply({
  vip: true, logged_in: false, device_level: true, enforced: true,
  free_limits: { search: 20, category: 12, ai_daily: 5 },
  expires_at: new Date(Date.now() + 86400000 * 100).toISOString(),
});
check('未登录设备级权益 → isVip()=true', win.Entitlement.isVip() === true);
check('isDeviceLevel()=true', win.Entitlement.isDeviceLevel() === true);

// ---- 2) 服务端说 viр 但既非登录也非设备级 → 仍是会员？(应为 false) ----
win = load(makeWindow({ isLoggedIn: () => false }));
win.Entitlement._apply({ vip: true, logged_in: false, device_level: false, enforced: true });
check('无 device_level 的匿名 vip 被忽略', win.Entitlement.isVip() === false);

// ---- 3) 已登录账号权益 → isVip true, isDeviceLevel false ----
win = load(makeWindow({ isLoggedIn: () => true }));
win.Entitlement._apply({ vip: true, logged_in: true, device_level: false, enforced: true });
check('账号权益 → isVip()=true', win.Entitlement.isVip() === true);
check('账号权益 → isDeviceLevel()=false', win.Entitlement.isDeviceLevel() === false);

// ---- 4) 购买前不再强制登录：_proceedToPurchase 直接调用 onUpgrade ----
win = load(makeWindow({ isLoggedIn: () => false }));
let upgradeCalled = 0;
win.Entitlement.onUpgrade = function () { upgradeCalled++; };
let loginShown = 0;
win.showLogin = function () { loginShown++; };
win.Entitlement._proceedToPurchase('查看更多电台');
check('未登录点购买 → 直接进支付 (onUpgrade 被调用)', upgradeCalled === 1);
check('未登录点购买 → 不再弹登录页', loginShown === 0);

// ---- 5) iOS 未登录 showVipPrompt 直接进购买 ----
win = load(makeWindow({ isLoggedIn: () => false }));
win.Entitlement.state.platform = 'ios';
upgradeCalled = 0;
win.Entitlement.onUpgrade = function () { upgradeCalled++; };
win.Entitlement.showVipPrompt('查看更多电台');
check('iOS 未登录 showVipPrompt → 直接进购买', upgradeCalled === 1);

// ---- 6) 游客可加载更多（设备级 VIP） ----
win = load(makeWindow({ isLoggedIn: () => false }));
win.Entitlement.state.platform = 'ios';
win.Entitlement._apply({ vip: true, logged_in: false, device_level: true, enforced: true });
check('设备级 VIP → canLoadMore()=true', win.Entitlement.canLoadMore() === true);

// ---- 7) 缓存恢复：未登录 + deviceLevel 保留会员态 ----
const w2 = makeWindow({ isLoggedIn: () => false });
w2.localStorage.setItem('br_entitlement', JSON.stringify({
  vip: true, loggedIn: false, deviceLevel: true, enforced: true,
  freeLimits: { search: 20, category: 12, ai_daily: 5 },
  expire: Date.now() + 86400000, ts: Date.now(),
}));
win = load(w2);
check('缓存恢复：设备级会员仍为 VIP', win.Entitlement.isVip() === true);

const failed = results.filter((r) => !r.ok);
console.log('\n结果: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
process.exit(failed.length ? 1 : 0);
