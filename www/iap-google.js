/**
 * 寰宇听风 · Google Play 内购（Play 合规版专用）
 *
 * 仅在 window.BR_PLAY_BUILD=true（由 build_play_aab.py 注入）时启用，
 * 国内 APK / Web / iOS 不受影响。
 *
 * 依赖：cordova-plugin-purchase v13（已安装，含 Google Play 适配器）
 * 全局对象：CdvPurchase，平台值 CdvPurchase.Platform.GOOGLE_PLAY === 'android-playstore'
 *
 * 购买链路（与 iap-apple.js 同构，字段不同）：
 *   点「开通会员」→ Entitlement.onUpgrade → showPurchase()
 *     → store.order() → Google Play 支付面板
 *     → approved → t.verify() → store.validator
 *     → validator 取 body.transaction.purchaseToken
 *     → POST /api/v2/iap/google/verify（未登录带 device_id）
 *     → 回调 ok → verified → finish() → Entitlement.refresh()
 *
 * 关键字段（已从 cordova-plugin-purchase/www/store.d.ts:6525 核对）：
 *   body.transaction.purchaseToken  —— Google purchase token
 *   body.transaction.id             —— Google orderId
 * 权益由服务端发放，客户端不自行判定购买成功。
 */
(function (global) {
    'use strict';

    // 必须与服务端 BR_GOOGLE_PRODUCT_ID（默认 breezeradio_yearly）及 Play Console 商品 ID 一致
    var PRODUCT_ID = global.BR_GOOGLE_PRODUCT_ID || 'breezeradio_yearly';

    var store = null;
    var PLAT = null;
    var booted = false;
    var retry = 0;
    var purchasing = false;
    var _rejectedTx = {};

    function isPlay() { return !!global.BR_PLAY_BUILD; }

    function v2Base() {
        var b = (typeof global.getApiUrl === 'function')
            ? global.getApiUrl('') : 'https://breezeradio.com.cn/api/v1';
        return b.replace(/\/v1\/?$/, '/v2');
    }

    function token() {
        try { return global.localStorage.getItem('brUserToken') || ''; } catch (e) { return ''; }
    }

    function toast(msg) {
        try { if (typeof global.showToast === 'function') { global.showToast(msg); return; } } catch (e) {}
        console.log('[iap-google] ' + msg);
    }

    function _t2(k, d) {
        try {
            if (typeof global.t === 'function') {
                var s = global.t(k);
                if (s && s !== k) return s;
            }
        } catch (e) {}
        return d;
    }

    function deviceId() {
        return (global.Entitlement && typeof global.Entitlement.deviceId === 'function')
            ? global.Entitlement.deviceId() : '';
    }

    function isAvailable() { return !!store; }

    // ============ 服务端校验 ============
    // 返回 {ok, reason?, definitive?}；definitive=true 表示明确拒绝，交易应丢弃不重试。
    function verifyOnServer(purchaseToken) {
        if (!purchaseToken) return Promise.resolve({ ok: false });
        var headers = { 'Content-Type': 'application/json' };
        var tk = token();
        if (tk) headers['Authorization'] = 'Bearer ' + tk;
        return fetch(v2Base() + '/iap/google/verify', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                purchase_token: purchaseToken,
                product_id: PRODUCT_ID,
                device_id: deviceId(),
                order_id: ''
            })
        })
            .then(function (r) {
                return r.text().then(function (txt) {
                    var j = null;
                    try { j = JSON.parse(txt); } catch (e) { /* 非 JSON */ }
                    if (r.ok && j && j.status === 'ok') {
                        return { ok: true, productId: j.product_id, expiresAt: j.expires_at };
                    }
                    var reason = (j && (j.detail || j.message)) || '';
                    console.warn('[iap-google] 校验未通过 HTTP', r.status, reason || txt.slice(0, 120));
                    return {
                        ok: false,
                        reason: reason,
                        definitive: r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429
                    };
                });
            })
            .catch(function (e) {
                console.warn('[iap-google] 校验请求失败(网络)', e);
                return { ok: false, definitive: false };
            });
    }

    // ============ 自定义校验器 ============
    function setupValidator() {
        store.validator = function (body, callback) {
            var tx = (body && body.transaction) || {};
            var pt = tx.purchaseToken || '';
            var tid = tx.id || '';
            console.log('[iap-google] 收到校验请求, token长度=' + pt.length);
            if (!pt) {
                callback({ ok: false, code: 6778001, message: '缺少 purchaseToken' });
                return;
            }
            if (_rejectedTx[tid]) {
                callback({ ok: false, code: 6778001, message: '该交易已被服务端拒绝' });
                return;
            }
            verifyOnServer(pt).then(function (res) {
                if (!res.ok) {
                    callback({
                        ok: false,
                        code: 6778001,
                        message: res.reason || _t2('iapServerVerifyFail', '服务器校验失败')
                    });
                    if (res.definitive && tid) _rejectedTx[tid] = true;
                    toast(res.definitive && res.reason
                        ? res.reason : _t2('iapVerifying', '支付已受理，正在核实，请稍后重试'));
                    return;
                }
                var pid = res.productId || PRODUCT_ID;
                callback({
                    ok: true,
                    data: {
                        transaction: { type: PLAT, id: pid },
                        collection: [{
                            id: pid,
                            productId: pid,
                            platform: PLAT,
                            purchaseDate: Date.now(),
                            expiryDate: res.expiresAt ? new Date(res.expiresAt).getTime() : undefined,
                            isExpired: false
                        }]
                    }
                });
                purchasing = false;
                var E = global.Entitlement;
                var refreshed = (E && typeof E.refresh === 'function') ? E.refresh() : null;
                var done = function () {
                    if (E && typeof E.showActivated === 'function') E.showActivated();
                    else toast(_t2('iapSuccess', '开通成功，感谢支持！'));
                };
                if (refreshed && typeof refreshed.then === 'function') refreshed.then(done, done);
                else done();
            });
        };
    }

    // ============ 初始化 ============
    function init() {
        if (booted || !isPlay()) return;
        var Cdv = global.CdvPurchase;
        if (!Cdv || !Cdv.store) {
            if (retry++ < 20) setTimeout(init, 500);
            return;
        }
        booted = true;
        store = Cdv.store;
        PLAT = Cdv.Platform.GOOGLE_PLAY;

        try {
            store.register([{ id: PRODUCT_ID, type: Cdv.ProductType.PAID_SUBSCRIPTION, platform: PLAT }]);
        } catch (e) { console.warn('[iap-google] 注册商品失败', e); }

        setupValidator();
        store.when()
            .approved(function (t) {
                var tid = (t && t.transaction && t.transaction.id) || '';
                if (_rejectedTx[tid]) { try { t.finish(); } catch (e) {} return; }
                t.verify();
            })
            .pending(function () {
                purchasing = false;
                toast(_t2('iapPending', '购买待确认，确认后会员将自动开通'));
            })
            .verified(function (r) { r.finish(); })
            .finished(function () {
                purchasing = false;
                if (global.Entitlement) global.Entitlement.refresh();
            })
            // 商品信息（价格/标题）异步到达后刷新已打开的购买弹窗，
            // 避免"卡在获取中、要关掉重开才显示"的问题。
            .productUpdated(function (p) {
                if (p && p.id === PRODUCT_ID) refreshPurchaseDialog();
            });

        try { store.initialize([PLAT]); } catch (e) { console.warn('[iap-google] initialize 失败', e); }
        takeOver();   // 插件就绪后接管（首次同步调用时 store 可能仍为空）
        console.log('[iap-google] 初始化完成');
    }

    // ============ 购买 / 恢复 ============
    function buy() {
        if (!store) { toast(_t2('iapNoIAP', '当前环境不支持内购')); return; }
        if (purchasing) { toast(_t2('iapBusy', '正在处理上一笔支付，请稍候…')); return; }
        var p = store.get(PRODUCT_ID);
        if (!p) { toast(_t2('iapNotReady', '商品尚未就绪，请稍后重试')); return; }
        purchasing = true;
        try {
            var offer = (typeof p.getOffer === 'function') ? p.getOffer() : null;
            var obj = { platform: PLAT, productId: PRODUCT_ID, id: offer ? offer.id : '$' };
            var ret = store.order(obj);
            if (ret && typeof ret.then === 'function') {
                // v13：order() 失败/取消正常 resolve 出 IError，不 reject
                ret.then(function (err) {
                    if (!err) return;
                    purchasing = false;
                    var EC = global.CdvPurchase && global.CdvPurchase.ErrorCode;
                    if (EC && err.code === EC.PAYMENT_CANCELLED) {
                        toast(_t2('iapCancelled', '已取消本次购买'));
                        return;
                    }
                    toast(_t2('iapBuyFailed', '无法发起购买：') + ((err && err.message) || ''));
                }, function (e) {
                    purchasing = false;
                    toast(_t2('iapBuyFailed', '无法发起购买：') + ((e && e.message) || ''));
                });
            }
        } catch (e) {
            purchasing = false;
            console.warn('[iap-google] 发起购买异常', e);
        }
    }

    function restore() {
        if (!store || typeof store.restorePurchases !== 'function') {
            toast(_t2('iapNoRestore', '当前环境不支持恢复购买'));
            return;
        }
        toast(_t2('iapRestoring', '正在恢复购买…'));
        var settled = false;
        function settle() {
            if (settled) return;
            settled = true;
            setTimeout(function () {
                var E = global.Entitlement;
                var r = (E && typeof E.refresh === 'function') ? E.refresh() : null;
                var done = function () {
                    if (E && typeof E.isVip === 'function' && E.isVip()) toast(_t2('iapRestored', '已成功恢复你的 VIP'));
                    else toast(_t2('iapRestoreNone', '没有找到可恢复的购买'));
                };
                if (r && typeof r.then === 'function') r.then(done, done);
                else done();
            }, 900);
        }
        try {
            var p = store.restorePurchases();
            if (p && typeof p.then === 'function') p.then(settle, settle);
            else setTimeout(settle, 2500);
        } catch (e) { settle(); }
    }

    // ============ 购买弹窗 ============
    // 从商品所有 offer 的价格阶段取「非免费」展示价。
    // 注意：插件 Product.prices[] 只有 currency/priceMicros，没有 price 字符串，
    // 必须从 offers[].pricingPhases[].price 取（与 iap-apple.js:_nonFreePrice 同口径）。
    function _priceOf(p) {
        if (!p) return '';
        var offers = p.offers || [];
        for (var i = 0; i < offers.length; i++) {
            var phs = offers[i].pricingPhases || [];
            for (var j = phs.length - 1; j >= 0; j--) {
                var ph = phs[j];
                if (/^freetrial$/i.test(String(ph.paymentMode || '')) || /^free$/i.test(String(ph.paymentMode || ''))) continue;
                var m = ph.priceMicros;
                var ok = (typeof m === 'number') ? (m > 0) : (ph.price && ph.price !== '0');
                if (ok && ph.price) return ph.price;
            }
        }
        var pr = p.pricing || {};
        var pm = pr.priceMicros;
        if ((typeof pm !== 'number' || pm > 0) && pr.price && pr.price !== '0') return pr.price;
        return '';
    }

    function refreshPurchaseDialog() {
        var wrap = document.getElementById('br-google-iap-modal');
        if (!wrap) return;
        var p = (store && store.get) ? store.get(PRODUCT_ID) : null;
        var price = _priceOf(p);
        var status = wrap.querySelector('.g-status');
        var btn = wrap.querySelector('.g-buy');
        if (status) {
            if (price) {
                status.textContent = _t2('iapGooglePrice', '每年 {0}').replace('{0}', price);
                status.style.color = 'var(--gray-700,#333)';
            } else {
                status.textContent = _t2('iapGoogleLoading', '正在从 Google Play 获取商品信息…');
                status.style.color = '#888';
            }
        }
        if (btn) {
            if (price) {
                btn.disabled = false;
                btn.textContent = _t2('iapGoogleBuyNow', '立即开通 · {0}/年').replace('{0}', price);
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
            } else {
                btn.disabled = true;
                btn.textContent = _t2('iapGoogleLoadingBtn', '正在获取商品信息…');
                btn.style.opacity = '.6';
                btn.style.cursor = 'default';
            }
        }
    }

    function showPurchase() {
        var old = document.getElementById('br-google-iap-modal');
        if (old) old.remove();
        var wrap = document.createElement('div');
        wrap.id = 'br-google-iap-modal';
        wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;'
            + 'justify-content:center;background:rgba(0,0,0,.45);';
        wrap.onclick = function (e) { if (e.target === wrap) wrap.remove(); };
        var box = document.createElement('div');
        // 用不透明实色，不跟随 --modal-bg（该变量在本页被主题覆盖成半透明，
        // 导致背后电台列表透出、文字对比度差）。
        box.style.cssText = 'width:88%;max-width:360px;max-height:82vh;overflow-y:auto;padding:22px 20px 16px;'
            + 'border-radius:16px;background:#fff;color:#1c1c1e;'
            + 'font-family:-apple-system,system-ui,"PingFang SC",sans-serif;'
            + 'box-shadow:0 12px 40px rgba(0,0,0,.35);';
        var h = document.createElement('div');
        h.textContent = _t2('vipTitle', '订阅VIP，无限畅听');
        h.style.cssText = 'font-size:var(--font-base);font-weight:600;text-align:center;margin-bottom:12px;';
        box.appendChild(h);
        var bl = document.createElement('div');
        bl.style.cssText = 'padding:10px 14px;margin-bottom:14px;border-radius:12px;background:#f2f6ff;color:#1c1c1e;';
        ['vipB1', 'vipB2', 'vipB3', 'vipB4'].forEach(function (k) {
            var d = document.createElement('div');
            d.textContent = '· ' + _t2(k, '');
            d.style.cssText = 'font-size:var(--font-sm);line-height:1.5;color:#1c1c1e;';
            bl.appendChild(d);
        });
        box.appendChild(bl);

        var status = document.createElement('div');
        status.className = 'g-status';
        status.style.cssText = 'font-size:var(--font-sm);color:#888;text-align:center;margin-bottom:10px;';
        box.appendChild(status);

        var btn = document.createElement('button');
        btn.className = 'g-buy';
        btn.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
            + 'background:#007aff;color:#fff;font-size:var(--font-15);font-weight:600;cursor:pointer;';
        btn.onclick = function () { if (btn.disabled) return; wrap.remove(); buy(); };
        box.appendChild(btn);

        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:10px;margin-top:10px;';
        var rb = document.createElement('button');
        rb.textContent = _t2('iapRestorePurchases', '恢复已购');
        rb.style.cssText = 'flex:1;padding:9px 0;border:1px solid #c7c7cc;border-radius:9px;'
            + 'background:#fff;color:#1c1c1e;font-size:var(--font-sm);cursor:pointer;';
        rb.onclick = function () { wrap.remove(); restore(); };
        var mb = document.createElement('a');
        mb.textContent = _t2('iapGoogleManageSub', '管理订阅');
        mb.href = 'https://play.google.com/store/account/subscriptions?package=com.globalbreeze.radio&sku=' + PRODUCT_ID;
        mb.target = '_blank';
        mb.style.cssText = 'flex:1;padding:9px 0;border:1px solid #c7c7cc;border-radius:9px;'
            + 'text-align:center;color:#1c1c1e;font-size:var(--font-sm);text-decoration:none;';
        row.appendChild(rb); row.appendChild(mb);
        box.appendChild(row);

        var note = document.createElement('div');
        note.textContent = _t2('iapGoogleSubNote',
            '订阅由 Google Play 管理，按显示价格每年自动续订，可随时在 Google Play 订阅设置中取消。');
        note.style.cssText = 'font-size:var(--font-xs);color:#555;line-height:1.5;margin-top:12px;';
        box.appendChild(note);

        wrap.appendChild(box);
        document.body.appendChild(wrap);
        // 商品可能已缓存（第二次打开）→ 立即按当前状态渲染按钮；
        // 否则显示"正在获取"，等 productUpdated 回调自动刷新。
        refreshPurchaseDialog();
    }

    var api = { init: init, buy: buy, restore: restore, showPurchase: showPurchase, isAvailable: isAvailable };
    global.IapGoogle = api;

    // 只在 Play 版接管「开通会员」；顺序上本文件在 vip-wechat.js 之后加载，
    // 因此会覆盖 iap-apple.js 的 Apple 出口与 vip-wechat.js 的「不支持」提示。
    // 插件不可用时主动放弃接管，让 vip-wechat.js 的兜底提示留在原位。
    function takeOver() {
        if (!isPlay() || !global.Entitlement || !store) return;
        global.Entitlement.onUpgrade = function () { showPurchase(); };
        console.log('[iap-google] 已接管开通会员入口');
    }
    document.addEventListener('deviceready', function () { init(); takeOver(); }, false);
    if (document.readyState === 'complete' || document.readyState === 'interactive') { init(); takeOver(); }
})(window);
