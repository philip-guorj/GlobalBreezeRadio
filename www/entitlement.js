/**
 * 寰宇听风 · 会员权益门控（方案 B）
 *
 * 策略：
 *   - iOS + Web：完整门控（搜索/分类深度、收藏云同步、AI 需 VIP）
 *   - Android：豁免（搜索/分类/云同步不限；AI 由服务端按每日配额控制）
 *   - 权益绑定账号：iOS 购买的会员，在 Web / Android 同样有效
 *
 * 对外 API:
 *   Entitlement.platform()                 -> 'ios' | 'android' | 'web'
 *   Entitlement.isVip()                    -> boolean
 *   Entitlement.isEnforced()               -> boolean（该平台是否执行门控）
 *   Entitlement.freeLimit(key)             -> number（search / category / ai_daily）
 *   Entitlement.canLoadMore()              -> boolean
 *   Entitlement.guardLoadMore(cb)          -> 有权限则执行 cb，否则弹 VIP 引导
 *   Entitlement.showVipPrompt(feature)     -> 弹开通引导
 *   Entitlement.refresh()                  -> Promise，重新拉取权益
 *   Entitlement.onUpgrade                  -> 可赋值：点击「开通会员」的回调（未设置则用内置弹窗）
 *
 * 注意：调用搜索/AI 接口时请带上 &platform=<platform()>，
 *      否则服务端无法区分平台（且未登录请求的缓存结果会在各端之间串味）。
 */
(function (global) {
    'use strict';

    var STORE_KEY = 'br_entitlement';
    var REFRESH_MS = 5 * 60 * 1000;   // 5 分钟刷新一次
    var DEFAULTS = { search: 20, category: 12, ai_daily: 5 };

    var state = {
        vip: false,
        platform: 'web',
        enforced: true,
        loggedIn: false,
        freeLimits: DEFAULTS,
        loaded: false,
        ts: 0
    };

    // 上线前请接入真实购买流程（App Store IAP / 网页支付）
    var api = {
        onUpgrade: null,
        _pendingRetry: null,
        state: state,

        platform: function () { return state.platform; },
        isVip: function () {
            // 权益绑定账号：匿名（含跳过登录）一律视为非会员，杜绝绕过 VIP 限制
            var loggedIn = state.loggedIn
                || (typeof global.isLoggedIn === 'function' && global.isLoggedIn());
            return !!state.vip && !!loggedIn;
        },
        isEnforced: function () { return state.enforced; },
        isLoaded: function () { return state.loaded; },

        freeLimit: function (key) {
            return (state.freeLimits && state.freeLimits[key]) || DEFAULTS[key] || 0;
        },

        canLoadMore: function () {
            // 已登录会员，或豁免平台（Android）→ 允许继续加载
            return api.isVip() || !state.enforced;
        },

        /** 有权限执行 cb；否则弹 VIP 引导。返回是否执行了 cb。 */
        guardLoadMore: function (cb) {
            if (api.canLoadMore()) {
                if (typeof cb === 'function') cb();
                return true;
            }
            api._pendingRetry = (typeof cb === 'function') ? cb : null;
            api.showVipPrompt('查看更多电台');
            return false;
        },

        // ============ 平台识别 ============
        _detectPlatform: function () {
            try {
                if (global.Capacitor && typeof global.Capacitor.getPlatform === 'function') {
                    var p = String(global.Capacitor.getPlatform() || '').toLowerCase();
                    if (p === 'ios' || p === 'android' || p === 'web') return p;
                }
                if (global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function'
                    && global.Capacitor.isNativePlatform()) {
                    var ua = (navigator.userAgent || '').toLowerCase();
                    return ua.indexOf('android') >= 0 ? 'android' : 'ios';
                }
            } catch (e) { /* ignore */ }
            return 'web';
        },

        _v2Base: function () {
            var b = (typeof global.getApiUrl === 'function')
                ? global.getApiUrl('')
                : 'https://breezeradio.com.cn/api/v1';
            return b.replace(/\/v1\/?$/, '/v2');
        },

        _token: function () {
            try { return global.localStorage.getItem('brUserToken') || ''; } catch (e) { return ''; }
        },

        /** 设备标识：用于未登录用户在豁免平台（Android）的 AI 每日配额 */
        deviceId: function () {
            try {
                var d = global.localStorage.getItem('br_device_id');
                if (!d) {
                    d = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
                    global.localStorage.setItem('br_device_id', d);
                }
                return d;
            } catch (e) { return ''; }
        },

        // ============ 本地缓存（短时效，断网降级用） ============
        _loadCache: function () {
            try {
                var raw = global.localStorage.getItem(STORE_KEY);
                if (!raw) return null;
                var o = JSON.parse(raw);
                if (!o || !o.ts) return null;
                return o;
            } catch (e) { return null; }
        },

        _saveCache: function () {
            try {
                global.localStorage.setItem(STORE_KEY, JSON.stringify({
                    vip: state.vip, platform: state.platform, enforced: state.enforced,
                    loggedIn: state.loggedIn, freeLimits: state.freeLimits, ts: Date.now()
                }));
            } catch (e) { /* ignore */ }
        },

        _apply: function (data) {
            if (!data) return;
            state.vip = !!data.vip;
            state.platform = data.platform || state.platform;
            // 策略：iOS + Web 始终执行完整门控；Android 由服务端控制（默认豁免）
            state.enforced = (state.platform === 'android') ? !!data.enforced : true;
            state.loggedIn = !!data.logged_in;
            state.freeLimits = data.free_limits || DEFAULTS;
            state.loaded = true;
            state.ts = Date.now();
            api._saveCache();
        },

        /** 拉取服务端权益。失败时沿用本地缓存（断网不该把会员变成非会员）。 */
        refresh: function () {
            var headers = {};
            var token = api._token();
            if (token) headers['Authorization'] = 'Bearer ' + token;

            var url = api._v2Base() + '/me/entitlement?platform=' + encodeURIComponent(state.platform);
            return fetch(url, { headers: headers, cache: 'no-store' })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (data) {
                    if (data && data.status === 'ok') { api._apply(data); return state; }
                    return null;
                })
                .catch(function () { return null; });
        },

        /** 用邀请码兑换免费 VIP（服务端真实发放）。返回 Promise<{ok,message,data}> */
        redeemInviteCode: function (code) {
            return new Promise(function (resolve) {
                var token = api._token();
                var headers = { 'Content-Type': 'application/json' };
                if (token) headers['Authorization'] = 'Bearer ' + token;
                var url = api._v2Base() + '/me/entitlement/redeem-invite';
                fetch(url, {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify({ code: code || '' })
                }).then(function (r) {
                    return r.json().then(function (data) {
                        if (r.ok && data && data.status === 'ok') {
                            api._apply(data);
                            resolve({ ok: true, data: data });
                        } else {
                            var msg = (data && (data.detail || data.message)) || '兑换失败';
                            resolve({ ok: false, message: msg });
                        }
                    });
                }).catch(function () {
                    resolve({ ok: false, message: '网络错误，请稍后重试' });
                });
            });
        },

        // ============ VIP 引导 ============
        showVipPrompt: function (feature) {
            var title = _t('vipRequired') || '需要 VIP 会员';
            var okText = _t('buyVip') || '开通会员';
            var msg = (feature ? feature + '为 VIP 会员功能。' : '')
                + '开通后解锁：全部电台与搜索结果、收藏云同步、AI 智能搜索与推荐、高音质。';

            try {
                if (typeof api.onUpgrade === 'function') { api.onUpgrade(feature); return; }
            } catch (e) { /* ignore */ }

            // 自带轻量弹窗（内联样式，不依赖项目 CSS）
            try { api._renderModal(title, msg, okText); } catch (e) {
                if (typeof global.showToast === 'function') global.showToast(title);
            }
        },

        _renderModal: function (title, msg, okText) {
            var old = document.getElementById('br-vip-modal');
            if (old) old.remove();

            var wrap = document.createElement('div');
            wrap.id = 'br-vip-modal';
            wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;'
                + 'align-items:center;justify-content:center;background:rgba(0,0,0,.45);';

            var box = document.createElement('div');
            box.style.cssText = 'width:86%;max-width:340px;background:#fff;border-radius:16px;'
                + 'padding:22px 20px 16px;text-align:center;font-family:-apple-system,'
                + 'system-ui,"PingFang SC",sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.25);';

            var h = document.createElement('div');
            h.textContent = '🔒 ' + title;
            h.style.cssText = 'font-size:17px;font-weight:600;color:#111;margin-bottom:10px;';

            var p = document.createElement('div');
            p.textContent = msg;
            p.style.cssText = 'font-size:14px;line-height:1.6;color:#555;margin-bottom:14px;';

            // 邀请码兑换区
            var input = document.createElement('input');
            input.id = 'br-vip-code';
            input.type = 'text';
            input.placeholder = '输入邀请码';
            input.maxLength = 32;
            input.style.cssText = 'width:100%;box-sizing:border-box;padding:11px 12px;'
                + 'border:1px solid #d9d9e3;border-radius:10px;font-size:15px;margin-bottom:8px;'
                + 'outline:none;text-align:center;letter-spacing:1px;';

            var status = document.createElement('div');
            status.style.cssText = 'font-size:12px;color:#e4393c;min-height:16px;margin-bottom:8px;';

            function closeModal() {
                api._pendingRetry = null;
                if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
            }

            var btn = document.createElement('button');
            btn.textContent = okText;
            btn.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
                + 'background:#007aff;color:#fff;font-size:15px;font-weight:600;cursor:pointer;';
            btn.onclick = function () { closeModal(); };

            var redeem = document.createElement('button');
            redeem.textContent = '用邀请码兑换 VIP';
            redeem.style.cssText = 'width:100%;padding:11px 0;margin-top:10px;border:1px solid #007aff;'
                + 'border-radius:10px;background:#fff;color:#007aff;font-size:15px;font-weight:600;cursor:pointer;';
            redeem.onclick = function () {
                var code = (input.value || '').trim();
                if (!code) { status.textContent = '请输入邀请码'; return; }
                redeem.disabled = true; redeem.textContent = '兑换中…';
                status.textContent = '';
                api.redeemInviteCode(code).then(function (res) {
                    if (res.ok) {
                        var retry = api._pendingRetry;   // 先捕获，再关闭
                        api._pendingRetry = null;
                        closeModal();
                        if (typeof global.showToast === 'function') global.showToast('已开通 VIP 🎉');
                        if (typeof retry === 'function') retry();
                    } else {
                        status.textContent = res.message || '兑换失败';
                        redeem.disabled = false; redeem.textContent = '用邀请码兑换 VIP';
                    }
                });
            };

            var later = document.createElement('div');
            later.textContent = '以后再说';
            later.style.cssText = 'margin-top:12px;font-size:13px;color:#999;cursor:pointer;';
            later.onclick = function () { closeModal(); };

            box.appendChild(h); box.appendChild(p);
            box.appendChild(input); box.appendChild(status);
            box.appendChild(btn); box.appendChild(redeem); box.appendChild(later);
            wrap.appendChild(box);
            wrap.addEventListener('click', function (e) { if (e.target === wrap) closeModal(); });
            document.body.appendChild(wrap);
            setTimeout(function () { try { input.focus(); } catch (e) {} }, 50);
        }
    };

    function _t(key) {
        try {
            if (typeof global.t === 'function') return global.t(key);
            if (typeof global._t === 'function') return global._t(key);
        } catch (e) { /* ignore */ }
        return '';
    }

    // ============ 初始化 ============
    state.platform = api._detectPlatform();

    var cached = api._loadCache();
    if (cached) {
        state.vip = !!cached.vip;
        state.enforced = (state.platform === 'android') ? !!cached.enforced : true;
        state.loggedIn = !!cached.logged_in;
        state.freeLimits = cached.freeLimits || DEFAULTS;
        state.ts = cached.ts || 0;
    }

    api.refresh();

    // 登录后/登出后由业务代码调用 Entitlement.refresh()
    global.addEventListener('br:auth-changed', function () { api.refresh(); });

    setInterval(function () { api.refresh(); }, REFRESH_MS);

    global.Entitlement = api;

    // 供「我的」页邀请码卡片调用：读取输入框并兑换，结果用 toast 提示
    global.mineRedeemInvite = function () {
        var input = document.getElementById('mineInviteInput');
        var btn = document.getElementById('mineInviteBtn');
        var status = document.getElementById('mineInviteStatus');
        if (!input || !btn) return;
        var code = (input.value || '').trim();
        if (!code) { if (status) status.textContent = '请输入邀请码'; return; }
        btn.disabled = true; btn.textContent = '兑换中…';
        if (status) status.textContent = '';
        api.redeemInviteCode(code).then(function (res) {
            if (res && res.ok) {
                if (typeof global.showToast === 'function') global.showToast('已开通 VIP 🎉');
                input.value = '';
                api.refresh();   // 刷新会员状态
                if (typeof global.refreshMinePage === 'function') global.refreshMinePage();
            } else {
                if (status) status.textContent = (res && res.message) || '兑换失败';
            }
            btn.disabled = false; btn.textContent = '兑换';
        });
    };
})(window);
