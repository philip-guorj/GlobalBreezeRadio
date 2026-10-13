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
        state: state,

        platform: function () { return state.platform; },
        isVip: function () { return state.vip; },
        isEnforced: function () { return state.enforced; },
        isLoaded: function () { return state.loaded; },

        freeLimit: function (key) {
            return (state.freeLimits && state.freeLimits[key]) || DEFAULTS[key] || 0;
        },

        canLoadMore: function () {
            // 会员或豁免平台（Android）→ 允许继续加载
            return state.vip || !state.enforced;
        },

        /** 有权限执行 cb；否则弹 VIP 引导。返回是否执行了 cb。 */
        guardLoadMore: function (cb) {
            if (api.canLoadMore()) {
                if (typeof cb === 'function') cb();
                return true;
            }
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
            state.enforced = !!data.enforced;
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
            p.style.cssText = 'font-size:14px;line-height:1.6;color:#555;margin-bottom:18px;';

            var btn = document.createElement('button');
            btn.textContent = okText;
            btn.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
                + 'background:#007aff;color:#fff;font-size:15px;font-weight:600;cursor:pointer;';
            btn.onclick = function () { wrap.remove(); };

            var later = document.createElement('div');
            later.textContent = '以后再说';
            later.style.cssText = 'margin-top:12px;font-size:13px;color:#999;cursor:pointer;';
            later.onclick = function () { wrap.remove(); };

            box.appendChild(h); box.appendChild(p); box.appendChild(btn); box.appendChild(later);
            wrap.appendChild(box);
            wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.remove(); });
            document.body.appendChild(wrap);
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
        state.enforced = !!cached.enforced;
        state.loggedIn = !!cached.logged_in;
        state.freeLimits = cached.freeLimits || DEFAULTS;
        state.ts = cached.ts || 0;
    }

    api.refresh();

    // 登录后/登出后由业务代码调用 Entitlement.refresh()
    global.addEventListener('br:auth-changed', function () { api.refresh(); });

    setInterval(function () { api.refresh(); }, REFRESH_MS);

    global.Entitlement = api;
})(window);
