/**
 * 寰宇听风 · 会员权益门控（方案 A 全平台门控）
 *
 * 策略：
 *   - 所有平台（iOS + Android + Web）：完整门控（搜索/分类深度、收藏云同步、AI 需 VIP）
 *   - 权益来源两种（App Store 5.1.1(v)：购买不得以注册为前置条件）：
 *       ① 账号级：已登录购买 → user_entitlements，多设备同步
 *       ② 设备级：未登录直接购买 → device_entitlements，本设备有效；
 *          登录后可调 bindDeviceEntitlement() 迁移到账号
 *   - 游客若从未购买，仍按非会员处理
 *
 * 对外 API:
 *   Entitlement.platform()                 -> 'ios' | 'android' | 'web'
 *   Entitlement.isVip()                    -> boolean
 *   Entitlement.getVipExpire()             -> number|null（过期 ms 时间戳）
 *   Entitlement.getVipRemainingDays()      -> number|null（剩余天数，向上取整）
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
        // 设备级权益：未登录直接购买时，权益挂在 device_id 上（App Store 5.1.1(v)）
        deviceLevel: false,
        freeLimits: DEFAULTS,
        loaded: false,
        expire: null,   // VIP 过期时间（ms 时间戳），无则 null
        vipSource: null,  // 门控权益来源：'trial'（7天体验）/'apple_iap'/'wechat_pay'/'invite_code'/'manual'/null
        vipPermanent: false,  // 是否永久会员（VIP 且 expires_at 恒为 NULL）
        // 邀请码可用资格（服务端权威判定：仅会员到期前 N 日内可用）
        // 付费订阅（Apple IAP / 微信）不受此限制，任何时间都能买。
        invite: { eligible: true, reason: 'ok', message: '', windowDays: 3, daysLeft: null },
        ts: 0
    };

    var _lastNotifiedKey = null;
    // 权益状态（VIP / 门控强度 enforced / 登录态）变化时派发事件，供 UI 重渲染
    // （如「我的」页主题色锁标、音量稳定卡片）。
    // ⚠️ 用「组合键」而非单一 vip 布尔比较：监听方只在状态真正变化时才被通知，
    //    而只比较 vip 会吞掉两类必须通知的变化——
    //      ① enforced 由默认值变为服务端真实值（门控开/关，vip 未翻转）；
    //      ② 缓存恢复后 refresh() 只更新 enforced / loggedIn。
    //    依赖方（主题色锁标）据此判断是否加锁，漏通知就会表现为「锁标不出现」。
    // ⚠️ 调用方必须先把 state 各项赋值完再调用本函数：事件为同步派发，处理器读到的是即时状态。
    function _notifyChanged() {
        try {
            var vip = (typeof api.isVip === 'function') ? api.isVip() : false;
            var key = (vip ? '1' : '0') + '|' + (state.enforced ? '1' : '0')
                + '|' + (state.loggedIn ? '1' : '0');
            if (key !== _lastNotifiedKey) {
                _lastNotifiedKey = key;
                var ev;
                if (typeof global.CustomEvent === 'function') {
                    ev = new global.CustomEvent('br:entitlement-changed', { detail: { vip: vip } });
                } else {
                    ev = new global.Event('br:entitlement-changed');
                }
                global.dispatchEvent(ev);
            }
        } catch (e) {}
    }

    // 上线前请接入真实购买流程（App Store IAP / 网页支付）
    var api = {
        onUpgrade: null,
        _pendingRetry: null,
        _pendingFeature: null,   // 登录前置：记下购买意图，登录成功后自动续接付费
        _activeClose: null,      // 当前弹窗的关闭函数（供 _closeModal 复用）
        _loginWatch: null,       // 登录兜底探测定时器（登录成功未派发事件时也能续跑）
        state: state,

        platform: function () { return state.platform; },
        isVip: function () {
            // App Store 5.1.1(v)：购买不得强制注册。
            //   · 已登录 → 账号级权益
            //   · 未登录但本设备直接购买过 → 设备级权益（deviceLevel）
            var loggedIn = state.loggedIn
                || (typeof global.isLoggedIn === 'function' && global.isLoggedIn());
            return !!state.vip && (!!loggedIn || !!state.deviceLevel);
        },
        /** 当前 VIP 是否来自「设备级」购买（未登录直接买的，提示绑定账号可跨设备） */
        isDeviceLevel: function () { return !!state.deviceLevel && !state.loggedIn; },
        /** 会员过期时间（ms 时间戳），未设置/非会员返回 null */
        getVipExpire: function () { return state.expire || null; },
        /** 是否永久会员（VIP 且无到期时间）。 */
        getVipPermanent: function () { return !!state.vipPermanent; },
        /** 剩余天数（向上取整；已过期为负数；无过期信息返回 null） */
        getVipRemainingDays: function () {
            if (!state.expire) return null;
            return Math.ceil((state.expire - Date.now()) / 86400000);
        },
        /** 门控权益来源（'trial' 表示 7 天免费体验；付费/后台赠送/None） */
        getVipSource: function () { return state.vipSource || null; },
        /** 当前 VIP 是否来自「7 天免费体验」（trial）。用于前端展示「体验中（剩 X 天）」+ 到期升级引导。 */
        isTrial: function () {
            return api.isVip() && state.vipSource === 'trial' && !api.getVipPermanent();
        },
        isEnforced: function () { return state.enforced; },
        isLoaded: function () { return state.loaded; },

        /** 当前能否使用邀请码（服务端权威；旧后端未下发时按可用处理）。
         *  规则：非会员/已过期/会员剩余 ≤ windowDays 天可用；永久会员不可用。
         *  付费订阅（Apple IAP / 微信）不受此限制。 */
        isInviteEligible: function () { return !!state.invite.eligible; },

        /** 不可用时的用户可见说明（优先本地化，其次服务端文案）。可用时返回 ''。 */
        inviteBlockMessage: function () {
            if (state.invite.eligible) return '';
            var w = state.invite.windowDays || 3;
            var d = (typeof state.invite.daysLeft === 'number')
                ? Math.max(0, Math.ceil(state.invite.daysLeft)) : null;
            var t = function (k, fb) {
                try { if (typeof global.brT === 'function') return global.brT(k, fb); } catch (e) {}
                return fb;
            };
            switch (state.invite.reason) {
                case 'permanent':
                    return t('invitePermanent', '你已是永久会员，无需使用邀请码');
                case 'not_logged_in':
                    return t('inviteNeedLogin', '请先登录后再使用邀请码');
                case 'too_early':
                    return (d === null)
                        ? t('inviteTooEarlyNoDays', '到期前 {0} 天内才能使用邀请码续期').replace('{0}', w)
                        : t('inviteTooEarly', '会员还剩 {0} 天到期，到期前 {1} 天内才能使用邀请码续期')
                            .replace('{0}', d).replace('{1}', w);
                default:
                    return state.invite.message || t('inviteUnavailable', '当前不可使用邀请码');
            }
        },

        freeLimit: function (key) {
            return (state.freeLimits && state.freeLimits[key]) || DEFAULTS[key] || 0;
        },

        canLoadMore: function () {
            // 已登录会员，或未强制门控（BR_VIP_GATE_ENABLED=0）→ 允许继续加载。
            // 门控总开关开启后全平台均强制，游客态/非会员一律被门控。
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
                    loggedIn: state.loggedIn, deviceLevel: state.deviceLevel,
                    freeLimits: state.freeLimits, expire: state.expire,
                    vipSource: state.vipSource, vipPermanent: state.vipPermanent,
                    invite: state.invite,
                    ts: Date.now()
                }));
            } catch (e) { /* ignore */ }
        },

        _apply: function (data) {
            if (!data) return;
            state.loggedIn = !!data.logged_in;
            // App Store 5.1.1(v)：未登录直接购买 → 设备级权益，必须保留 VIP 态。
            // 账号级权益仍严格绑定登录账号（避免游客误继承他人账号权益）。
            state.deviceLevel = !!data.device_level;
            state.vip = !!data.vip && (state.loggedIn || state.deviceLevel);
            // 平台以客户端探测为准（服务端 platform 字段不覆盖探测值），
            // 但门控强度统一听服务端 data.enforced（方案 A 全平台门控）。
            state.enforced = !!data.enforced;
            state.freeLimits = data.free_limits || DEFAULTS;
            // 会员过期时间：兼容服务端多种字段命名（秒/毫秒/ISO 字符串）
            var _expRaw = data.expire || data.expire_at || data.expiry || data.expires_at
                || data.vip_expire || data.vip_expire_at || data.expire_time || null;
            var _expMs = null;
            if (_expRaw) {
                if (typeof _expRaw === 'number') {
                    _expMs = (_expRaw > 1e12) ? _expRaw : _expRaw * 1000; // 秒→毫秒
                } else {
                    var _pt = Date.parse(_expRaw);
                    if (!isNaN(_pt)) _expMs = _pt;
                }
            }
            state.expire = _expMs;
            // 权益来源（trial=7天体验）+ 是否永久会员：仅在有 VIP 时保留来源，非会员置空
            state.vipSource = state.vip ? (data.vip_source || null) : null;
            state.vipPermanent = !!data.vip_permanent;
            // 邀请码资格：服务端权威判定（旧版后端不下发这些字段时保持默认可用）
            if (data.invite_eligible !== undefined || data.invite_reason !== undefined) {
                state.invite = {
                    eligible: (data.invite_eligible === undefined) ? true : !!data.invite_eligible,
                    reason: data.invite_reason || '',
                    message: data.invite_message || '',
                    windowDays: (typeof data.invite_window_days === 'number')
                        ? data.invite_window_days : (state.invite.windowDays || 3),
                    daysLeft: (typeof data.vip_days_left === 'number') ? data.vip_days_left : null
                };
            }
            state.loaded = true;
            state.ts = Date.now();
            api._saveCache();
            // 全部 state 赋值完成后再通知（事件同步派发，处理器需读到最新 enforced / vip / loggedIn）
            _notifyChanged();
        },

        /** 拉取服务端权益。失败时沿用本地缓存（断网不该把会员变成非会员）。 */
        refresh: function () {
            var headers = {};
            var token = api._token();
            if (token) headers['Authorization'] = 'Bearer ' + token;

            var url = api._v2Base() + '/me/entitlement?platform=' + encodeURIComponent(state.platform);
            // 未登录也要带上 device_id：匿名购买（5.1.1(v)）的权益挂在设备上
            if (!token) {
                var dev = api.deviceId();
                if (dev) url += '&device_id=' + encodeURIComponent(dev);
            }
            return fetch(url, { headers: headers, cache: 'no-store' })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (data) {
                    if (data && data.status === 'ok') { api._apply(data); return state; }
                    return null;
                })
                .catch(function () { return null; });
        },

        /** 用邀请码领取免费 VIP（官方赠送；服务端真实发放）。返回 Promise<{ok,message,data}> */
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
                            var msg = (data && (data.detail || data.message)) || _t('vipRedeemFail');
                            resolve({ ok: false, message: msg });
                        }
                    });
                }).catch(function () {
                    resolve({ ok: false, message: _t('vipNetworkRetry') });
                });
            });
        },

        // ============ VIP 引导（价值展示 → 登录前置 → 支付 → 开通祝贺）============

        /**
         * 主入口：权益门控拦截时调用。
         *  全平台 —— 先展示「VIP 价值页」（用权益吸引升级），由用户选择：
         *    订阅/开通 → 直接进平台购买（**不要求先登录**，App Store 5.1.1(v)）
         *    登录 / 注册 → 可选，用于把已购权益同步到账号、跨设备可用
         *    以后再说 → 关闭
         *  iOS 跳过价值页，直接进 Apple 内购价目页（iap-apple.js 的 showPurchase 已含权益清单与价格）。
         */
        showVipPrompt: function (feature) {
            api._pendingFeature = null;   // 新一轮引导，重置旧购买意图
            // 已是会员：门控判断出错的兜底，不打扰用户（不弹开通引导）
            if (api.isVip()) return;
            var logged = _loggedIn();
            if (state.platform === 'ios') { api._proceedToPurchase(feature); return; }
            try { api._renderValueModal(feature, logged); } catch (e) {
                if (typeof global.showToast === 'function') global.showToast(_t('vipRequired'));
            }
        },

        /**
         * 进入付费流程。
         *  ⚠️ App Store 5.1.1(v)：付费订阅**不得**以注册为前置条件。
         *     未登录时直接进入平台购买，权益先挂设备（device_entitlements），
         *     购买成功后再提示「绑定账号可跨设备同步」（可选）。
         */
        _proceedToPurchase: function (feature) {
            // ★ 已是会员就绝不弹购买页（2026-11-24 修）：
            // 登录前置续跑（_startLoginWatcher / br:auth-changed）会在登录成功后
            // 无条件调用这里，原先不判会员身份 → 永久会员登录后照样被弹
            // 「开通 VIP 会员」页面，用户以为要重复付费（真机复现）。
            if (api.isVip()) {
                // 会员身份下若还有被拦截的操作，直接放行，不要再引导付费
                var retry = api._pendingRetry;
                api._pendingRetry = null;
                if (typeof retry === 'function') { try { retry(); } catch (e) { /* ignore */ } }
                return;
            }
            if (typeof api.onUpgrade === 'function') {
                try { api.onUpgrade(feature); return; } catch (e) { /* 落到兜底 */ }
            }
            if (typeof global.showToast === 'function') global.showToast(_t('vipPayUnavailable'));
        },

        /** 购买后（或任意时机）把设备级权益绑定到账号，实现多设备同步。 */
        bindDeviceEntitlement: function () {
            var token = api._token();
            if (!token) return Promise.resolve({ ok: false, message: _t('vipBindNeedLogin') });
            var dev = api.deviceId();
            return fetch(api._v2Base() + '/iap/apple/attach', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ device_id: dev })
            }).then(function (r) {
                return r.json().then(function (j) {
                    if (r.ok && j && j.status === 'ok') {
                        return api.refresh().then(function () {
                            return { ok: true, migrated: j.migrated || [] };
                        });
                    }
                    return { ok: false, message: (j && (j.detail || j.message)) || '' };
                });
            }).catch(function () {
                return { ok: false, message: _t('vipNetworkRetry') };
            });
        },

        /** VIP 价值页：列权益、讲价值。未登录也可直接订阅；登录为可选（跨设备同步） */
        _renderValueModal: function (feature, logged) {
            logged = (logged === undefined) ? _loggedIn() : logged;
            var benefits = [_t('vipB1'), _t('vipB2'), _t('vipB3'), _t('vipB4'), _t('vipB6'), _t('vipB7')]
                .filter(function (x) { return !!x; });
            var sub = logged ? _t('vipValueSub') : _t('vipValueSubGuest');
            if (!sub) sub = _t('vipValueSub');
            api._renderModal({
                icon: '👑',
                title: _t('vipTitle'),
                subtitle: sub,
                feature: feature || '',
                benefits: benefits,
                primaryLabel: logged ? _t('vipOpenNow') : _t('vipSubscribeBtn'),
                onPrimary: function () { api._proceedToPurchase(feature); },
                showInvite: true,
                // 未登录时额外给「登录 / 注册」按钮（**可选**，用于把已购权益同步到账号）
                showLogin: !logged,
                loginFeature: feature
            });
        },

        /** 开通成功后的「欢迎 / 祝贺」页：确认会员身份，并重放被拦截的操作 */
        showActivated: function () {
            api._pendingFeature = null;
            var benefits = [_t('vipB1'), _t('vipB2'), _t('vipB3'), _t('vipB4'), _t('vipB5'), _t('vipB6'), _t('vipB7')].filter(function (x) { return !!x; });
            var note = '';
            try {
                var exp = api.getVipExpire();
                if (exp) {
                    var d = new Date(exp);
                    if (!isNaN(d.getTime())) note = _t('vipValidUntil').replace('{0}', d.toLocaleDateString());
                }
            } catch (e) { /* ignore */ }
            // App Store 5.1.1(v)：设备级购买（未登录）→ 追加**可选**的「绑定账号」入口，
            // 说明绑定后可跨设备使用，但不作为继续使用的前提。
            var deviceLevel = api.isDeviceLevel();
            try {
                api._renderModal({
                    icon: '🎉',
                    title: _t('vipCongratsTitle'),
                    subtitle: deviceLevel
                        ? (_t('vipCongratsSubGuest') || _t('vipCongratsSub'))
                        : _t('vipCongratsSub'),
                    benefits: benefits,
                    note: note,
                    primaryLabel: _t('vipStartListening'),
                    onPrimary: function () {
                        var retry = api._pendingRetry;
                        api._pendingRetry = null;
                        if (typeof retry === 'function') { try { retry(); } catch (e) { /* ignore */ } }
                    },
                    // 设备级购买：给「登录 / 注册以跨设备同步」的次要按钮（可随时跳过）
                    showLogin: deviceLevel,
                    loginLabel: _t('vipBindAccount'),
                    loginFeature: null,
                    onLogin: function () {
                        // 登录成功后自动把设备权益迁移到账号
                        var tm = setInterval(function () {
                            if (!_loggedIn()) return;
                            clearInterval(tm);
                            api.bindDeviceEntitlement().then(function (res) {
                                if (res && res.ok && typeof global.showToast === 'function') {
                                    global.showToast(_t('vipBindSuccess'));
                                }
                            });
                        }, 800);
                        setTimeout(function () { clearInterval(tm); }, 3 * 60 * 1000);
                    },
                    showInvite: false,
                    showLater: false      // 祝贺页：只保留「开始畅听」，不给「以后再说」
                });
            } catch (e) {
                if (typeof global.showToast === 'function') global.showToast(_t('vipCongratsTitle'));
            }
        },

        /** 关闭当前 VIP 弹窗（keepRetry=true 时保留被拦截操作的续跑回调） */
        _closeModal: function (keepRetry) {
            if (typeof api._activeClose === 'function') {
                try { api._activeClose(!!keepRetry); } catch (e) { /* ignore */ }
            }
        },

        /** 登录兜底探测：登录前置期间每 3s 检查一次，登录成功即续接付费（最多约 3 分钟） */
        _startLoginWatcher: function () {
            if (api._loginWatch) return;
            var tries = 0;
            api._loginWatch = setInterval(function () {
                tries++;
                if (api._pendingFeature === null) {           // 意图已放弃（如点了「跳过」）
                    clearInterval(api._loginWatch); api._loginWatch = null;
                } else if (_loggedIn()) {                     // 登录成功 → 先刷新权益再续接付费
                    var f = api._pendingFeature;
                    api._pendingFeature = null;
                    clearInterval(api._loginWatch); api._loginWatch = null;
                    // 同上：refresh 完成后再判断，避免会员被误弹购买页
                    api.refresh().then(function () {
                        setTimeout(function () { api._proceedToPurchase(f); }, 100);
                    }, function () {
                        setTimeout(function () { api._proceedToPurchase(f); }, 100);
                    });
                } else if (tries > 60) {                      // 超时放弃
                    clearInterval(api._loginWatch); api._loginWatch = null;
                }
            }, 3000);
        },

        _renderModal: function (opts) {
            // 兼容旧签名 _renderModal(title, msg, okText)
            if (typeof opts === 'string') {
                opts = { title: arguments[0], subtitle: arguments[1], primaryLabel: arguments[2] };
            }
            opts = opts || {};
            var title = opts.title || _t('vipRequired');
            var okText = opts.primaryLabel || _t('buyVip');
            var msg = opts.subtitle || '';
            if (opts.feature) {
                msg = _t('vipFeatureLocked').replace('{0}', _trFeature(opts.feature)) + (msg ? '　' + msg : '');
            }
            api._closeModal(true);   // 撤掉可能已存在的旧弹窗（保留续跑回调）
            var old = document.getElementById('br-vip-modal');
            if (old) old.remove();

            var wrap = document.createElement('div');
            wrap.id = 'br-vip-modal';
            wrap.setAttribute('role', 'dialog');
            wrap.setAttribute('aria-modal', 'true');
            wrap.setAttribute('aria-label', title || 'VIP');
            wrap.tabIndex = -1;
            wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;'
                + 'align-items:center;justify-content:center;background:rgba(0,0,0,.45);'
                + 'backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);';

            var box = document.createElement('div');
            box.style.cssText = 'width:86%;max-width:340px;background:var(--modal-bg, rgba(255,255,255,.82));'
                + 'border:1px solid var(--modal-border, rgba(0,0,0,.08));border-radius:16px;'
                + 'padding:22px 20px 16px;text-align:center;font-family:-apple-system,'
                + 'system-ui,"PingFang SC",sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.25);'
                + 'backdrop-filter:blur(30px) saturate(180%);-webkit-backdrop-filter:blur(30px) saturate(180%);';

            var h = document.createElement('div');
            h.textContent = (opts.icon || '🔒') + ' ' + title;
            h.style.cssText = 'font-size:var(--font-base);font-weight:600;color:#111;margin-bottom:10px;';

            var p = document.createElement('div');
            p.textContent = msg;
            p.style.cssText = 'font-size:var(--font-md);line-height:1.6;color:#555;margin-bottom:14px;';

            // 权益清单（用 VIP 价值吸引升级）
            var benefitsBox = null;
            if (opts.benefits && opts.benefits.length) {
                benefitsBox = document.createElement('div');
                benefitsBox.style.cssText = 'text-align:left;margin:0 2px 14px;padding:12px 14px;'
                    + 'background:rgba(0,122,255,.06);border-radius:12px;';
                opts.benefits.forEach(function (b) {
                    var row = document.createElement('div');
                    row.textContent = '✓ ' + b;
                    row.style.cssText = 'font-size:var(--font-md);line-height:1.9;color:#333;';
                    benefitsBox.appendChild(row);
                });
            }

            // 附加说明（如「有效期至 …」）
            var noteEl = document.createElement('div');
            noteEl.textContent = opts.note || '';
            noteEl.style.cssText = 'font-size:var(--font-xs);color:#999;margin-bottom:12px;';

            // 邀请码赠送区：低权重、折叠展示；仅为官方免费赠送（活动奖励/客服赠予），非“内购替代解锁路径”（App Store 3.1.1 风险规避）。
            var inviteArea = document.createElement('div');
            inviteArea.id = 'br-vip-invite-area';
            inviteArea.style.cssText = 'display:none;margin-top:12px;';

            // 来源说明：中性表述，明确「官方免费发放、无需付费」（非站外售卖凭证）
            var inviteNote = document.createElement('div');
            inviteNote.textContent = _t('mineInviteSourceNote')
                || '邀请码由官方免费发放（活动奖励或客服赠予），无需付费。';
            inviteNote.style.cssText = 'font-size:var(--font-xs);color:#999;line-height:1.5;margin-bottom:8px;';

            var input = document.createElement('input');
            input.id = 'br-vip-code';
            input.type = 'text';
            input.placeholder = _t('vipCodePlaceholder');
            input.maxLength = 32;
            input.style.cssText = 'width:100%;box-sizing:border-box;padding:11px 12px;'
                + 'border:1px solid var(--gray-300);border-radius:10px;font-size:var(--font-15);margin-bottom:8px;'
                + 'outline:none;text-align:center;letter-spacing:1px;';

            var status = document.createElement('div');
            status.style.cssText = 'font-size:var(--font-xs);color:#e4393c;min-height:16px;margin-bottom:8px;';

            var _prevFocus = document.activeElement;
            function _focusable() {
                return Array.prototype.slice.call(
                    box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
                ).filter(function (el) {
                    // 折叠区（display:none）内的元素不可聚焦，需排除，否则 Tab 焦点会跳进隐藏区
                    return !el.disabled
                        && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0);
                });
            }
            function closeModal(keepRetry) {
                if (!keepRetry) api._pendingRetry = null;
                api._activeClose = null;
                document.removeEventListener('keydown', _onKey);
                if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
                if (_prevFocus && typeof _prevFocus.focus === 'function') { try { _prevFocus.focus(); } catch (e) {} }
            }
            // 键盘可达性：Esc 关闭 + Tab/Shift+Tab 在弹窗内循环（焦点陷阱，原则12/无障碍）
            function _onKey(ev) {
                if (ev.key === 'Escape') { ev.preventDefault(); closeModal(); return; }
                if (ev.key === 'Tab') {
                    var f = _focusable();
                    var list = f.length ? f : [wrap];
                    var first = list[0], last = list[list.length - 1];
                    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
                    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
                }
            }
            document.addEventListener('keydown', _onKey);
            api._activeClose = closeModal;

            var btn = document.createElement('button');
            btn.textContent = okText;
            btn.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
                + 'background:var(--ios-blue);color:#fff;font-size:var(--font-15);font-weight:600;cursor:pointer;';
            btn.onclick = function () {
                if (typeof opts.onPrimary === 'function') {
                    closeModal(true);   // 保留续跑回调，交给 onPrimary 处理
                    try { opts.onPrimary(); } catch (e) { /* ignore */ }
                } else {
                    closeModal();
                }
            };

            var redeem = document.createElement('button');
            redeem.textContent = _t('mineInviteRedeem') || '兑换';
            redeem.style.cssText = 'width:100%;padding:11px 0;margin-top:8px;border:1px solid var(--ios-blue);'
                + 'border-radius:10px;background:#fff;color:var(--ios-blue);font-size:var(--font-15);font-weight:600;cursor:pointer;';
            redeem.onclick = function () {
                // 运行期二次校验：弹窗打开后权益可能已被刷新（5 分钟轮询 / 登录后刷新）
                if (!api.isInviteEligible()) {
                    status.textContent = api.inviteBlockMessage();
                    return;
                }
                var code = (input.value || '').trim();
                if (!code) { status.textContent = _t('vipRedeemNeedCode'); return; }
                redeem.disabled = true; redeem.textContent = _t('vipRedeeming');
                status.textContent = '';
                api.redeemInviteCode(code).then(function (res) {
                    if (res.ok) {
                        closeModal(true);   // 保留 _pendingRetry，交给祝贺页「开始畅听」续跑
                        if (typeof api.showActivated === 'function') {
                            try { api.showActivated(); } catch (e) { /* ignore */ }
                        } else if (typeof global.showToast === 'function') {
                            global.showToast(_t('vipActivated'));
                        }
                    } else {
                        status.textContent = res.message || _t('vipRedeemFail');
                        redeem.disabled = false; redeem.textContent = _t('mineInviteRedeem');
                    }
                });
            };

            var later = document.createElement('button');
            later.type = 'button';
            later.textContent = _t('maybeLater');
            later.style.cssText = 'margin-top:12px;display:block;width:100%;box-sizing:border-box;border:0;background:transparent;'
                + 'appearance:none;-webkit-appearance:none;font-family:inherit;font-weight:400;font-size:var(--font-sm);'
                + 'color:#999;cursor:pointer;text-align:center;line-height:1.4;';
            later.onclick = function () { closeModal(); };

            // 可选「登录 / 注册」按钮：未登录场景下给「换个身份」的出口，
            // 购买成功后则作为「绑定账号以跨设备同步」的可选入口（5.1.1(v)）
            var loginBtn = null;
            if (opts.showLogin !== false) {
                loginBtn = document.createElement('button');
                loginBtn.type = 'button';
                loginBtn.textContent = opts.loginLabel || _t('vipLoginBtn') || _t('mineAccountLoginBtn') || '登录 / 注册';
                loginBtn.style.cssText = 'width:100%;padding:11px 0;margin-top:8px;'
                    + 'border:1px solid var(--ios-blue);border-radius:10px;background:transparent;'
                    + 'color:var(--ios-blue);font-size:var(--font-15);font-weight:600;cursor:pointer;';
                loginBtn.onclick = function () {
                    if (opts.onLogin) { try { opts.onLogin(); } catch (e) { /* ignore */ } }
                    if (opts.loginFeature !== undefined) {
                        api._pendingFeature = (opts.loginFeature == null ? '' : String(opts.loginFeature));
                    }
                    api._closeModal(true);        // 保留 _pendingRetry 与续跑通道
                    if (typeof global.showLogin === 'function') global.showLogin();
                    // 只有「为购买而登录」才需要续跑购买；绑定账号场景不重新弹支付
                    if (!opts.onLogin) api._startLoginWatcher();
                };
            }

            // 邀请码入口：低权重文字链（默认折叠），置于弹窗最末，绝不与「开通会员」并列
            var inviteLink = document.createElement('button');
            inviteLink.type = 'button';
            inviteLink.id = 'br-vip-invite-link';
            inviteLink.textContent = _t('vipInviteLink') || '已有邀请码？点此兑换';
            inviteLink.style.cssText = 'margin-top:10px;display:block;width:100%;box-sizing:border-box;border:0;'
                + 'background:transparent;appearance:none;-webkit-appearance:none;font-family:inherit;font-weight:400;'
                + 'font-size:var(--font-xs);color:#8a8a8f;cursor:pointer;text-align:center;line-height:1.4;';
            inviteLink.onclick = function () {
                inviteArea.style.display = 'block';
                inviteLink.style.display = 'none';
                try { input.focus(); } catch (e) { /* ignore */ }
            };

            // 邀请码窗口限制：仅在会员到期前 N 日内可用（付费订阅不受此限制）
            var _blockMsg = api.inviteBlockMessage();
            if (_blockMsg) {
                // 窗口外：入口降级为灰色说明文字，不可点击、不展开
                inviteLink.disabled = true;
                inviteLink.style.cursor = 'default';
                inviteLink.style.color = '#c0c0c6';
                inviteLink.textContent = _blockMsg;
                input.disabled = true;
                input.placeholder = _blockMsg;
                input.style.opacity = '0.6';
                redeem.disabled = true;
                redeem.style.opacity = '0.45';
                redeem.style.cursor = 'not-allowed';
                status.textContent = _blockMsg;
                status.style.color = '#999';
            }

            box.appendChild(h); box.appendChild(p);
            if (benefitsBox) box.appendChild(benefitsBox);
            if (noteEl && noteEl.textContent) box.appendChild(noteEl);
            box.appendChild(btn);
            if (loginBtn) box.appendChild(loginBtn);   // 未登录场景：主按钮之后、邀请码之前给「登录 / 注册」出口
            if (opts.showLater !== false) box.appendChild(later);   // 祝贺页等成功场景不提供「以后再说」
            inviteArea.appendChild(inviteNote);
            inviteArea.appendChild(input); inviteArea.appendChild(status); inviteArea.appendChild(redeem);
            if (opts.showInvite !== false) { box.appendChild(inviteLink); box.appendChild(inviteArea); }
            wrap.appendChild(box);
            wrap.addEventListener('click', function (e) { if (e.target === wrap) closeModal(); });
            document.body.appendChild(wrap);
            setTimeout(function () { var f = _focusable(); if (f.length) { try { f[0].focus(); } catch (e) {} } else { try { wrap.focus(); } catch (e) {} } }, 50);
        }
    };

    function _t(key) {
        try {
            if (typeof global.t === 'function') return global.t(key);
            if (typeof global._t === 'function') return global._t(key);
        } catch (e) { /* ignore */ }
        return '';
    }

    // 门控拦截点传入的 feature 名是中文常量，必须翻译后再拼进文案，
    // 否则英文界面会直接漏出中文（如「浮动播放页为 VIP 会员功能。」）
    var _FEATURE_KEYS = {
        '查看更多电台': 'vipFeatMoreStations',
        'AI 智能搜索': 'vipFeatAiSearch',
        '浮动播放页': 'vipFeatFloatPlayer',
        '音量稳定': 'vipFeatVolStab',
        '主题颜色': 'vipFeatThemeColor'
    };
    function _trFeature(feature) {
        if (!feature) return '';
        var k = _FEATURE_KEYS[feature];
        if (k) {
            var s = _t(k);
            if (s) return s;
        }
        return feature;
    }

    /** 当前是否已登录（优先问 user-auth.js，其次用本地权益状态兜底） */
    function _loggedIn() {
        try {
            if (typeof global.isLoggedIn === 'function') return !!global.isLoggedIn();
        } catch (e) { /* ignore */ }
        return !!state.loggedIn;
    }

    // ============ 初始化 ============
    state.platform = api._detectPlatform();

    var cached = api._loadCache();
    if (cached) {
        // 缓存恢复时同步检查真实登录态（token 在 localStorage，不依赖缓存）
        var _cachedLoggedIn = !!cached.logged_in
            && typeof global.isLoggedIn === 'function'
            && global.isLoggedIn();
        // 设备级权益（匿名购买）在未登录时依然有效；账号级权益必须有登录态
        state.deviceLevel = !!cached.deviceLevel && !_cachedLoggedIn;
        state.vip = !!cached.vip && (_cachedLoggedIn || state.deviceLevel);
        state.enforced = !!cached.enforced;
        state.loggedIn = _cachedLoggedIn;
        state.freeLimits = cached.freeLimits || DEFAULTS;
        state.expire = (state.vip) ? (cached.expire || null) : null;
        state.vipSource = (state.vip) ? (cached.vipSource || null) : null;
        state.vipPermanent = (state.vip) ? !!cached.vipPermanent : false;
        if (cached.invite && cached.invite.eligible !== undefined) state.invite = cached.invite;
        state.ts = cached.ts || 0;
        // 缓存恢复完成后再通知（在 api.refresh() 之前）：先按缓存值渲染，避免默认态闪一下「未锁」
        _notifyChanged();
    }

    api.refresh().then(function () {
        // ⚠️ 兜底广播：refresh() 失败时 _apply() 不会执行、无人通知，依赖方（主题色锁标等）
        //    在「无缓存 + 接口不可用」时就会永远停在初始态 —— 这正是本轮修的「锁标不出现」。
        //    成功时 _apply 已广播过，键相同则为空操作。
        _notifyChanged();
    });

    // 登录后/登出后由业务代码调用 Entitlement.refresh()
    global.addEventListener('br:auth-changed', function () {
        var wasDeviceLevel = !!state.deviceLevel;
        api.refresh().then(function () {
            // 登录成功且此前是设备级权益 → 自动把权益绑定到账号（跨设备同步）
            if (wasDeviceLevel && _loggedIn()) {
                api.bindDeviceEntitlement().then(function (res) {
                    if (res && res.ok && typeof global.showToast === 'function' && (res.migrated || []).length) {
                        global.showToast(_t('vipBindSuccess'));
                    }
                });
            }
        });
        // 登录前置续跑：用户是为「开通 VIP」而登录，登录成功后自动进入付费流程。
        // ★ 必须先等 refresh() 落地再判断会员（2026-11-24 修）：
        //   refresh 是异步的，登录瞬间 state.vip 还是登录前的旧值（false），
        //   此时直接调 _proceedToPurchase 会对着刚登录的**永久会员**弹购买页。
        if (api._pendingFeature !== null && _loggedIn()) {
            var f = api._pendingFeature;
            api._pendingFeature = null;
            if (api._loginWatch) { clearInterval(api._loginWatch); api._loginWatch = null; }
            api.refresh().then(function () {
                setTimeout(function () { api._proceedToPurchase(f); }, 100);
            }, function () {
                setTimeout(function () { api._proceedToPurchase(f); }, 100);
            });
        }
    });

    // 用户放弃登录（点「跳过」）→ 一并放弃购买意图，避免日后登录时莫名自动弹出支付
    (function () {
        var _origDismiss = global.dismissAuth;
        global.dismissAuth = function () {
            api._pendingFeature = null;
            if (api._loginWatch) { clearInterval(api._loginWatch); api._loginWatch = null; }
            if (typeof _origDismiss === 'function') return _origDismiss.apply(this, arguments);
        };
    })();

    setInterval(function () { api.refresh(); }, REFRESH_MS);

    global.Entitlement = api;

    // 供「我的」页邀请码卡片调用：读取输入框并兑换，结果用 toast 提示
    global.mineRedeemInvite = function () {
        var input = document.getElementById('mineInviteInput');
        var btn = document.getElementById('mineInviteBtn');
        var status = document.getElementById('mineInviteStatus');
        if (!input || !btn) return;
        // 邀请码窗口限制（服务端权威判定；付费订阅不受限）
        if (!api.isInviteEligible()) {
            if (status) { status.style.color = '#999'; status.textContent = api.inviteBlockMessage(); }
            return;
        }
        var code = (input.value || '').trim();
        if (!code) { if (status) status.textContent = _t('vipRedeemNeedCode'); return; }
        btn.disabled = true; btn.textContent = _t('vipRedeeming');
        if (status) status.textContent = '';
        api.redeemInviteCode(code).then(function (res) {
            if (res && res.ok) {
                if (typeof global.showToast === 'function') global.showToast(global.brT ? global.brT('toastVipActivated', '已开通 VIP 🎉') : '已开通 VIP 🎉');
                input.value = '';
                api.refresh();   // 刷新会员状态
                var _m = document.getElementById('brInviteModal'); if (_m) _m.style.display = 'none';
                if (typeof global.refreshMinePage === 'function') global.refreshMinePage();
            } else {
                if (status) status.textContent = (res && res.message) || _t('vipRedeemFail');
            }
            btn.disabled = false; btn.textContent = _t('mineInviteRedeem');
        });
    };
})(window);
