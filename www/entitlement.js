/**
 * 寰宇听风 · 会员权益门控（方案 A 全平台门控）
 *
 * 策略：
 *   - 所有平台（iOS + Android + Web）：完整门控（搜索/分类深度、收藏云同步、AI 需 VIP）
 *   - 权益严格绑定「账号」：VIP 仅登录账号享有；游客态（未登录）一律按非会员处理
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
        freeLimits: DEFAULTS,
        loaded: false,
        expire: null,   // VIP 过期时间（ms 时间戳），无则 null
        // 邀请码可用资格（服务端权威判定：仅会员到期前 N 日内可用）
        // 付费订阅（Apple IAP / 微信）不受此限制，任何时间都能买。
        invite: { eligible: true, reason: 'ok', message: '', windowDays: 3, daysLeft: null },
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
        /** 会员过期时间（ms 时间戳），未设置/非会员返回 null */
        getVipExpire: function () { return state.expire || null; },
        /** 剩余天数（向上取整；已过期为负数；无过期信息返回 null） */
        getVipRemainingDays: function () {
            if (!state.expire) return null;
            return Math.ceil((state.expire - Date.now()) / 86400000);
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
                    loggedIn: state.loggedIn, freeLimits: state.freeLimits, expire: state.expire,
                    invite: state.invite,
                    ts: Date.now()
                }));
            } catch (e) { /* ignore */ }
        },

        _apply: function (data) {
            if (!data) return;
            state.loggedIn = !!data.logged_in;
            // VIP 权益严格绑定登录账号：未登录（游客态）强制清空，杜绝残留
            state.vip = !!data.vip && state.loggedIn;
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
            h.textContent = '🔒 ' + title;
            h.style.cssText = 'font-size:var(--font-17);font-weight:600;color:#111;margin-bottom:10px;';

            var p = document.createElement('div');
            p.textContent = msg;
            p.style.cssText = 'font-size:var(--font-md);line-height:1.6;color:#555;margin-bottom:14px;';

            // 邀请码兑换区
            var input = document.createElement('input');
            input.id = 'br-vip-code';
            input.type = 'text';
            input.placeholder = '输入邀请码';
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
                ).filter(function (el) { return !el.disabled; });
            }
            function closeModal() {
                api._pendingRetry = null;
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

            var btn = document.createElement('button');
            btn.textContent = okText;
            btn.style.cssText = 'width:100%;padding:12px 0;border:0;border-radius:10px;'
                + 'background:var(--ios-blue);color:#fff;font-size:var(--font-15);font-weight:600;cursor:pointer;';
            btn.onclick = function () { closeModal(); };

            var redeem = document.createElement('button');
            redeem.textContent = '用邀请码兑换 VIP';
            redeem.style.cssText = 'width:100%;padding:11px 0;margin-top:10px;border:1px solid var(--ios-blue);'
                + 'border-radius:10px;background:#fff;color:var(--ios-blue);font-size:var(--font-15);font-weight:600;cursor:pointer;';
            redeem.onclick = function () {
                // 运行期二次校验：弹窗打开后权益可能已被刷新（5 分钟轮询 / 登录后刷新）
                if (!api.isInviteEligible()) {
                    status.textContent = api.inviteBlockMessage();
                    return;
                }
                var code = (input.value || '').trim();
                if (!code) { status.textContent = '请输入邀请码'; return; }
                redeem.disabled = true; redeem.textContent = '兑换中…';
                status.textContent = '';
                api.redeemInviteCode(code).then(function (res) {
                    if (res.ok) {
                        var retry = api._pendingRetry;   // 先捕获，再关闭
                        api._pendingRetry = null;
                        closeModal();
                        if (typeof global.showToast === 'function') global.showToast(global.brT ? global.brT('toastVipActivated', '已开通 VIP 🎉') : '已开通 VIP 🎉');
                        if (typeof retry === 'function') retry();
                    } else {
                        status.textContent = res.message || '兑换失败';
                        redeem.disabled = false; redeem.textContent = '用邀请码兑换 VIP';
                    }
                });
            };

            var later = document.createElement('button');
            later.type = 'button';
            later.textContent = '以后再说';
            later.style.cssText = 'margin-top:12px;display:block;width:100%;box-sizing:border-box;border:0;background:transparent;'
                + 'appearance:none;-webkit-appearance:none;font-family:inherit;font-weight:400;font-size:var(--font-sm);'
                + 'color:#999;cursor:pointer;text-align:center;line-height:1.4;';
            later.onclick = function () { closeModal(); };

            // 邀请码窗口限制：仅在会员到期前 N 日内可用（付费订阅不受此限制）
            var _blockMsg = api.inviteBlockMessage();
            if (_blockMsg) {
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
            box.appendChild(input); box.appendChild(status);
            box.appendChild(btn); box.appendChild(redeem); box.appendChild(later);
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

    // ============ 初始化 ============
    state.platform = api._detectPlatform();

    var cached = api._loadCache();
    if (cached) {
        // 缓存恢复时同步检查真实登录态（token 在 localStorage，不依赖缓存）
        var _cachedLoggedIn = !!cached.logged_in
            && typeof global.isLoggedIn === 'function'
            && global.isLoggedIn();
        state.vip = !!cached.vip && _cachedLoggedIn;
        state.enforced = !!cached.enforced;
        state.loggedIn = _cachedLoggedIn;
        state.freeLimits = cached.freeLimits || DEFAULTS;
        state.expire = (state.vip) ? (cached.expire || null) : null;
        if (cached.invite && cached.invite.eligible !== undefined) state.invite = cached.invite;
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
        // 邀请码窗口限制（服务端权威判定；付费订阅不受限）
        if (!api.isInviteEligible()) {
            if (status) { status.style.color = '#999'; status.textContent = api.inviteBlockMessage(); }
            return;
        }
        var code = (input.value || '').trim();
        if (!code) { if (status) status.textContent = '请输入邀请码'; return; }
        btn.disabled = true; btn.textContent = '兑换中…';
        if (status) status.textContent = '';
        api.redeemInviteCode(code).then(function (res) {
            if (res && res.ok) {
                if (typeof global.showToast === 'function') global.showToast(global.brT ? global.brT('toastVipActivated', '已开通 VIP 🎉') : '已开通 VIP 🎉');
                input.value = '';
                api.refresh();   // 刷新会员状态
                var _m = document.getElementById('brInviteModal'); if (_m) _m.style.display = 'none';
                if (typeof global.refreshMinePage === 'function') global.refreshMinePage();
            } else {
                if (status) status.textContent = (res && res.message) || '兑换失败';
            }
            btn.disabled = false; btn.textContent = '兑换';
        });
    };
})(window);
