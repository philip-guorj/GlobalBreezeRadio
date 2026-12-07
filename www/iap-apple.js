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

    // Play 合规版：由 iap-google.js 独占内购链路。本模块若在 Android 上也注册
    // store.when().approved()，同一笔 Google 交易会被两套监听器同时 t.verify()，
    // 造成重复校验与重复提示。此处直接短路，非 Play 版行为完全不变。
    if (global.BR_PLAY_BUILD) return;

    // 订阅产品 ID —— 必须与 App Store Connect 里的一致（BreezeRadio_VIP_Yearly）
    var PRODUCT_IDS = global.BR_IAP_PRODUCT_IDS || ['BreezeRadio_VIP_Yearly'];

    var store = null;
    var purchasing = false;
    var _purchasingSince = 0;
    var _busyAuto = 0;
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
    // 返回 {ok, reason?, definitive?}：
    //   definitive=true  → 服务端明确拒绝（绑定他人/无效收据/过期等 4xx 业务拒绝），
    //                      交易应结束丢弃，不许无限重试；失败原因要展示给用户。
    //   definitive=false → 网络/服务暂不可用，保留交易稍后重试。
    // ⚠️ App Store 5.1.1(v)：购买不得强制注册。未登录时也提交校验，
    //    服务端会把权益挂到 device_id（设备级），登录后可用 /iap/apple/attach 迁移到账号。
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
            .then(function (r) {
                return r.text().then(function (txt) {
                    var j = null;
                    try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 响应 */ }
                    if (r.ok && j && j.status === 'ok') {
                        return { ok: true, productId: j.product_id, expiresAt: j.expires_at };
                    }
                    var reason = (j && (j.detail || j.message)) || '';
                    console.warn('[iap] 服务端校验未通过 HTTP', r.status, reason || txt.slice(0, 120));
                    return {
                        ok: false,
                        reason: reason,
                        definitive: r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429,
                    };
                });
            })
            .catch(function (e) {
                console.warn('[iap] 校验请求失败(网络)', e);
                return { ok: false, definitive: false };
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
                    callback({ ok: false, code: 6778001, message: res.reason || _t2('iapServerVerifyFail', '服务器校验失败') });
                    purchasing = false;
                    // 明确拒绝 → 记住这笔交易（下次投递直接丢弃），并把具体原因给用户
                    if (res.definitive && tx && tx.id) _rejectedTx[tx.id] = true;
                    toast(res.definitive && res.reason
                        ? res.reason
                        : _t2('iapVerifying', '支付已受理，正在核实，请稍后重试'));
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

    // 服务端已明确拒绝的交易记录（transactionId → true）。
    // 场景：沙箱订阅会自动续订，旧交易被拒绝后会重新投递到队列并触发重试，
    // 若不 finish() 丢弃，会一直 approved→verify→拒绝 循环刷新提示。
    var _rejectedTx = {};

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
            .approved(function (t) {
                var tid = (t && t.transaction && t.transaction.id) || '';
                if (_rejectedTx[tid]) {
                    // 已被服务端明确拒绝过的交易：直接落地丢弃，不再反复校验
                    console.log('[iap] 丢弃曾被拒绝的交易', tid);
                    try { t.finish(); } catch (e) { /* ignore */ }
                    return;
                }
                t.verify();
            })
            // 交易挂起（Ask to Buy 家长审批 / 请求批准）：不算失败，批准后会走 approved
            .pending(function () {
                purchasing = false;
                toast(_t2('iapPending', '购买待确认，批准后会员将自动开通'));
            })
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

    // ============ 服务端对账兜底 ============
    // 覆盖两类场景：①「恢复已购」时本地收据队列未自动弹出；②支付已扣款但 app 进程
    // 中途被杀，未走到 validator。调服务端 /reconcile：服务端用 App Store Server API
    // 直接查用户历史交易，若已有有效订阅则补发账号级 VIP，随后 Entitlement.refresh()。
    function _reconcile() {
        var tk = token();
        // App Store 5.1.1(v)：未登录也可对账（按 device_id 查设备级购买记录）
        var dev = (global.Entitlement && global.Entitlement.deviceId)
            ? global.Entitlement.deviceId() : '';
        if (!tk && !dev) return;
        var headers = { 'Content-Type': 'application/json' };
        if (tk) headers['Authorization'] = 'Bearer ' + tk;
        var url = v2Base() + '/iap/apple/reconcile';
        if (!tk && dev) url += '?device_id=' + encodeURIComponent(dev);
        fetch(url, {
            method: 'POST',
            headers: headers,
            body: '{}'
        })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                if (j && j.status === 'ok' && global.Entitlement) {
                    global.Entitlement.refresh();
                }
            })
            .catch(function () { /* 静默：对账失败不打扰用户，下次恢复/启动仍会重试 */ });
    }

    // ============ 购买 / 恢复 ============
    function buy(productId) {
        if (!store) { toast(_t2('iapNoIAP', '当前环境不支持内购')); return; }
        if (purchasing) {
            // 忙碌保护：上一笔订单的 order() 可能尚未返回（沙箱支付面板响应慢，
            // 或该 Apple ID 已持有同产品订阅 → iOS 不弹面板、order() 迟迟不结束）。
            var waited = Date.now() - (_purchasingSince || 0);
            console.warn('[iap] 忙碌保护触发，上一笔发起于', waited, 'ms 前');
            if (_busyAuto) {
                // 已自动续购过一次仍忙 → 说明下单在 Apple 侧悬而未决（常见：
                // 这个 Apple ID 已订阅过此产品）。如实说明，不再循环等待。
                _busyAuto = 0;
                toast(_t2('iapOrderStuck',
                    '上一笔支付仍在处理，请稍后再试；若该 Apple ID 已订阅过本产品，请用「恢复已购」取回'));
                return;
            }
            _busyAuto = 1;
            if (waited <= 14000) {
                toast(_t2('iapWaitPrev', '正在等待上一笔支付完成…'));
                setTimeout(function () {
                    // 保护期结束自动放行（与下方 ≥14000 分支同规则），再续购
                    purchasing = false;
                    buy(productId);
                }, 14000 - waited + 300);
                return;
            }
            purchasing = false;
        }
        purchasing = true;
        _purchasingSince = Date.now();
        try {
            // ⚠️ store.order() 要传 **Offer**，不是 Product：SK1 适配器把 offer.id≠'$' 视为
            // 促销签名 offer，直接丢 Product 进去必然报 "Missing additionalData.appStore.discount"。
            // 且 iOS 免签下单普通 payment 即自动应用「7 天免费试用」（introductory 不走签名路径），
            // 所以这里显式构造默认('$') offer 下单。
            var p = store.get(productId);
            var off = p && typeof p.getOffer === 'function' ? p.getOffer() : null;
            var offerObj = off ? { platform: off.platform, productId: productId, id: '$' } : null;
            var ret = offerObj ? store.order(offerObj) : null;
            if (offerObj && ret) _busyAuto = 0;   // 新单真正发起后复位「连续卡死」计数
            if (ret && typeof ret.then === 'function') {
                // ⚠️ v13 语义：order() 失败/取消时 Promise **正常 resolve 出 IError**（不 reject），
                // 成功发起支付则 resolve undefined，交易由 approved→verify→verified 回调收尾。
                ret.then(function (err) {
                    if (!err) return;                       // 下单已发起
                    purchasing = false;
                    var EC = global.CdvPurchase && global.CdvPurchase.ErrorCode;
                    if (EC && err.code === EC.PAYMENT_CANCELLED) {
                        toast(_t2('iapCancelled', '已取消本次购买'));
                        return;
                    }
                    toast(_t2('iapBuyFailed', '无法发起购买：') + ((err && err.message) || _t2('iapUnknownErr', '未知错误')));
                    _reconcile();   // 可能是被其它设备/队列吞掉，做一次对账
                }, function (e) {   // 兜底：个别版本/异常路径仍以 reject 报错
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

    var _restoring = false;
    function restore() {
        if (!store || typeof store.restorePurchases !== 'function') {
            toast(_t2('iapNoRestore', '当前环境不支持恢复购买'));
            return;
        }
        if (_restoring) {
            toast(_t2('iapRestoringBusy', '正在恢复，请稍候…'));
            return;
        }
        _restoring = true;
        toast(_t2('iapRestoring', '正在恢复购买…'));
        var settled = false;
        function settle(err) {
            if (settled) return;
            settled = true;
            // 给交易校验/发放留出时间（restore 结束后 validator 可能还在跑）
            setTimeout(function () {
                _restoring = false;
                var E = global.Entitlement;
                var refresh = (E && typeof E.refresh === 'function') ? E.refresh() : null;
                var finish = function () {
                    if (E && typeof E.isVip === 'function' && E.isVip()) {
                        if (typeof E.showActivated === 'function') E.showActivated();
                        else toast(_t2('iapRestored', '已成功恢复你的 VIP'));
                        return;
                    }
                    if (err && err.message && err.code !== 10409) {
                        // 10409 = 无可恢复交易（iOS 常见），转为友好提示
                        toast(_t2('iapRestoreNone', '没有找到可恢复的购买'));
                        return;
                    }
                    // 双保险：本地队列空但服务端可能已有效益记录（换设备/重装场景）
                    _reconcile();
                    toast(_t2('iapRestoreNone', '没有找到可恢复的购买')
                        + '（' + ((err && err.message) || _t2('iapRestoreHint', '请先登录购买时的账号')) + '）');
                };
                if (refresh && typeof refresh.then === 'function') refresh.then(finish, finish);
                else finish();
            }, 600);
        }
        try {
            var pr = store.restorePurchases();
            if (pr && typeof pr.then === 'function') {
                pr.then(function (err) { settle(err); }, function (e) { settle(e); });
            } else {
                setTimeout(function () { settle(null); }, 2500);
            }
            // 兜底超时：restore 事件流若卡住，8 秒后强制结算
            setTimeout(function () { settle(null); }, 8000);
        } catch (e) {
            settle(e);
        }
    }

    // ============ 购买弹层 ============
    // {0}/{1}/{2} 占位符替换（i18n-manager 的 t() 支持 {0}，这里兜底手动替换）
    function _fmt(s) {
        for (var i = 1; i < arguments.length; i++) {
            s = String(s).replace(new RegExp('\\{' + (i - 1) + '\\}', 'g'), arguments[i]);
        }
        return s;
    }
    // "P1W"/"P2M"/"P3Y" → 天数（试用时长展示用）
    function _phaseDays(bp) {
        var m = /^P(\d+)([DWMY])$/.exec(String(bp || ''));
        if (!m) return 0;
        var n = parseInt(m[1], 10);
        return { D: n, W: n * 7, M: n * 30, Y: n * 365 }[m[2]] || 0;
    }
    // 末价周期后缀：P1Y → '/年'（iapAppPerYearPeriod）
    function _phaseSuffix(bp) {
        var m = /^P(\d+)([DWMY])$/.exec(String(bp || ''));
        if (!m) return '';
        var n = parseInt(m[1], 10);
        var key = { D: 'iapPeriodDay', W: 'iapPeriodWeek', M: 'iapPeriodMonth', Y: 'iapPeriodYear' }[m[2]];
        return n === 1 ? _t2(key, '/年') : _t2(key, '/年').replace('/', '') ; // 多周期时去斜杠，如「年」
    }
    // 产品按钮文案：识别「首期免费试用」定价阶段（3.1.2 要求试用在订前说明）
    function _rowText(r) {
        var p = store ? store.get(r.id) : null;
        var off = p && typeof p.getOffer === 'function' ? p.getOffer() : null;
        var ph = off && off.pricingPhases;
        if (ph && ph[0] && ph[0].paymentMode === 'FREE_TRIAL') {
            var days = _phaseDays(ph[0].billingPeriod);
            // 末价：从最后一个非免费阶段取，禁止出现 ¥0/空白误导（曾有 ¥0 显示 bug）
            var finalPrice = '';
            var finalSuffix = '';
            for (var k = ph.length - 1; k >= 0; k--) {
                if (ph[k].paymentMode === 'FREE_TRIAL' || ph[k].paymentMode === 'FREE') continue;
                var micros = ph[k].priceMicros;
                var ok = (typeof micros === 'number') ? (micros > 0) : (ph[k].price && ph[k].price !== '0');
                if (ok && ph[k].price) { finalPrice = ph[k].price; finalSuffix = _phaseSuffix(ph[k].billingPeriod); break; }
            }
            // offer 阶段里拿不到（极端情况）→ 用商品级价格兜底；仍拿不到就不带价格展示
            if (!finalPrice) finalPrice = _nonFreePrice(p);
            if (days > 0) {
                return _fmt(_t2('iapTrialRow', '免费试用 {0} 天，之后 {1}{2}'),
                    days, finalPrice, finalPrice ? finalSuffix : '');
            }
        }
        var base = _nonFreePrice(p) || r.price || '';
        return base
            ? r.title + '  ' + base
            : r.title;
    }

    // 从商品全部 offer 的所有价格阶段里找「非免费阶段」的展示价。
    // ⚠️ iOS 带试用时 offers[0] 的 phase[0] 是 FREE_TRIAL 且 price="¥0.00"；
    // 若取 p.pricing（= offers[0].phases[0]），订阅按钮就会显示 ¥0 —— 价格必须
    // 只从非免费阶段取，取不到就留空（宁可少显示，不能展示 ¥0）。
    function _nonFreePrice(p) {
        if (!p) return '';
        var offers = p.offers || [];
        for (var i = 0; i < offers.length; i++) {
            var phs = offers[i].pricingPhases || [];
            for (var j = phs.length - 1; j >= 0; j--) {
                var ph = phs[j];
                // 免费阶段不作为价格来源。⚠️ 插件枚举实际值是 'FreeTrial'（驼峰），
                // 不是常量表里的 'FREE_TRIAL' —— 用大小写不敏感匹配双保险。
                if (/^freetrial$/i.test(String(ph.paymentMode || '')) || /^free$/i.test(String(ph.paymentMode || ''))) continue;
                var micros = ph.priceMicros;
                var ok = (typeof micros === 'number') ? (micros > 0) : (ph.price && ph.price !== '0');
                if (ok && ph.price) return ph.price;
            }
        }
        var pr = p.pricing;
        var m = pr && pr.priceMicros;
        if (pr && (typeof m !== 'number' || m > 0) && pr.price) return pr.price;
        return '';
    }

    function productRows() {
        var out = [];
        if (!store) return out;
        PRODUCT_IDS.forEach(function (pid) {
            var p = store.get(pid);
            if (!p) return;
            var price = _nonFreePrice(p);
            out.push({ id: pid, title: p.title || pid, price: price });
        });
        return out;
    }

    // ── 弹窗诊断：把商品/offer/价格阶段真实结构匿名上报（价格显示异常类问题定位用）──
    function _diagSend() {
        try {
            if (!store) return;
            function pack(ph) {
                return {
                    pm: ph.paymentMode, bp: ph.billingPeriod,
                    price: ph.price, micros: (typeof ph.priceMicros === 'number')
                        ? String(Math.round(ph.priceMicros)) : ''
                };
            }
            var data = PRODUCT_IDS.map(function (pid) {
                var p = store.get(pid);
                if (!p) return { id: pid, missing: true };
                return {
                    id: pid,
                    title: p.title,
                    pricing: pack(p.pricing || {}),
                    offers: (p.offers || []).map(function (o) {
                        return { id: o.id, phases: (o.pricingPhases || []).map(pack) };
                    })
                };
            });
            var tk = token();
            fetch(v2Base() + '/iap/apple/ui-log', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json',
                    Authorization: tk ? 'Bearer ' + tk : '' },
                body: JSON.stringify({ data: data })
            }).catch(function () { /* 诊断失败不影响购买 */ });
        } catch (e) { /* ignore */ }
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
        box.style.cssText = 'width:88%;max-width:360px;max-height:82vh;overflow-y:auto;-webkit-overflow-scrolling:touch;'
            + 'background:var(--modal-bg, rgba(255,255,255,.82));'
            + 'border:1px solid var(--modal-border, rgba(0,0,0,.08));border-radius:16px;'
            + 'padding:22px 20px 14px;font-family:-apple-system,system-ui,"PingFang SC",sans-serif;'
            + 'box-shadow:0 12px 40px rgba(0,0,0,.25);'
            + 'backdrop-filter:blur(30px) saturate(180%);-webkit-backdrop-filter:blur(30px) saturate(180%);';

        var h = document.createElement('div');
        h.textContent = _t2('vipTitle', '订阅VIP，无限畅听');
        h.style.cssText = 'font-size:var(--font-base);font-weight:600;text-align:center;color:#111;margin-bottom:12px;';

        box.appendChild(h);

        // VIP 权益清单（作为购买理由展示）
        var benefits = [
            _t2('vipB1', '无限畅听全部电台'),
            _t2('vipB2', '搜索无限制，解锁全部结果'),
            _t2('vipB3', '收藏云端同步'),
            _t2('vipB4', 'AI 智能搜索与推荐')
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

        // 5.1.1(v)：明确告知「无需注册即可购买」，消除审核对强制注册的疑虑
        var _loggedNow = (typeof global.isLoggedIn === 'function') ? !!global.isLoggedIn() : false;
        if (!_loggedNow) {
            var noRegTip = document.createElement('div');
            noRegTip.textContent = _t2('iapNoRegNeeded',
                '无需注册即可购买；登录仅用于在多台设备间同步已购内容');
            noRegTip.style.cssText = 'font-size:var(--font-xs,11px);color:#8a8a8e;'
                + 'text-align:center;line-height:1.5;margin:-8px 2px 12px;';
            box.appendChild(noRegTip);
        }

        // 5.1 隐私披露（App 内显著提示）：
        // 登录仅同步权益，不作广告用途。
        var privacyNote = document.createElement('div');
        privacyNote.textContent = _t2('voicePrivacyNote');
        privacyNote.style.cssText = 'font-size:var(--font-xs,11px);color:#8a8e93;background:rgba(0,122,255,.05);'
            + 'border:1px dashed rgba(0,122,255,.35);border-radius:8px;padding:9px 12px;line-height:1.5;'
            + 'margin:-8px 2px 12px;';
        box.appendChild(privacyNote);

        var rows = productRows();
        _diagSend();   // 商品/offer 结构上报（可靠定位价格显示类问题）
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
                btn.textContent = _rowText(r);
                btn.style.cssText = 'display:block;width:100%;margin-bottom:10px;padding:13px 0;'
                    + 'border:0;border-radius:10px;background:var(--ios-blue);color:#fff;'
                    + 'font-size:var(--font-15);font-weight:600;cursor:pointer;';
                btn.onclick = function () { buy(r.id); };
                box.appendChild(btn);
            });
        }

        // ── 订阅披露（App Store 审核要求 3.1.2：订阅标题、时长、价格、自动续订条款）──
        // 名称/时长来自产品标题（ASC 本地化「VIP会员（1年）」），价格随购买按钮展示。
        var note = document.createElement('div');
        note.id = 'br-iap-subnote';
        note.style.cssText = 'font-size:var(--font-xs,11px);color:#8a8a8e;text-align:center;'
            + 'line-height:1.55;margin:2px 2px 10px;';
        box.appendChild(note);

        function _iapLegalUrl(name, fallback) {
            try { return global[name] || fallback; } catch (e) { return fallback; }
        }
        // 法务链接 + 管理订阅（管理层入口 Apple 审核也常查）
        var legal = document.createElement('div');
        legal.style.cssText = 'display:flex;justify-content:center;align-items:center;gap:6px;'
            + 'font-size:var(--font-xs,11px);margin:0 2px 12px;flex-wrap:wrap;';
        var PRIVACY_FALLBACK = 'https://breezeradio.com.cn/privacy/';
        var EULA_FALLBACK = 'https://breezeradio.com.cn/user-agreement.html';
        var MANAGE_URL = 'https://apps.apple.com/account/subscriptions';
        var _legalLinks = [];
        function _iapLink(text, url) {
            var a = document.createElement('a');
            a.href = url;
            a.textContent = text;
            a.style.cssText = 'color:var(--ios-blue,#007aff);text-decoration:none;';
            a.onclick = function (ev) {
                // iOS WKWebView 里 window.open(_blank) 会被吞，统一切外部浏览器打开
                ev.preventDefault();
                try { global.open(url, '_system') || global.open(url); }
                catch (e) { location.href = url; }
            };
            _legalLinks.push({ el: a, key: text });
            return a;
        }
        function _iapSep() {
            var s = document.createElement('span');
            s.textContent = '·';
            s.style.color = '#c7c7cc';
            return s;
        }
        legal.appendChild(_iapLink(_t2('iapPolicyPrivacy', '隐私政策'), _iapLegalUrl('BR_PRIVACY_URL', PRIVACY_FALLBACK)));
        legal.appendChild(_iapSep());
        legal.appendChild(_iapLink(_t2('iapPolicyTerms', '使用条款'), _iapLegalUrl('BR_EULA_URL', EULA_FALLBACK)));
        legal.appendChild(_iapSep());
        legal.appendChild(_iapLink(_t2('iapManageSub', '管理订阅'), MANAGE_URL));
        box.appendChild(legal);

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
            note.textContent = _t2('iapSubNote', '确认购买即订阅成功：到期前 24 小时内自动续订，费用以 App Store 显示价格为准，可随时在系统「订阅」设置中取消。');
            _legalLinks.forEach(function (it) {
                if (it.key === '隐私政策' || it.key === 'Privacy Policy') it.el.textContent = _t2('iapPolicyPrivacy', '隐私政策');
                else if (it.key === '使用条款' || it.key === 'Terms of Use' || it.key === 'Terms of Service') it.el.textContent = _t2('iapPolicyTerms', '使用条款');
                else if (it.key === '管理订阅' || it.key === 'Manage Subscription') it.el.textContent = _t2('iapManageSub', '管理订阅');
                it.key = it.el.textContent;
            });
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
