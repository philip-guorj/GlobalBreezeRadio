/**
 * 寰宇听风 · 微信扫码开通 VIP（Android + Web 端可用）
 *
 * 流程：拉套餐 → 展示收款码 → 用户付款 → 上传截图 → 服务端 OCR + 自动发放
 *   GET  /api/v2/vip/wechat/plans    -> { amount, days, payee, currency, qr_url }
 *   POST /api/v2/vip/wechat/submit   (multipart: image) -> { vip, review, expires_at }
 *
 * 平台策略：
 *   - Android / Web：本模块「充值订阅」按钮入口（Web 沿用 Android 入口方式）
 *   - iOS：无感，走 iap-apple.js（App Store 正规渠道），本模块对 iOS 不渲染任何入口
 * 权益由服务端发放（账号级），开通后 iOS / Web / Android 全端通用。
 */
(function (global) {
    'use strict';

    var BASE = (function () {
        var b = (typeof global.getApiUrl === 'function') ? global.getApiUrl('') : 'https://breezeradio.com.cn/api/v1';
        return b.replace(/\/v1\/?$/, '/v2');
    })();

    function token() {
        try { return global.localStorage.getItem('brUserToken') || ''; } catch (e) { return ''; }
    }
    function isAndroid() {
        return !!(global.Entitlement && typeof global.Entitlement.platform === 'function'
            && global.Entitlement.platform() === 'android');
    }
    /** 本模块可用平台：非 iOS 即 Android + Web。iOS 走 App Store IAP。 */
    function isSupported() {
        // Play 合规版：不提供应用内付费（Google Play 要求数字内容走 Play Billing）
        if (global.BR_PLAY_BUILD) return false;
        var p = (global.Entitlement && typeof global.Entitlement.platform === 'function')
            ? global.Entitlement.platform() : 'web';
        return p !== 'ios';
    }
    function isVip() {
        return !!(global.Entitlement && typeof global.Entitlement.isVip === 'function'
            && global.Entitlement.isVip());
    }
    function toast(msg) {
        try { if (typeof global.showToast === 'function') { global.showToast(msg); return; } } catch (e) {}
        console.log('[vip-wechat] ' + msg);
    }
    function _t(k, d) {
        try { if (typeof global.t === 'function') { var s = global.t(k); if (s && s !== k) return s; } } catch (e) {}
        return d;
    }

    var api = {
        isAndroid: isAndroid,
        isSupported: isSupported,   // 非 iOS（Android + Web）均可用微信扫码入口
        onActivated: null,   // 可赋值：开通成功后的回调（如刷新「我的」页）

        loadPlans: function () {
            return fetch(BASE + '/vip/wechat/plans', { cache: 'no-store' })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) { return (j && j.status === 'ok') ? j : null; })
                .catch(function () { return null; });
        },

        open: function () {
            if (!isSupported()) return;   // 非 iOS（Android + Web）可用
            api.loadPlans().then(function (plans) {
                if (!plans) { toast(_t('vipPlanLoadFail', '获取套餐失败，请重试')); return; }
                api._render(plans);
            });
        },

        _render: function (plans) {
            var old = document.getElementById('br-vip-wechat-modal');
            if (old) old.remove();

            var wrap = document.createElement('div');
            wrap.id = 'br-vip-wechat-modal';
            wrap.setAttribute('role', 'dialog');
            wrap.setAttribute('aria-modal', 'true');
            wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;'
                + 'justify-content:center;background:rgba(0,0,0,.5);backdrop-filter:blur(20px) saturate(180%);'
                + '-webkit-backdrop-filter:blur(20px) saturate(180%);';

            var box = document.createElement('div');
            box.style.cssText = 'width:88%;max-width:360px;max-height:88vh;overflow-y:auto;'
                + 'background:var(--modal-bg, rgba(255,255,255,.92));'
                + 'border:1px solid var(--modal-border, rgba(0,0,0,.08));border-radius:18px;'
                + 'padding:20px 18px 16px;text-align:center;font-family:-apple-system,system-ui,"PingFang SC",sans-serif;'
                + 'box-shadow:0 12px 40px rgba(0,0,0,.25);backdrop-filter:blur(30px) saturate(180%);'
                + '-webkit-backdrop-filter:blur(30px) saturate(180%);';

            var h = document.createElement('div');
            h.id = 'br-vip-wechat-title';
            h.textContent = '👑 ' + _t('vipWechatTitle', '开通 VIP 会员');
            h.style.cssText = 'font-size:18px;font-weight:700;color:#111;margin-bottom:6px;';

            // 双套餐：经营收款码无固定金额，用户扫码后自行输入对应金额
            var planList = (plans.plans && plans.plans.length)
                ? plans.plans
                : [{ id: 'annual', amount: plans.amount, days: plans.days }];
            var selectedPlan = planList[0];
            var isLifetime = function (p) { return p.days == null; };
            var amountText = function (p) {
                return (p.amount != null ? Number(p.amount).toFixed(0) : '?');
            };
            var durText = function (p) {
                if (isLifetime(p)) return _t('vipWechatPlanLifetime', '永久 VIP');
                var d = p.days || 365;
                return (d >= 365) ? _t('vipWechatYear', '1 年')
                    : _t('vipWechatDays', '{0} 天').replace('{0}', d);
            };

            var planBox = document.createElement('div');
            planBox.style.cssText = 'display:flex;gap:8px;margin-bottom:10px;';
            var planBtns = [];
            planList.forEach(function (p) {
                var b = document.createElement('button');
                b.type = 'button';
                // 三档套餐的标签各不相同（2026-11-24 起扫码页含字幕 SVIP ¥10/月）
                var label;
                if (p.type === 'subtitle') {
                    label = _t('vipWechatPlanSubtitle', '字幕 SVIP');
                } else if (isLifetime(p)) {
                    label = _t('vipWechatPlanLifetime', '永久 VIP');
                } else {
                    label = _t('vipWechatPlanAnnual', '年度 VIP');
                }
                b.textContent = '¥' + amountText(p) + ' / ' + label;
                b.style.cssText = 'flex:1;padding:9px 4px;border:1px solid #ddd;border-radius:10px;'
                    + 'background:#fff;color:#333;font-size:13px;cursor:pointer;';
                b.onclick = function () { selectedPlan = p; refreshPlan(); };
                planBox.appendChild(b);
                planBtns.push({ btn: b, plan: p });
            });

            var sub = document.createElement('div');
            sub.style.cssText = 'font-size:13px;color:#555;margin-bottom:12px;line-height:1.5;';

            var qr = document.createElement('img');
            // 收款码 URL 必须带版本指纹：Cloudflare 对该图有 4 小时缓存，且 Service Worker
            // 对图片走 cache-first（br-images-*），URL 无参数时换图后老用户/CF 边缘仍拿旧图。
            // 用 app-version-code（每次升版自动变）+ 图片 md5 前 8 位双指纹，确保换图即生效。
            var _qrUrl = plans.qr_url || 'assets/vip/wechat-qr.jpg';
            var _vc = (document.querySelector('meta[name="app-version-code"]') || {}).content || '';
            var _sep = _qrUrl.indexOf('?') >= 0 ? '&' : '?';
            if (_vc) _qrUrl += _sep + 'v=' + encodeURIComponent(_vc);
            qr.src = _qrUrl;
            qr.alt = _t('vipWechatQrAlt', '微信收款码');
            qr.style.cssText = 'width:200px;height:200px;object-fit:contain;border:1px solid #eee;'
                + 'border-radius:12px;background:#fff;';

            var tip = document.createElement('div');
            tip.style.cssText = 'font-size:12px;color:#888;margin:10px 0 6px;line-height:1.5;';
            var refreshPlan = function () {
                planBtns.forEach(function (x) {
                    var on = (x.plan === selectedPlan);
                    x.btn.style.background = on ? '#e4393c' : '#fff';
                    x.btn.style.color = on ? '#fff' : '#333';
                    x.btn.style.borderColor = on ? '#e4393c' : '#ddd';
                    x.btn.style.fontWeight = on ? '700' : '400';
                });
                sub.innerHTML = _t('vipWechatSubPre', '微信扫码支付')
                    + ' <b style="color:#e4393c;font-size:20px;">¥' + amountText(selectedPlan) + '</b> / '
                    + durText(selectedPlan) + _t('vipWechatSubPost', '，开通后全端通用');
                // 标题与提交按钮随套餐切换：选字幕时不能还写「开通 VIP」，
                // 否则用户不知道自己在买什么（用户要求把逻辑讲明白）。
                var isSub = selectedPlan.type === 'subtitle';
                var titleEl = document.getElementById('br-vip-wechat-title');
                if (titleEl) {
                    titleEl.textContent = '👑 ' + (isSub
                        ? _t('vipWechatTitleSubtitle', '开通字幕 SVIP')
                        : _t('vipWechatTitle', '开通 VIP 会员'));
                }
                var submitEl = document.getElementById('br-vip-wechat-submit');
                if (submitEl) {
                    submitEl.textContent = isSub
                        ? _t('vipWechatSubmitSubtitle', '上传付款截图，开通字幕 SVIP')
                        : _t('vipWechatSubmit', '上传付款截图，开通 VIP');
                }
                // 字幕套餐额外说明：含同期 VIP 全部权益（用户 2026-11-24 要求讲明白）
                if (selectedPlan.type === 'subtitle') {
                    sub.innerHTML += '<div style="margin-top:6px;font-size:12px;color:#0f6e56;'
                        + 'background:#e1f5ee;border-radius:8px;padding:6px 8px;line-height:1.5;">'
                        + _t('vipWechatSubtitleIncludesVip',
                             '✔ 字幕 SVIP 包含 VIP 全部权益，无需另买 VIP；开通即享英语电台实时字幕')
                        + '</div>';
                }
                tip.textContent = _t('vipWechatTip2', '扫码后请在微信中手动输入 {0} 元完成付款，再截图上传')
                    .replace('{0}', amountText(selectedPlan));
            };
            refreshPlan();

            // 鸿蒙 NEXT / 华为浏览器的内置 WebView（微信、QQ 等）常禁用长按存图与文件选择。
            // 收款码和上传接口本身可用，这里只补一条可操作的提示，不改支付链路。
            var inAppHint = null;
            if (/MicroMessenger|QQ\/|Weibo|Alipay|DingTalk|baiduboxapp/i.test(navigator.userAgent || '')) {
                inAppHint = document.createElement('div');
                inAppHint.textContent = _t('vipInAppBrowserHint', '当前在微信/QQ 内置浏览器中，可能无法保存二维码或选择付款截图。请点右上角「⋯」→「在浏览器打开」后重试。');
                inAppHint.style.cssText = 'font-size:12px;color:#c0392b;background:#fff5f3;border:1px solid #ffd9d2;'
                    + 'border-radius:8px;padding:8px 10px;margin:0 0 10px;line-height:1.55;text-align:left;';
            }

            // 5.1.1(v)：说明付款不要求注册，邮箱只用于收确认邮件
            var noReg = document.createElement('div');
            noReg.textContent = _t('vipWechatNoReg', '无需注册即可付款开通；邮箱仅用于接收开通确认邮件，不会创建账号');
            noReg.style.cssText = 'font-size:11px;color:#9a9a9f;margin:0 0 10px;line-height:1.5;';

            // 联系邮箱：必填。付款凭证之外的另一项联系凭据，开通结果（自动/人工）都会发确认邮件。
            var email = document.createElement('input');
            email.type = 'email';
            email.inputMode = 'email';
            email.autocomplete = 'email';
            email.placeholder = _t('vipEmailPlaceholder', '邮箱地址（用于接收开通确认邮件）');
            try { email.value = global.localStorage.getItem('brVipEmail') || ''; } catch (e) { /* ignore */ }
            email.style.cssText = 'width:100%;box-sizing:border-box;font-size:14px;padding:10px 12px;'
                + 'margin-bottom:6px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;';

            // 6.17.7 登录态引导：未登录付款权益只挂本设备，引导先登录，避免"付了钱找不到账号"
            var loginHint = document.createElement('div');
            (function () {
                var info = null;
                try { info = (typeof global.getUserInfo === 'function') ? global.getUserInfo() : null; } catch (e) { /* ignore */ }
                if (token() && info && (info.email || info.name)) {
                    loginHint.textContent = _t('vipWechatGrantToAccount', '将开通到你登录的账号：{0}').replace('{0}', info.email || info.name);
                    loginHint.style.cssText = 'font-size:12px;color:#07a35a;margin:0 0 8px;line-height:1.5;';
                    loginHint._accountEmail = info.email || '';
                } else {
                    loginHint.innerHTML = _t('vipWechatAnonWarnPre', '未登录：VIP 仅在本设备有效。')
                        + '<a id="brVipWxGoLogin" style="color:#007aff;font-weight:600;cursor:pointer">' + _t('vipWechatGoLogin', '先登录') + '</a>'
                        + _t('vipWechatAnonWarnPost', '，开通到账号后全端可用');
                    loginHint.style.cssText = 'font-size:12px;color:#e37400;margin:0 0 8px;line-height:1.5;';
                    var link = loginHint.querySelector('#brVipWxGoLogin');
                    if (link) link.onclick = function () { if (typeof global.showLogin === 'function') global.showLogin(); };
                }
            })();
            try { if (loginHint._accountEmail && !email.value) email.value = loginHint._accountEmail; } catch (e) { /* ignore */ }

            var emailHint = document.createElement('div');
            emailHint.textContent = _t('vipEmailHint', '付款成功后，开通结果会发送到该邮箱');
            emailHint.style.cssText = 'font-size:12px;color:#888;margin-bottom:8px;line-height:1.4;';

            var file = document.createElement('input');
            file.type = 'file';
            file.accept = 'image/*';
            file.style.cssText = 'width:100%;font-size:13px;margin-bottom:8px;';

            var status = document.createElement('div');
            status.style.cssText = 'font-size:12px;color:#e4393c;min-height:16px;margin-bottom:6px;';

            var submit = document.createElement('button');
            submit.id = 'br-vip-wechat-submit';
            submit.textContent = _t('vipWechatSubmit', '上传付款截图，开通 VIP');
            submit.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
                + 'background:var(--ios-blue,#007aff);color:#fff;font-size:15px;font-weight:600;cursor:pointer;';
            submit.onclick = function () {
                var _email = (email.value || '').trim();
                if (!_email) {
                    status.textContent = _t('vipEmailRequired', '请先填写邮箱地址');
                    try { email.focus(); } catch (e) { /* ignore */ }
                    return;
                }
                if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(_email)) {
                    status.textContent = _t('vipEmailInvalid', '邮箱格式不正确，请检查后重试');
                    try { email.focus(); } catch (e) { /* ignore */ }
                    return;
                }
                try { global.localStorage.setItem('brVipEmail', _email); } catch (e) { /* ignore */ }
                if (!file.files || !file.files[0]) { status.textContent = _t('vipNoImage', '请先选择付款截图'); return; }
                submit.disabled = true; submit.textContent = _t('vipRecognizing', '识别中…');
                status.textContent = '';
                api._upload(file.files[0], _email, status, submit, wrap, selectedPlan);
            };

            var later = document.createElement('button');
            later.type = 'button';
            later.textContent = _t('vipWechatLater', '以后再说');
            later.style.cssText = 'margin-top:10px;display:block;width:100%;box-sizing:border-box;border:0;'
                + 'background:transparent;appearance:none;-webkit-appearance:none;font-family:inherit;'
                + 'font-size:13px;color:#999;cursor:pointer;';
            later.onclick = function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); };

            box.appendChild(h); box.appendChild(planBox); box.appendChild(sub); box.appendChild(qr);
            box.appendChild(tip);
            if (inAppHint) box.appendChild(inAppHint);
            box.appendChild(noReg); box.appendChild(loginHint); box.appendChild(email); box.appendChild(emailHint);
            box.appendChild(file); box.appendChild(status);
            box.appendChild(submit); box.appendChild(later);
            wrap.appendChild(box);
            wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.parentNode.removeChild(wrap); });
            document.body.appendChild(wrap);
        },

        _upload: function (fileObj, emailVal, statusEl, btn, wrap, plan) {
            // 兼容旧签名（字符串 planId）
            var planId = (plan && plan.id) ? plan.id : (plan || '');
            var isSubtitle = !!(plan && plan.type === 'subtitle');
            var fd = new FormData();
            fd.append('image', fileObj);
            fd.append('email', emailVal || '');
            // 套餐仅作对账线索；服务端按 OCR 实际付款金额反推权益，防 28 元买永久
            fd.append('plan_id', planId || '');
            // App Store 5.1.1(v)：匿名也可付款，权益挂设备；登录后自动迁移到账号
            if (global.Entitlement && global.Entitlement.deviceId) {
                fd.append('device_id', global.Entitlement.deviceId());
            }
            var headers = {};
            var tk = token();
            if (tk) headers['Authorization'] = 'Bearer ' + tk;

            // 带 platform 参数，服务端据此写入正确的入库平台标签（android/web）
            var _plat = (global.Entitlement && typeof global.Entitlement.platform === 'function')
                ? global.Entitlement.platform() : 'web';
            // 字幕 SVIP 有独立的核验通道：/subtitle/submit
            // （写 vip_orders 的 subtitle_* 记录 + 同步 VIP 权益，不动 VIP 订单表语义）
            var endpoint = isSubtitle ? '/subtitle/submit' : '/vip/wechat/submit';
            fetch(BASE + endpoint + '?platform=' + encodeURIComponent(_plat),
                { method: 'POST', headers: headers, body: fd })
                .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
                .then(function (res) {
                    var j = res.j || {};
                    // 字幕接口返回 {status, active}，VIP 接口返回 {status, vip}；
                    // 两者都表示开通成功，分别判断。
                    var succeeded = res.ok && j.status === 'ok'
                        && (isSubtitle ? !!j.active : !!j.vip);
                    if (succeeded) {
                        if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
                        if (typeof api.onActivated === 'function') api.onActivated();
                        var E = global.Entitlement;
                        var refreshed = (E && typeof E.refresh === 'function') ? E.refresh() : null;
                        var showDone = function () {
                            if (isSubtitle) {
                                // 字幕开通：明确告知已同时获得 VIP 权益（用户要求讲明白）
                                toast(_t('vipSubtitleActivated',
                                    '字幕 SVIP 已开通，含 VIP 全部权益 🎉'), 'success', 5000);
                                // 字幕权益状态是独立查询的，刷新一下
                                try {
                                    if (global.BRSubtitle && global.BRSubtitle._reloadStatus) {
                                        global.BRSubtitle._reloadStatus();
                                    }
                                } catch (e) { /* ignore */ }
                                return;
                            }
                            // 开通成功 → 欢迎/祝贺页（「开始畅听」会重放被拦截的操作）
                            if (E && typeof E.showActivated === 'function') E.showActivated();
                            else toast(_t('vipActivated', '开通成功，VIP 已生效 🎉'));
                        };
                        if (j.review === 'auto') {
                            if (refreshed && typeof refreshed.then === 'function') refreshed.then(showDone, showDone);
                            else showDone();
                        } else {
                            toast((j.mail_sent
                                ? _t('vipPendingMail', '已提交，确认邮件已发送至 {0}')
                                : _t('vipPending', '已提交，客服核对后开通')).replace('{0}', emailVal));
                        }
                        return;
                    }
                    statusEl.textContent = j.detail || j.message || _t('vipSubmitFail', '提交失败，请重试');
                    btn.disabled = false; btn.textContent = _t('vipWechatSubmit', '上传付款截图，开通 VIP');
                })
                .catch(function () {
                    statusEl.textContent = _t('vipNetworkErr', '网络错误，请稍后重试');
                    btn.disabled = false; btn.textContent = _t('vipWechatSubmit', '上传付款截图，开通 VIP');
                });
        },

        // 在「我的」页注入 VIP 卡片状态（非 iOS 端显示）
        mountMineCard: function () {
            if (!isSupported()) return;
            var card = document.getElementById('mineVipCard');
            if (!card) return;
            card.style.display = '';
            var btn = document.getElementById('mineVipOpenBtn');
            if (btn && !btn._bound) {
                btn._bound = true;
                btn.onclick = function () { api.open(); };
            }
            api._updateCard();
            // 拉取最新权益状态（含跨端已购的 VIP）
            if (global.Entitlement && typeof global.Entitlement.refresh === 'function') {
                global.Entitlement.refresh().then(function () { api._updateCard(); });
            }
        },

        _updateCard: function () {
            var info = document.getElementById('mineVipStatus');
            if (!info) return;
            if (isVip()) {
                var E0 = global.Entitlement;
                var permanent = (E0 && typeof E0.getVipPermanent === 'function') ? E0.getVipPermanent() : false;
                if (permanent) {
                    info.textContent = _t('vipPermanentActive', '已开通永久 VIP');
                } else {
                    var days = (E0 && E0.getVipRemainingDays) ? E0.getVipRemainingDays() : null;
                    info.textContent = (days != null)
                        ? _t('vipActiveDays', '已开通 VIP（剩余 {0} 天）').replace('{0}', days)
                        : _t('vipActive', '已开通 VIP');
                }
                // 设备级权益（未登录购买）：提示可绑定账号跨设备
                if (global.Entitlement && global.Entitlement.isDeviceLevel
                    && global.Entitlement.isDeviceLevel()) {
                    info.textContent += ' · ' + _t('vipDeviceLevelHint', '本设备有效');
                }
                info.style.color = '#07a35a';
            } else {
                info.textContent = _t('vipNotYet', '未开通 · 微信扫码 ¥28/年 或 ¥99/永久');
                info.style.color = '';
            }
        }
    };

    global.VipWechat = api;

    // 非 iOS（Android + Web）：让门控弹窗里的「开通会员」也走微信扫码，
    // 避免在非 iOS 端被路由到 Apple IAP（安卓/Web 上无法完成交易，等于死路）。
    // index.html 中 iap-apple.js 先于本模块加载并设了 Apple 出口，这里仅对非 iOS 覆盖。
    if (global.Entitlement) {
        if (api.isSupported()) {
            global.Entitlement.onUpgrade = function () { api.open(); };
        } else if (global.BR_PLAY_BUILD) {
            // Play 合规版：优先交给 iap-google.js（Google Play Billing）。
            // iap-google.js 在本模块之后加载，会覆盖这里的 onUpgrade；
            // 若它未加载/插件不可用，则保留原「不支持」提示作为兜底，
            // 避免落到 iap-apple.js 无条件注册的 Apple 出口（安卓上会弹出 App Store 死路）。
            global.Entitlement.onUpgrade = function () {
                toast(_t('vipPlayUnavailable', '当前版本不支持应用内购买，请通过 Google Play 获取会员'));
            };
        }
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', function () {
            setTimeout(function () { api.mountMineCard(); }, 400);
        });
    }
})(window);
