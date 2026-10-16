/**
 * 寰宇听风 · Apple 内购（IAP）购买流程
 *
 * 依赖插件：cordova-plugin-purchase v13（Capacitor 兼容 Cordova 插件）
 * 全局对象：CdvPurchase
 * 同步原生：npm install && npx cap sync ios
 *
 * 购买链路：
 *   点「开通会员」→ Entitlement.onUpgrade → 拉商品（App Store 本地化价格）
 *     → store.order() → 系统支付弹窗
 *     → approved → t.verify() → 触发 store.validator（自定义函数）
 *     → validator 拿到 appStoreReceipt（base64）→ POST 我们服务端校验并发放权益
 *     → 回调 ok → verified → finish()（不 finish 交易会一直卡在队列被反复回调）
 *     → Entitlement.refresh()
 *
 * 权益由服务端发放（账号级），客户端不自行判定是否购买成功。
 *
 * 关键字段（已从 node_modules/cordova-plugin-purchase/www/store.d.ts 核对）：
 *   CdvPurchase.Platform.APPLE_APPSTORE === 'ios-appstore'
 *   CdvPurchase.ProductType.PAID_SUBSCRIPTION
 *   validator 入参 body.transaction.appStoreReceipt = base64 的 Apple 收据
 *   （注意：Google 那个字段才叫 receipt，Apple 是 appStoreReceipt）
 */
(function (global) {
    'use strict';

    // 订阅产品 ID —— App Store Connect 自动续订订阅（BreezeRadio_Yearly）
    var PRODUCT_IDS = global.BR_IAP_PRODUCT_IDS || ['BreezeRadio_Yearly'];

    var store = null;
    var purchasing = false;
    var booted = false;
    var retry = 0;

    function v2Base() {
        var b = (typeof global.getApiUrl === 'function')
            ? global.getApiUrl('')
            : 'https://breezeradio.com.cn/api/v1';
        return b.replace(/\/v1\/?$/, '/v2');
    }

    function token() {
        try { return global.localStorage.getItem('brUserToken') || ''; } catch (e) { return ''; }
    }

    function toast(msg) {
        try { if (typeof global.showToast === 'function') { global.showToast(msg); return; } } catch (e) {}
        console.log('[iap] ' + msg);
    }

    // i18n 辅助：走 window.t()，缺失 key 时回退原文。
    // ⚠️ i18n-manager.js 的 t() 在找不到翻译时会「返回 key 本身」，
    // 因此 s === k 也必须视为缺失，否则弹窗会显示 vipTitle / vipSub 这类原始键名。
    function _t2(k, d) {
        try {
            if (typeof global.t === 'function') {
                var s = global.t(k);
                if (s && s !== k) return s;
            }
        } catch (e) {}
        return d;
    }

    function isAvailable() { return !!store; }

    // ============ 服务端校验 ============
    function verifyOnServer(receipt) {
        if (!receipt) return Promise.resolve({ ok: false });
        var headers = { 'Content-Type': 'application/json' };
        var tk = token();
        if (tk) headers['Authorization'] = 'Bearer ' + tk;

        return fetch(v2Base() + '/iap/apple/verify', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                receipt_data: receipt,
                device_id: (global.Entitlement && global.Entitlement.deviceId)
                    ? global.Entitlement.deviceId() : ''
            })
        })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                if (j && j.status === 'ok') return { ok: true, productId: j.product_id, expiresAt: j.expires_at };
                console.warn('[iap] 服务端校验未通过', j);
                return { ok: false };
            })
            .catch(function (e) {
                console.warn('[iap] 校验请求失败', e);
                return { ok: false };
            });
    }

    // ============ 自定义校验器：拿到收据 → 交给我们的服务端 ============
    function setupValidator() {
        store.validator = function (body, callback) {
            var tx = (body && body.transaction) || {};
            var receipt = tx.appStoreReceipt || (body && body.receipt) || '';
            console.log('[iap] 收到校验请求, 收据长度=' + (receipt ? receipt.length : 0));

            verifyOnServer(receipt).then(function (res) {
                if (!res.ok) {
                    callback({ ok: false, code: 6778001, message: _t2('iapServerVerifyFail', '服务器校验失败') });
                    purchasing = false;
                    toast(_t2('iapVerifying', '支付已受理，正在核实，请稍后重试'));
                    return;
                }
                var pid = tx.id || res.productId || (PRODUCT_IDS[0] || '');
                var expiry = res.expiresAt ? new Date(res.expiresAt).getTime() : undefined;

                callback({
                    ok: true,
                    data: {
                        transaction: { type: 'ios-appstore', id: pid },
                        collection: [{
                            id: pid,
                            productId: pid,
                            platform: global.CdvPurchase.Platform.APPLE_APPSTORE,
                            purchaseDate: Date.now(),
                            expiryDate: expiry,
                            isExpired: false
                        }]
                    }
                });

                purchasing = false;
                var E = global.Entitlement;
                var refreshed = (E && typeof E.refresh === 'function') ? E.refresh() : null;
                var showDone = function () {
                    // 开通成功 → 欢迎/祝贺页（「开始畅听」会重放被拦截的操作）
                    if (E && typeof E.showActivated === 'function') E.showActivated();
                    else toast(_t2('iapSuccess', '开通成功，感谢支持！'));
                };
                if (refreshed && typeof refreshed.then === 'function') refreshed.then(showDone, showDone);
                else showDone();
            });
        };
    }

    // ============ 初始化 ============
    function init() {
        if (booted) return;
        var Cdv = global.CdvPurchase;
        if (!Cdv || !Cdv.store) {
            // 插件尚未就绪（Cordova 插件需 deviceready），有限次重试
            if (retry++ < 20) setTimeout(init, 500);
            return;
        }
        booted = true;
        store = Cdv.store;

        // 注册订阅商品
        var reg = PRODUCT_IDS.map(function (pid) {
            return {
                id: pid,
                type: Cdv.ProductType.PAID_SUBSCRIPTION,
                platform: Cdv.Platform.APPLE_APPSTORE
            };
        });
        try { store.register(reg); } catch (e) { console.warn('[iap] 注册商品失败', e); }

        setupValidator();

        store.when()
            .approved(function (t) { t.verify(); })
            .verified(function (r) { r.finish(); })
            .finished(function () {
                purchasing = false;
                if (global.Entitlement) global.Entitlement.refresh();
            });

        try {
            store.initialize([Cdv.Platform.APPLE_APPSTORE]);
        } catch (e) {
            console.warn('[iap] store.initialize 失败', e);
        }
        console.log('[iap] 初始化完成');
    }

    // ============ 购买 / 恢复 ============
    function buy(productId) {
        if (!store) { toast(_t2('iapNoIAP', '当前环境不支持内购')); return; }
        if (purchasing) return;
        purchasing = true;
        try {
            var offer = store.get(productId);
            var ret = offer ? store.order(offer) : null;
            if (ret && typeof ret.catch === 'function') {
                ret.catch(function (e) {
                    purchasing = false;
                    toast(_t2('iapBuyFailed', '无法发起购买：') + ((e && e.message) || _t2('iapUnknownErr', '未知错误')));
                });
            }
            if (!ret) {
                purchasing = false;
                toast(_t2('iapNotReady', '商品尚未就绪，请稍后重试'));
            }
        } catch (e) {
            purchasing = false;
            console.warn('[iap] 发起购买异常', e);
        }
    }

    function restore() {
        if (!store || typeof store.restorePurchases !== 'function') {
            toast(_t2('iapNoRestore', '当前环境不支持恢复购买'));
            return;
        }
        try { store.restorePurchases(); } catch (e) { /* ignore */ }
    }

    // ============ 购买弹层 ============
    function productRows() {
        var out = [];
        if (!store) return out;
        PRODUCT_IDS.forEach(function (pid) {
            var p = store.get(pid);
            if (!p) return;
            var price = '';
            try {
                price = (p.pricing && (p.pricing.localizedPrice || p.pricing.price)) || '';
            } catch (e) { /* ignore */ }
            out.push({ id: pid, title: p.title || pid, price: price });
        });
        return out;
    }

    function showPurchase() {
        var old = document.getElementById('br-iap-modal');
        if (old) old.remove();

        var wrap = document.createElement('div');
        wrap.id = 'br-iap-modal';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-label', _t2('vipWechatTitle', '开通 VIP 会员'));
        wrap.tabIndex = -1;
        wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;'
            + 'align-items:center;justify-content:center;background:rgba(0,0,0,.45);'
            + 'backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);';
        var _prevFocus = document.activeElement;
        function _iapFocusable() {
            return Array.prototype.slice.call(
                box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
            ).filter(function (el) { return !el.disabled; });
        }
        function _iapClose() {
            document.removeEventListener('keydown', _iapKey);
            wrap.remove();
            if (_prevFocus && typeof _prevFocus.focus === 'function') { try { _prevFocus.focus(); } catch (e) {} }
        }
        // 键盘可达性：Esc 关闭 + Tab/Shift+Tab 在弹窗内循环（焦点陷阱，原则12/无障碍）
        function _iapKey(ev) {
            if (ev.key === 'Escape') { ev.preventDefault(); _iapClose(); return; }
            if (ev.key === 'Tab') {
                var f = _iapFocusable();
                var list = f.length ? f : [wrap];
                var first = list[0], last = list[list.length - 1];
                if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
                else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
            }
        }
        document.addEventListener('keydown', _iapKey);

        var box = document.createElement('div');
        box.style.cssText = 'width:88%;max-width:360px;background:var(--modal-bg, rgba(255,255,255,.82));'
            + 'border:1px solid var(--modal-border, rgba(0,0,0,.08));border-radius:16px;'
            + 'padding:22px 20px 14px;font-family:-apple-system,system-ui,"PingFang SC",sans-serif;'
            + 'box-shadow:0 12px 40px rgba(0,0,0,.25);'
            + 'backdrop-filter:blur(30px) saturate(180%);-webkit-backdrop-filter:blur(30px) saturate(180%);';

        var h = document.createElement('div');
        h.textContent = _t2('vipTitle', '订阅VIP，无限畅听');
        h.style.cssText = 'font-size:var(--font-18);font-weight:600;text-align:center;color:#111;margin-bottom:12px;';

        box.appendChild(h);

        // VIP 权益清单（作为购买理由展示）
        var benefits = [
            _t2('vipB1', '无限畅听全部电台'),
            _t2('vipB2', '搜索无限制，解锁全部结果'),
            _t2('vipB3', '收藏云端同步'),
            _t2('vipB4', 'AI 智能搜索与推荐'),
            _t2('vipB5', '高音质')
        ];
        var benefitBox = document.createElement('div');
        benefitBox.style.cssText = 'margin:0 0 16px;padding:10px 14px;border-radius:12px;'
            + 'background:rgba(0,122,255,.07);text-align:left;';
        benefits.forEach(function (txt) {
            var row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:flex-start;gap:7px;'
                + 'font-size:var(--font-sm);color:#333;padding:3px 0;line-height:1.45;';
            var tick = document.createElement('span');
            tick.textContent = '✓';
            tick.style.cssText = 'color:var(--ios-blue,#007aff);font-weight:700;flex:0 0 auto;';
            var tx = document.createElement('span');
            tx.textContent = txt;
            row.appendChild(tick);
            row.appendChild(tx);
            benefitBox.appendChild(row);
        });
        box.appendChild(benefitBox);

        var rows = productRows();
        if (!isAvailable()) {
            var tip = document.createElement('div');
            tip.textContent = _t2('iapNoIAPTip', '当前环境不支持应用内购买，请在 App 内操作。');
            tip.style.cssText = 'font-size:var(--font-md);color:#999;text-align:center;padding:16px 0;';
            box.appendChild(tip);
        } else if (!rows.length) {
            var loading = document.createElement('div');
            loading.textContent = _t2('iapLoading', '正在从 App Store 获取商品信息…');
            loading.style.cssText = 'font-size:var(--font-md);color:#999;text-align:center;padding:16px 0;';
            box.appendChild(loading);
        } else {
            rows.forEach(function (r) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = r.title + '  ' + (r.price || '');
                btn.style.cssText = 'display:block;width:100%;margin-bottom:10px;padding:13px 0;'
                    + 'border:0;border-radius:10px;background:var(--ios-blue);color:#fff;'
                    + 'font-size:var(--font-15);font-weight:600;cursor:pointer;';
                btn.onclick = function () { buy(r.id); };
                box.appendChild(btn);
            });
        }

        // 「恢复已购」「以后再说」水平左右排列，并加大点击区域
        var footRow = document.createElement('div');
        footRow.style.cssText = 'display:flex;align-items:center;margin-top:10px;';

        var restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.textContent = _t2('restorePurchase', '恢复已购');
        restoreBtn.style.cssText = 'flex:1 1 0;width:50%;box-sizing:border-box;border:0;background:transparent;'
            + 'appearance:none;-webkit-appearance:none;font-family:inherit;font-weight:400;text-align:center;'
            + 'font-size:var(--font-sm);color:var(--ios-blue);cursor:pointer;padding:11px 0;margin-right:10px;line-height:1.4;';
        restoreBtn.onclick = function () { restore(); };
        footRow.appendChild(restoreBtn);

        var later = document.createElement('button');
        later.type = 'button';
        later.textContent = _t2('maybeLater', '以后再说');
        later.style.cssText = 'flex:1 1 0;width:50%;box-sizing:border-box;border:0;background:transparent;'
            + 'appearance:none;-webkit-appearance:none;font-family:inherit;font-weight:400;text-align:center;'
            + 'font-size:var(--font-sm);color:#999;cursor:pointer;padding:11px 0;line-height:1.4;';
        later.onclick = function () { _iapClose(); };
        footRow.appendChild(later);

        box.appendChild(footRow);

        // 弹窗打开期间切换语言 → 即时重绘文案（静态 applyTranslations 不覆盖动态节点）
        var _iapUnsub = null;
        var _iapSubbed = false;
        function _updateIapTexts() {
            h.textContent = _t2('vipTitle', '订阅VIP，无限畅听');
            var bs = benefitBox.querySelectorAll('span:last-child');
            bs.forEach(function (sp, i) { if (benefits[i]) sp.textContent = _t2('vipB' + (i + 1), benefits[i]); });
            restoreBtn.textContent = _t2('restorePurchase', '恢复已购');
            later.textContent = _t2('maybeLater', '以后再说');
        }
        if (window.eventBus && typeof window.eventBus.on === 'function') {
            _iapUnsub = window.eventBus.on('language-changed', _updateIapTexts);
            _iapSubbed = true;
            var _origIapClose = _iapClose;
            _iapClose = function () {
                if (_iapSubbed && _iapUnsub) { try { _iapUnsub(); } catch (e) {} _iapSubbed = false; }
                _origIapClose();
            };
        }

        wrap.appendChild(box);
        wrap.addEventListener('click', function (e) { if (e.target === wrap) _iapClose(); });
        document.body.appendChild(wrap);
        setTimeout(function () { var f = _iapFocusable(); if (f.length) { try { f[0].focus(); } catch (e) {} } else { try { wrap.focus(); } catch (e) {} } }, 50);
    }

    var api = {
        init: init,
        buy: buy,
        restore: restore,
        showPurchase: showPurchase,
        isAvailable: isAvailable
    };

    // 把「开通会员」接到真实购买流程
    if (global.Entitlement) {
        global.Entitlement.onUpgrade = function () { showPurchase(); };
    }

    global.addEventListener('br:auth-changed', function () {
        if (global.Entitlement) global.Entitlement.refresh();
    });

    // Cordova 插件需等 deviceready；未就绪时 init() 会自行重试
    document.addEventListener('deviceready', init, false);
    init();

    global.IapApple = api;
})(window);
