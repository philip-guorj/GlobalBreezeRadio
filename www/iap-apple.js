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
                    callback({ ok: false, code: 6778001, message: '服务器校验失败' });
                    purchasing = false;
                    toast('支付已受理，正在核实，请稍后重试');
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
                if (global.Entitlement) global.Entitlement.refresh();
                toast('开通成功，感谢支持！');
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
        if (!store) { toast('当前环境不支持内购'); return; }
        if (purchasing) return;
        purchasing = true;
        try {
            var offer = store.get(productId);
            var ret = offer ? store.order(offer) : null;
            if (ret && typeof ret.catch === 'function') {
                ret.catch(function (e) {
                    purchasing = false;
                    toast('无法发起购买：' + ((e && e.message) || '未知错误'));
                });
            }
            if (!ret) {
                purchasing = false;
                toast('商品尚未就绪，请稍后重试');
            }
        } catch (e) {
            purchasing = false;
            console.warn('[iap] 发起购买异常', e);
        }
    }

    function restore() {
        if (!store || typeof store.restorePurchases !== 'function') {
            toast('当前环境不支持恢复购买');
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
        wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;'
            + 'align-items:center;justify-content:center;background:rgba(0,0,0,.45);';

        var box = document.createElement('div');
        box.style.cssText = 'width:88%;max-width:360px;background:#fff;border-radius:16px;'
            + 'padding:22px 20px 14px;font-family:-apple-system,system-ui,"PingFang SC",sans-serif;'
            + 'box-shadow:0 12px 40px rgba(0,0,0,.25);';

        var h = document.createElement('div');
        h.textContent = '开通 VIP 会员';
        h.style.cssText = 'font-size:18px;font-weight:600;text-align:center;color:#111;margin-bottom:6px;';

        var sub = document.createElement('div');
        sub.textContent = '解锁全部电台与搜索、收藏云同步、AI 智能搜索与推荐、高音质';
        sub.style.cssText = 'font-size:13px;line-height:1.6;color:#666;text-align:center;margin-bottom:16px;';

        box.appendChild(h);
        box.appendChild(sub);

        var rows = productRows();
        if (!isAvailable()) {
            var tip = document.createElement('div');
            tip.textContent = '当前环境不支持应用内购买，请在 App 内操作。';
            tip.style.cssText = 'font-size:14px;color:#999;text-align:center;padding:16px 0;';
            box.appendChild(tip);
        } else if (!rows.length) {
            var loading = document.createElement('div');
            loading.textContent = '正在从 App Store 获取商品信息…';
            loading.style.cssText = 'font-size:14px;color:#999;text-align:center;padding:16px 0;';
            box.appendChild(loading);
        } else {
            rows.forEach(function (r) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = r.title + '  ' + (r.price || '');
                btn.style.cssText = 'display:block;width:100%;margin-bottom:10px;padding:13px 0;'
                    + 'border:0;border-radius:10px;background:#007aff;color:#fff;'
                    + 'font-size:15px;font-weight:600;cursor:pointer;';
                btn.onclick = function () { buy(r.id); };
                box.appendChild(btn);
            });
        }

        var restoreBtn = document.createElement('div');
        restoreBtn.textContent = '恢复已购';
        restoreBtn.style.cssText = 'text-align:center;font-size:13px;color:#007aff;'
            + 'cursor:pointer;padding:6px 0;';
        restoreBtn.onclick = function () { restore(); };
        box.appendChild(restoreBtn);

        var later = document.createElement('div');
        later.textContent = '以后再说';
        later.style.cssText = 'text-align:center;margin-top:6px;font-size:13px;color:#999;cursor:pointer;';
        later.onclick = function () { wrap.remove(); };
        box.appendChild(later);

        wrap.appendChild(box);
        wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.remove(); });
        document.body.appendChild(wrap);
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
