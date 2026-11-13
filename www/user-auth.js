/**
 * BR User Auth v3.7.1 — 用户登录模块
 * 功能：登录弹窗UI（首次自动弹出）、token管理、收听上报、设备UUID匿名识别
 * v3.7.1: 收藏同步防线——空本地 upload 守卫（云端回灌）+ 新设备首次同步云端权威覆盖（first 模式）
 */
(function() {
    'use strict';

    var overlay = null;
    var TOKEN_KEY = 'brUserToken';
    var USER_KEY = 'brUserInfo';
    var SKIP_KEY = 'brLoginSkipped';
    var FLAG_KEY = 'brFirstVisit';
    var FIRST_SYNC_KEY = 'brFirstSyncDone';
    var _autoSyncInterval = null;
    var AUTO_SYNC_MS = 15 * 60 * 1000; // 15 分钟
    var LOGIN_HISTORY_KEY = 'brLoginHistory'; // 登录历史
    var DEVICE_ID_KEY = 'br_device_id'; // 设备标识（与 index.html 内联脚本一致）
    var LOCAL_HISTORY_KEY = 'brListeningHistory'; // 本地历史回退
    var LOCAL_HISTORY_MAX = 200; // 本地历史最大条数
    var LOCAL_LISTEN_TOTAL_KEY = 'brLocalListenTotalSec'; // 匿名用户本地累计收听总秒数
    var LOCAL_LISTEN_SESSIONS_KEY = 'brListenSessions';   // session_id → 已上报秒数（用于去重累加）

    // ============ 设备 UUID ============

    function getOrCreateDeviceId() {
        try {
            var id = localStorage.getItem(DEVICE_ID_KEY);
            if (!id) {
                id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
                    var r = Math.random() * 16 | 0;
                    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
                });
                localStorage.setItem(DEVICE_ID_KEY, id);
                document.cookie = DEVICE_ID_KEY + '=' + id + '; path=/; max-age=' + (365 * 10 * 86400) + '; SameSite=Lax';
            }
            return id;
        } catch(e) { return ''; }
    }
    window.getDeviceId = getOrCreateDeviceId;
    window.getOrCreateDeviceId = getOrCreateDeviceId; // user-behavior.js 埋点依赖此名称（此前缺失导致 device_id 全空）

    // ============ 本地累计收听时长（匿名用户） ============

    /** 读取本地累计收听总秒数 */
    window.getLocalListenTotalSec = function() {
        try {
            var v = localStorage.getItem(LOCAL_LISTEN_TOTAL_KEY);
            return v ? (parseInt(v, 10) || 0) : 0;
        } catch(e) { return 0; }
    };

    /**
     * 累加本地收听时长（按 session 去重，镜像服务端"会话合并"语义）：
     * 同一 session 的自动上报/结束上报都带累计时长，只累加增量，避免重复
     */
    function _addLocalListenSec(record) {
        try {
            var dur = Math.round(record.duration || 0);
            if (dur <= 0) return;
            var total = window.getLocalListenTotalSec();
            var sid = record.session_id;
            if (sid) {
                var sessions = {};
                try { sessions = JSON.parse(localStorage.getItem(LOCAL_LISTEN_SESSIONS_KEY) || '{}'); } catch(e) {}
                var prev = sessions[sid] || 0;
                if (dur > prev) {
                    total += (dur - prev);
                    sessions[sid] = dur;
                    var keys = Object.keys(sessions);
                    if (keys.length > 300) {
                        keys.slice(0, keys.length - 300).forEach(function(k) { delete sessions[k]; });
                    }
                    try { localStorage.setItem(LOCAL_LISTEN_SESSIONS_KEY, JSON.stringify(sessions)); } catch(e) {}
                }
            } else {
                total += dur;
            }
            try { localStorage.setItem(LOCAL_LISTEN_TOTAL_KEY, String(total)); } catch(e) {}
        } catch(e) {}
    }

    // ============ 本地历史回退 ============

    // meta: { url_resolved, favicon, countrycode } —— 匿名本地回退扩展字段，
    // 只落 localStorage（不进 POST body，不改变服务端接口契约），
    // 供「猜你喜欢」在 window.stations 反查不到该电台时直接复用
    function _saveLocalHistory(record, meta) {
        try {
            var history = JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || '[]');
            var now = Date.now();
            var tenMinAgo = now - 10 * 60 * 1000;
            var existing = -1;
            for (var i = 0; i < history.length; i++) {
                if (history[i].station_id === record.station_id && history[i]._t > tenMinAgo) {
                    existing = i;
                    break;
                }
            }
            if (existing >= 0) {
                history[existing].duration = record.duration;
                history[existing]._t = now;
                if (record.name) history[existing].name = record.name;
                if (meta) {
                    if (meta.url_resolved) history[existing].url_resolved = meta.url_resolved;
                    if (meta.favicon) history[existing].favicon = meta.favicon;
                    if (meta.countrycode) history[existing].countrycode = meta.countrycode;
                }
            } else {
                var item = {
                    station_id: record.station_id,
                    duration: record.duration,
                    source: record.source || 'play',
                    name: record.name || '',
                    _t: now
                };
                if (meta) {
                    if (meta.url_resolved) item.url_resolved = meta.url_resolved;
                    if (meta.favicon) item.favicon = meta.favicon;
                    if (meta.countrycode) item.countrycode = meta.countrycode;
                }
                history.unshift(item);
                if (history.length > LOCAL_HISTORY_MAX) history = history.slice(0, LOCAL_HISTORY_MAX);
            }
            localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(history));
        } catch(e) {}
    }

    function _getLocalHistory(limit, offset) {
        try {
            var all = JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || '[]');
            return all.slice(offset || 0, (offset || 0) + (limit || 50));
        } catch(e) { return []; }
    }

    function _mergeHistories(server, local) {
        var seen = {};
        var merged = [];
        server.forEach(function(r) {
            var key = r.station_id || r.stationId || '';
            if (key && !seen[key]) { seen[key] = true; merged.push(r); }
        });
        local.forEach(function(r) {
            var key = r.station_id || '';
            if (key && !seen[key]) { seen[key] = true; merged.push(r); }
        });
        return merged;
    }

    function _fetchDeviceAndLocalHistory(limit, offset) {
        var deviceId = getOrCreateDeviceId();
        var localHistory = _getLocalHistory(limit, offset);

        if (!deviceId) {
            return Promise.resolve({ data: localHistory, count: localHistory.length, source: 'local' });
        }

        // 尝试从服务端获取设备历史
        return fetch(getV2ApiBase() + '/device/history?device_id=' + encodeURIComponent(deviceId) + '&limit=' + limit + '&offset=' + offset)
            .then(function(r) { return r.json(); })
            .then(function(resp) {
                if (resp && resp.data && resp.data.length > 0) {
                    var merged = _mergeHistories(resp.data, localHistory);
                    return { data: merged, count: merged.length, source: 'device' };
                }
                return { data: localHistory, count: localHistory.length, source: 'local' };
            })
            .catch(function() {
                return { data: localHistory, count: localHistory.length, source: 'local' };
            });
    }

    // 清除所有类型的遮罩弹出层（登录/设置/帮助/关于/用户信息/缓存管理等）
    function _removeAllOverlays() {
        var selectors = [
            '.br-auth-overlay',
            '.help-overlay',
            '.br-confirm-overlay',
            '.cache-picker-overlay',
            '.cache-manager-overlay',
            '.cache-manager'
        ];
        selectors.forEach(function(sel) {
            document.querySelectorAll(sel).forEach(function(el) { el.remove(); });
        });
        // 重置 settings.js 内部状态（如果可访问）
        if (typeof window.closeSettings === 'function') window.closeSettings();
        if (typeof window.closeUserProfile === 'function') window.closeUserProfile();
        if (typeof window.closeHelpPanel === 'function') window.closeHelpPanel();
        if (typeof window.closeAboutPanel === 'function') window.closeAboutPanel();
    }

    /**
     * 撤掉 z-index 高于/等于登录层的业务弹窗。
     *
     * 背景（2026-11-13，Duo 登录页点击失效排查）：VIP/IAP/微信支付/分享四个弹窗
     * 均为 position:fixed;inset:0;z-index:99999，而登录层只有 30000。只要它们中的
     * 任意一个在登录页出现时仍在 DOM 里，就会整屏压住登录卡并吞掉所有点击 ——
     * 表现为「卡片看得见，按钮点不动」。_removeAllOverlays() 的类名清单不含这四者，
     * 所以必须在 showLogin() 里单独收口。
     *
     * VIP 弹窗优先走自身关闭通道：_closeModal 会同时解绑 keydown 焦点陷阱，
     * 并清掉 _pendingRetry；其余三个没有对外关闭函数，按 id 摘除节点即可
     * （其残留 keydown 回调对已脱离文档的节点是安全空操作）。
     */
    function _dismissHighZModals() {
        if (document.getElementById('br-vip-modal')) {
            try {
                if (window.Entitlement && typeof window.Entitlement._closeModal === 'function') {
                    window.Entitlement._closeModal(false);
                }
            } catch (e) { /* ignore */ }
        }
        ['br-vip-modal', 'br-iap-modal', 'br-vip-wechat-modal', '_shareOverlay'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        });
    }

    // ============ Token 管理 ============

    function getStoredToken() {
        try { return localStorage.getItem(TOKEN_KEY); } catch(e) { return null; }
    }
    function getUserInfo() {
        try { var raw = localStorage.getItem(USER_KEY); return raw ? JSON.parse(raw) : null; } catch(e) { return null; }
    }
    function storeUserInfo(name, email, token, userId, createdAt, lastLoginAt) {
        var info = { name: name, email: email, token: token, userId: userId };
        if (createdAt) info.createdAt = createdAt;
        if (lastLoginAt) info.lastLoginAt = lastLoginAt;
        try { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(info)); } catch(e) {}
        return info;
    }
    function clearUserInfo() {
        try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch(e) {}
    }

    // 根据登录状态控制主页面可见性
    var _lastAuthState = null;
    function setAuthenticated(isAuth) {
        var next = !!isAuth;
        document.body.classList.toggle('br-authenticated', next);

        // 登录/登出切换时派发 br:auth-changed，让会员状态立即刷新。
        // 此前全项目只 addEventListener 监听、无任何地方派发该事件，导致登录后
        // 只能等 entitlement.js 的 5 分钟定时轮询（REFRESH_MS）才更新会员状态。
        // 监听方注册在 window 上（entitlement.js:316 / iap-apple.js:295），故在 window 派发。
        // P3：登录/跳过收口——偏好为纯收听则进入纯收听页（延迟到登录卡淡出之后）
        if (next && _lastAuthState === false) {
            try {
                if (window.PureListen && window.PureListen.getMode() === 'pure') {
                    setTimeout(function () { if (window.PureListen) window.PureListen.open(); }, 550);
                }
            } catch (e) {}
        }
        if (_lastAuthState !== next) {
            _lastAuthState = next;
            try {
                window.dispatchEvent(new CustomEvent('br:auth-changed', { detail: { authenticated: next } }));
            } catch (e) {
                try {
                    var ev = document.createEvent('Event');
                    ev.initEvent('br:auth-changed', false, false);
                    window.dispatchEvent(ev);
                } catch (e2) { /* ignore */ }
            }
        }
    }

    window.isLoggedIn = function() { var t = getStoredToken(); return t && t.length > 0; };
    window.getAuthToken = getStoredToken;
    window.getUserInfo = getUserInfo;


    // ============ API ============

    function getApiBase() {
        if (window.API_BASE) return window.API_BASE;
        // auth 接口在独立服务（端口 8200），nginx 映射为 /auth/
        return 'https://breezeradio.com.cn';
    }
    function getV2ApiBase() {
        if (window.API_BASE) return window.API_BASE.replace('/api','/api/v2');
        return 'https://breezeradio.com.cn/api/v2';
    }

    function authPost(endpoint, data) {
        return fetch(getApiBase() + endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        }).then(function(r) { return r.json(); });
    }
    function _handleAuthError(r) {
        if (r.status === 401) {
            try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch(e) {}
            if (typeof window.showLogin === 'function') window.showLogin();
        }
    }
    function authPostV2(endpoint, data) {
        var token = getStoredToken();
        return fetch(getV2ApiBase() + endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': token ? 'Bearer ' + token : '' },
            body: JSON.stringify(data)
        }).then(function(r) {
            if (!r.ok) return r.text().then(function(text) {
                _handleAuthError(r);
                try { return JSON.parse(text); } catch(e) { return text; }
            }).then(function(e) { return Promise.reject(e); });
            return r.json().catch(function() { return {}; });
        });
    }
    function authGetV2(endpoint) {
        var token = getStoredToken();
        return fetch(getV2ApiBase() + endpoint, {
            method: 'GET', headers: { 'Authorization': token ? 'Bearer ' + token : '' }
        }).then(function(r) {
            if (!r.ok) { _handleAuthError(r); return r.json().then(function(e) { return Promise.reject(e); }); }
            return r.json();
        });
    }
    /** 匿名 POST（无需登录，用于匿名收听上报） */
    function anonPostV2(endpoint, data) {
        return fetch(getV2ApiBase() + endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        }).then(function(r) {
            if (!r.ok) return r.text().then(function(text) {
                try { return JSON.parse(text); } catch(e) { return text; }
            }).then(function(e) { return Promise.reject(e); });
            return r.json().catch(function() { return {}; });
        });
    }

    function doLogin(name, email) {
        // 带上客户端平台（ios/android/web）：服务端据此决定是否发放 7 天免费 VIP 体验
        //（iOS 走 App Store IAP trial，避免 3.1.1；Android/Web 才发后端试用）。
        var plat = 'web';
        try {
            if (typeof window.Entitlement && typeof window.Entitlement.platform === 'function') {
                plat = window.Entitlement.platform() || 'web';
            }
        } catch (e) {}
        return authPost('/auth/login', {
            name: name, email: email,
            platform: plat,
            device_id: 'web-' + (navigator.userAgent || '').substring(0, 60)
        });
    }

    /**
     * 读取本地收藏并去重（可同步列表；上传/守卫逻辑复用同一去重规则）
     * @returns {Array}
     */
    function readDedupedLocalFavorites() {
        var favs = [];
        try { favs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch(e) {}
        // 按 station_id 去重（同一电台可能被多次添加）
        var seen = {};
        var deduped = [];
        for (var i = 0; i < favs.length; i++) {
            var sid = String(favs[i].id || favs[i].code || favs[i].name || '');
            if (!seen[sid]) {
                seen[sid] = true;
                deduped.push(favs[i]);
            }
        }
        return deduped;
    }

    /**
     * 本地收藏全量上传到云端（全量替换）。
     * @param {boolean} [force] - 传 true 允许空列表覆盖云端（真正清空用），正常流程不传。
     */
    function syncFavoritesToCloud(force) {
        var token = getStoredToken();
        if (!token) return Promise.reject(new Error('未登录'));
        var deduped = readDedupedLocalFavorites();
        var syncData = deduped.map(function(s) {
            return {
                station_id: String(s.id || s.code || s.name || ''),
                name: s.name || '',
                country: s.country || '',
                language: s.language || '',
                url: s.url || ''
            };
        });
        return authPostV2('/me/favorites/sync', { favorites: syncData, force: !!force });
    }

    // 导出 authPostV2 供 station-favorites.js 等模块使用
    window.authPostV2 = authPostV2;
    // 导出云端收藏下载/合并，供 station-favorites.js 在「已登录且有 url-less 收藏」时
    // 用 App 自有后端 /me/favorites（大陆可达、返回完整 s.* 行含 url）回填播放地址，
    // 替代直连 radio-browser（大陆常不可达），让未播放的云收藏也能进播放列表、可耳机换台。
    window.downloadFavoritesFromCloud = downloadFavoritesFromCloud;
    window.mergeFavoritesFromCloud = mergeFavoritesFromCloud;
    // 导出 authGetV2 供 station-manager.js 等模块使用（我的页面 /me/stats 统计等）
    window.authGetV2 = authGetV2;

    /**
     * 从云端下载收藏列表
     * @returns {Promise<Array>} 云端收藏 station 数组
     */
    function downloadFavoritesFromCloud() {
        var token = getStoredToken();
        if (!token) return Promise.reject(new Error('未登录'));
        return fetch(getV2ApiBase() + '/me/favorites', {
            method: 'GET',
            headers: {
                'Authorization': 'Bearer ' + token,
                'Content-Type': 'application/json'
            }
        }).then(function(r) {
            if (!r.ok) { _handleAuthError(r); return r.text().then(function(t) { return Promise.reject(new Error('下载失败: ' + (t || r.status))); }); }
            return r.json();
        }).then(function(resp) {
            return resp && resp.data || [];
        });
    }

    /**
     * 将云端收藏合并到本地（去重），以 station id 或 name 为唯一键
     * @param {Array} serverFavs - 从云端下载的 station 数组
     */
    function mergeFavoritesFromCloud(serverFavs) {
        if (!serverFavs || !serverFavs.length) return 0;
        var localFavs = [];
        try { localFavs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch(e) {}
        // 建立本地索引：id / name / station_uuid 任一命中即视为同一台。
        // 注意服务端 station.id 是整数主键、本地旧收藏 id 是 radio-browser UUID，
        // 两者 key 体系不同，必须靠 name / station_uuid 才能对上，否则旧 url-less 收藏永远不被回填。
        var localIndex = {};
        localFavs.forEach(function(f, idx) {
            [f.id, f.name, f.station_uuid, f.stationuuid].forEach(function(k) {
                if (k) localIndex[String(k)] = idx;
            });
        });
        var added = 0, updated = 0;
        var FILL = ['url', 'url_resolved', 'station_uuid', 'stationuuid', 'favicon', 'countrycode', 'language', 'tags'];
        serverFavs.forEach(function(s) {
            var sKeys = [s.id, s.name, s.station_uuid, s.stationuuid].filter(Boolean);
            var hitIdx = -1;
            for (var i = 0; i < sKeys.length && hitIdx < 0; i++) {
                var ki = localIndex[String(sKeys[i])];
                if (ki !== undefined) hitIdx = ki;
            }
            if (hitIdx >= 0) {
                // 已存在：用服务端完整数据回填空字段（url 等），不覆盖已有有效值。
                // 这会把「只带 name 的云收藏」补全为可播放对象，使其进入播放列表。
                var lf = localFavs[hitIdx];
                var changed = false;
                FILL.forEach(function(k) {
                    if (s[k] != null && s[k] !== '' && (lf[k] == null || lf[k] === '')) {
                        lf[k] = s[k]; changed = true;
                    }
                });
                if (changed) {
                    updated++;
                    // 同一 name 可能命中多个本地项，更新后刷新索引避免重复匹配
                    [s.id, s.name, s.station_uuid, s.stationuuid].forEach(function(k) {
                        if (k) localIndex[String(k)] = hitIdx;
                    });
                }
            } else {
                localFavs.push(s);
                var newIdx = localFavs.length - 1;
                sKeys.forEach(function(k) { localIndex[String(k)] = newIdx; });
                added++;
            }
        });
        if (added > 0 || updated > 0) {
            localStorage.setItem('radioFavorites', JSON.stringify(localFavs));
            // 同步到全局 favorites 变量（station-manager.js 模块级变量）
            // P2：统一经 BRState 收口，favorites 原地调和（不换数组引用，灭引用断裂）
            try {
                if (window.BRState) window.BRState.setFavorites(localFavs);
            } catch(e) {}
            // 通知刷新 UI
            if (window.eventBus) {
                window.eventBus.emit('favorites-synced', { count: added + updated });
            }
        }
        return added;
    }

    /** 用云端收藏覆盖本地（首次同步 / 空本地回灌云端），同步内存 favorites 与 UI */
    function applyFavoritesToLocal(serverFavs) {
        var list = serverFavs || [];
        try { localStorage.setItem('radioFavorites', JSON.stringify(list)); } catch(e) {}
        // P2：统一经 BRState 收口，favorites 原地调和（不换数组引用，灭引用断裂）
        try {
            if (window.BRState) window.BRState.setFavorites(list);
        } catch(e) {}
        if (window.eventBus) {
            window.eventBus.emit('favorites-synced', { count: list.length, replaced: true });
        }
    }

    /**
     * 该账号是否已在本设备完成过首次同步。
     * 标记按账号 email 记录；历史版本值为 '1'（登出时会清除该 key，故 '1' 可视为本设备已同步过）。
     */
    function isFirstSyncDoneForAccount(email) {
        try {
            var v = localStorage.getItem(FIRST_SYNC_KEY);
            if (!v) return false;
            if (v === '1') return true;
            return v.toLowerCase() === String(email || '').toLowerCase();
        } catch(e) { return false; }
    }
    function markFirstSyncDoneForAccount(email) {
        try { localStorage.setItem(FIRST_SYNC_KEY, String(email || '1').toLowerCase()); } catch(e) {}
    }

    /**
     * 同步收藏夹
     * @param {string} mode
     *   - 'upload': 本地覆盖云端（含空列表守卫：本地为空且云端非空时，改为云端回灌本地，绝不误清云端）
     *   - 'first' : 新设备/新账号首次同步 —— 云端权威：下载云端覆盖本地；云端为空才允许把本地推上云端
     *   - 'both'  : 下载→合并→上传合并结果（手动双向同步，兼容设置/我的页面 UI）
     *   - 'download': 兼容保留（与 'both' 行为一致，历史如此）
     * @returns {Promise<{uploaded: number, downloaded: number, merged: number}>}
     */
    window.syncFavorites = function(mode) {
        mode = mode || 'upload';
        var token = getStoredToken();
        if (!token) return Promise.reject(new Error('未登录'));
        var info = getUserInfo();
        var email = (info && info.email) || '';

        var result = { uploaded: 0, downloaded: 0, merged: 0 };

        // ---- 'first'：新设备/新账号首次同步，云端为权威，下载覆盖本地 ----
        if (mode === 'first') {
            console.log('[sync] first mode: 云端权威，下载覆盖本地');
            return downloadFavoritesFromCloud().then(function(serverFavs) {
                var cloudList = serverFavs || [];
                result.downloaded = cloudList.length;
                if (cloudList.length > 0) {
                    // 云端非空 → 本地 ← 云端（覆盖）。本地已与云端一致，无需再上传。
                    applyFavoritesToLocal(cloudList);
                    markFirstSyncDoneForAccount(email);
                    return result;
                }
                // 云端为空 → 保留本地收藏；本地非空则将本地推给云端（本地也为空则两端一致，安全）
                markFirstSyncDoneForAccount(email);
                if (readDedupedLocalFavorites().length > 0) {
                    return syncFavoritesToCloud().then(function(resp) {
                        result.uploaded = (resp && resp.synced_count) || 0;
                        return result;
                    });
                }
                return result;
            }).catch(function(e) {
                console.warn('[sync] first sync failed:', e);
                return Promise.reject(e);
            });
        }

        // ---- 'upload'：本地覆盖云端（自动同步/登出前），带空列表守卫 ----
        if (mode === 'upload') {
            if (readDedupedLocalFavorites().length > 0) {
                // 后续同步：本地覆盖云端（全量替换）
                console.log('[sync] upload mode, starting...');
                return syncFavoritesToCloud().then(function(resp) {
                    console.log('[sync] upload response:', resp);
                    result.uploaded = (resp && resp.synced_count) || 0;
                    // 上传后从云端拉回完整 station 数据（s.* 含 url），回填本地收藏的播放地址。
                    // 否则「本地 url-less 旧收藏」只上传不下载，永远拿不到服务端可播放地址，
                    // 进不了播放列表、耳机/蓝牙换台切不到（只有已播放过、有 url 的台能切）。
                    // 仅当本地确有缺 url 的收藏时才回拉，避免每次自动同步都额外请求。
                    var _local = readDedupedLocalFavorites();
                    var _hasUrlLess = _local.some(function(f) { return !(f.url || f.url_resolved); });
                    if (!_hasUrlLess) return result;
                    return downloadFavoritesFromCloud().then(function(serverFavs) {
                        result.merged = mergeFavoritesFromCloud(serverFavs) || 0;
                        return result;
                    }).catch(function() { return result; });
                });
            }
            // 本地收藏为空：先查云端。云端非空 → 云端回灌本地并结束，绝不空传清空云端
            console.log('[sync] upload mode with empty local: guard against wiping cloud');
            return downloadFavoritesFromCloud().then(function(serverFavs) {
                var cloudList = serverFavs || [];
                result.downloaded = cloudList.length;
                if (cloudList.length > 0) {
                    // 云端有收藏而本地为空（本地被误清/重装等）：以云端为准回灌本地
                    applyFavoritesToLocal(cloudList);
                    markFirstSyncDoneForAccount(email);
                    return result; // 云端保持原样
                }
                // 云端也为空：空对空全量同步（服务端仅在云端非空时拒绝空列表，此路径安全）
                return syncFavoritesToCloud().then(function(resp) {
                    result.uploaded = (resp && resp.synced_count) || 0;
                    return result;
                });
            }).catch(function(e) {
                // 网络失败时宁可本次不同步，也绝不用空列表覆盖云端
                console.warn('[sync] empty-local guard download failed, abort upload:', e);
                return Promise.reject(e);
            });
        }

        // ---- 'both' / 'download'（手动同步）：下载云端 → 合并到本地 → 上传合并结果 ----
        console.log('[sync] both mode, starting...');
        return downloadFavoritesFromCloud().then(function(serverFavs) {
            console.log('[sync] download response:', serverFavs);
            result.downloaded = (serverFavs && serverFavs.length) || 0;
            result.merged = mergeFavoritesFromCloud(serverFavs) || 0;
            // 上传合并后的本地收藏（全量替换云端）。
            // 合并结果为空时云端必为空（下载为空），服务端放行；若并发使云端变非空则被服务端拒空守卫拦截。
            return syncFavoritesToCloud().then(function(resp) {
                console.log('[sync] upload response:', resp);
                result.uploaded = (resp && resp.synced_count) || 0;
                markFirstSyncDoneForAccount(email);
                return result;
            });
        });
    };

    // 收藏同步完成后顺带同步分组（fav-groups-sync.js）。
    // 分组同步自己走「先推后拉」，失败不会影响收藏结果，也不阻塞调用方。
    (function wrapSyncFavorites() {
        var core = window.syncFavorites;
        if (typeof core !== 'function' || core._fgWrapped) return;
        window.syncFavorites = function (mode) {
            return core(mode).then(function (r) {
                try {
                    if (window.FavGroupsSync && window.FavGroupsSync.sync) {
                        window.FavGroupsSync.sync('auto').catch(function () {});
                    }
                } catch (e) {}
                return r;
            });
        };
        window.syncFavorites._fgWrapped = true;
    })();

    // 收听历史「来源」统一三分：iOS / Android / 网页。
    // 原生容器用 Capacitor.getPlatform() 精确区分 iOS/Android；浏览器（含手机浏览器 PWA）一律算网页。
    function _platformSource() {
        try {
            if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
                var p = String(window.Capacitor.getPlatform()).toLowerCase();
                if (p === 'ios') return 'iOS';
                if (p === 'android') return 'Android';
            }
        } catch (e) { /* ignore */ }
        return 'Web';
    }

    /**
     * 收听历史：记录一条收听记录
     * @param {string} stationId - 电台 ID
     * @param {number} duration - 收听时长（秒）
     * @param {string} [source] - 保留参数（历史上标记 play/auto）；实际入库统一写平台来源
     * @returns {Promise}
     */
    window.recordListeningHistory = function(stationId, duration, source, sessionId, stationName, stationMeta) {
        source = source || 'click';
        duration = duration || 0;
        if (!stationId || stationId === 'undefined' || stationId === 'null') return Promise.resolve(null);
        var payload = {
            station_id: String(stationId),
            duration: Math.round(duration || 0),
            source: _platformSource(),
            client: _getClientId(),
            client_version: _getClientVersion()
        };
        if (stationName) payload.name = String(stationName).substring(0, 100);
        if (sessionId) payload.session_id = sessionId;
        // 扩展元数据只写本地回退，不进入 POST body（不改变服务端接口契约）
        var localMeta = null;
        if (stationMeta && typeof stationMeta === 'object') {
            var sUrl = resolveStreamUrl(stationMeta) || '';
            if (sUrl) {
                localMeta = {
                    url_resolved: String(sUrl).substring(0, 500),
                    favicon: stationMeta.favicon ? String(stationMeta.favicon).substring(0, 500) : '',
                    countrycode: stationMeta.countrycode ? String(stationMeta.countrycode).substring(0, 8) : ''
                };
            }
        }
        // device_id：登录与否都上报，它是「设备 ↔ 账号」的唯一关联键。
        // 登录态也带上，服务端才能把该设备的匿名收听记录并入账号（见 mergeDeviceHistory），
        // 否则 user_history.device_id 永远为空、匿名期的收听数据无法回溯归到用户名下。
        var deviceId = getOrCreateDeviceId();
        if (deviceId) payload.device_id = deviceId;
        if (window.isLoggedIn()) {
            return authPostV2('/me/history', payload).catch(function() {});
        } else {
            // 匿名用户：写本地回退 + 上报设备匿名日志
            _saveLocalHistory(payload, localMeta);
            _addLocalListenSec(payload);
            return anonPostV2('/listen/log', payload).catch(function() {});
        }
    };

    function _getClientId() {
        // 根据 hostname 和运行环境自动识别客户端来源
        var host = window.location.hostname || '';
        // Capacitor/WebView 环境（APK）
        if (window.Capacitor || navigator.userAgent.indexOf('BreezeRadio') !== -1) {
            // 当前项目（寰宇听风）的 APK
            return '寰宇听风';
        }
        // 网站端
        return 'WEB';
    }

    function _getClientVersion() {
        // 客户端版本号：版本名 + versionCode（meta 由 bump 脚本维护），如「6.7.18/1052」
        try {
            var v = String(window.CURRENT_APP_VER || '').trim();
            var q = document.querySelector('meta[name="app-version-code"]');
            var c = q ? parseInt(q.getAttribute('content'), 10) || 0 : 0;
            return (c ? v + '/' + c : v).substring(0, 24);
        } catch (e) {
            return '';
        }
    }

    /**
     * 收听历史：获取收听历史列表
     * @param {number} [limit=50]
     * @param {number} [offset=0]
     * @returns {Promise<Array>}
     */
    window.fetchListeningHistory = function(limit, offset) {
        limit = limit || 50;
        offset = offset || 0;
        if (window.isLoggedIn()) {
            return authGetV2('/me/history?limit=' + limit + '&offset=' + offset);
        } else {
            // 匿名用户：返回本地历史 + 尝试拉取服务端设备历史
            return _fetchDeviceAndLocalHistory(limit, offset);
        }
    };


    /**
     * 我的收听：获取累计收听时间最多的电台
     * @param {number} [limit=5]
     * @param {string} [mode] 排序口径：'decay'（默认，「常听」衰减权重，与推荐一致）
     *                        | 'total'（全时段累计时长降序）
     *                        界面上展示「累计收听时长」的列表必须传 'total'，否则显示口径
     *                        与排序口径不一致（会出现 11h37m 排在 89h48m 之前）。
     * @returns {Promise<Array>}
     */
    window.fetchTopStations = function(limit, mode) {
        limit = limit || 5;
        if (!window.isLoggedIn()) return Promise.reject(new Error('未登录'));
        // 带上 device_id：服务端在账号侧记录不足时，用本设备的匿名收听记录兜底，
        // 保证「长期未登录使用、历史上报尚未并入账号」的老用户也能拿到真实常听。
        var deviceId = '';
        try { deviceId = getOrCreateDeviceId() || ''; } catch (e) {}
        var qs = '/me/history/top-stations?limit=' + limit +
                 (deviceId ? '&device_id=' + encodeURIComponent(deviceId) : '');
        // 只在显式传入时下发 mode：尚未升级的老服务端忽略该参数仍按默认口径返回（向后兼容）
        if (mode === 'total' || mode === 'decay') {
            qs += '&mode=' + encodeURIComponent(mode);
        }
        return authGetV2(qs);
    };

    /**
     * 把本设备的匿名收听记录并入当前登录账号（幂等，服务端按 merged_user_id 去重）
     * 未登录期间的收听只写在本设备（listening_anon_log），账号侧读不到，
     * 会造成「收听历史有数据、常听却为空」。登录态确认后调用一次即可补齐。
     * @returns {Promise<Object>}
     */
    window.mergeDeviceHistory = function() {
        if (!window.isLoggedIn()) return Promise.reject(new Error('未登录'));
        var deviceId = '';
        try { deviceId = getOrCreateDeviceId() || ''; } catch (e) {}
        if (!deviceId) return Promise.resolve({ status: 'skipped', reason: 'no_device_id' });
        return authPostV2('/me/history/merge-device', { device_id: deviceId });
    };

    // 同一会话内只成功合并一次；失败则允许下次重试
    var _mergeHistoryPromise = null;
    function mergeDeviceHistoryOnce() {
        if (_mergeHistoryPromise) return _mergeHistoryPromise;
        _mergeHistoryPromise = window.mergeDeviceHistory().then(function(res) {
            // 确有数据并入时刷新「猜你喜欢」，让常听立即生效
            if (res && res.merged_rows > 0 && typeof window._refreshRecommendations === 'function') {
                setTimeout(function() { try { window._refreshRecommendations(); } catch (e) {} }, 100);
            }
            return res;
        }).catch(function() {
            _mergeHistoryPromise = null;
            return null;
        });
        return _mergeHistoryPromise;
    }
    window.mergeDeviceHistoryOnce = mergeDeviceHistoryOnce;

    /**
     * 启动自动同步（每 15 分钟）
     */
    function startAutoSync() {
        stopAutoSync();
        if (!window.isLoggedIn()) return;
        _autoSyncInterval = setInterval(function() {
            if (!window.isLoggedIn()) { stopAutoSync(); return; }
            // 后续同步始终为 upload（本地覆盖云端）
            if (window.syncFavorites) {
                window.syncFavorites('upload').catch(function() {});
            }
        }, AUTO_SYNC_MS);
    }

    function stopAutoSync() {
        if (_autoSyncInterval) {
            clearInterval(_autoSyncInterval);
            _autoSyncInterval = null;
        }
    }

    // 同步收藏夹后刷新事件
    if (window.eventBus) {
        window.eventBus.on('favorites-synced', function(data) {
            // 触发收藏 UI 刷新
            if (typeof window.displayFavoritesList === 'function') {
                window.displayFavoritesList();
            }
        });
    }

    // ============ 弹窗 UI ============

    function _setAuthBackgroundInert(on) {
        var sels = ['#stickyHeader', '.app-container', '#bottomNav', '#bottomPlayerBar'];
        for (var i = 0; i < sels.length; i++) {
            var node = document.querySelector(sels[i]);
            if (!node) continue;
            try { node.inert = !!on; } catch (e) {}
            if (on) node.setAttribute('aria-hidden', 'true');
            else node.removeAttribute('aria-hidden');
        }
    }

    window.showLogin = function() {
        if (overlay) return;
        // 先撤掉 z-index 99999 的业务弹窗（VIP/IAP/微信支付/分享），否则会压在登录层上吞点击
        _dismissHighZModals();
        // 关闭其他已打开的遮罩（如设置面板），确保登录后不会残留
        _removeAllOverlays();
        // 离开列表页进入登录页时，停止播放并清空电台
        if (typeof window.stopPlayback === 'function') {
            window.stopPlayback();
        }
        setAuthenticated(false);
        buildLoginUI();
        _setAuthBackgroundInert(true);
    };
    window.closeLogin = function() {
        if (overlay) {
            overlay.classList.add('br-auth-fadeout');
            setTimeout(function() {
                if (overlay) {
                    overlay.style.display = 'none';
                    overlay.classList.remove('br-auth-visible', 'br-auth-fadeout');
                }
                overlay = null;
            }, 400);
        }
        if (document._authKeyHandler) {
            document.removeEventListener('keydown', document._authKeyHandler);
            document._authKeyHandler = null;
        }
        _setAuthBackgroundInert(false);
        setAuthenticated(true);
        // 登录态已确认：补一次设备历史并入（幂等，未登录时自动跳过）
        mergeDeviceHistoryOnce();
        // 登录完成后重新加载推荐数据（之前可能因未登录而返回空）
        if (typeof window._refreshRecommendations === 'function') {
            setTimeout(window._refreshRecommendations, 500);
        }
    };

    /**
     * 直接使用浏览器语言设置决定电台筛选语言
     * @param {function} callback - 回调，传入 stationLang (如 "chinese")
     */
    function getGeoStationLang(callback) {
        if (typeof callback !== 'function') return;
        callback(_browserToStationLang());
    }

    /**
     * 浏览器语言 → 电台语言映射（兜底方案）
     * @returns {string} 如 "chinese", "english"
     */
    function _browserToStationLang() {
        var browserLang = (navigator.language || navigator.userLanguage || '').toLowerCase().split('-')[0];
        var langMap = {
            'zh': 'chinese', 'ja': 'japanese', 'ko': 'korean',
            'fr': 'french', 'de': 'german', 'ru': 'russian',
            'es': 'spanish', 'pt': 'portuguese', 'it': 'italian',
            'nl': 'dutch', 'ar': 'arabic', 'hi': 'hindi',
            'th': 'thai', 'vi': 'vietnamese'
        };
        return langMap[browserLang] || 'english';
    }

    /**
     * 登录后自动显示"我的"页面，收藏为空时按浏览器语言筛选
     * @param {boolean} [isReturning] - 老用户 true，非登录/新用户 false/undefined
     */
    function _autoFilterByLocale(isReturning, force) {
        try {
            // 如果 stations 尚未加载（内联脚本阶段已登录），立即调用 loadStations 显示备用电台
            if (typeof stations === 'undefined' || !stations || stations.length === 0) {
                if (typeof window.loadStations === 'function') {
                    window.loadStations();
                }
            }
            var favs = [];
            try { favs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch(e) {}
            var loggedIn = window.isLoggedIn && window.isLoggedIn();

            if (favs.length > 0 && loggedIn && isReturning) {
                // 老用户有收藏 → 显示"我的"页面
                if (typeof window.showFavorites === 'function') {
                    window.showFavorites(null);
                }
                // 播放最常听电台
                setTimeout(function() { _triggerAutoPlay('returning', force); }, 400);
                return;
            }

            // 无收藏（或非登录/新用户） → 按位置/语言筛选
            getGeoStationLang(function(stationLang) {
                if (stationLang && typeof window.filterByLanguage === 'function') {
                    window.filterByLanguage(stationLang, null);
                }
            });

            // 自动播放
            if (isReturning) {
                // 老用户：播最常听的电台（可能不在当前语言列表）
                setTimeout(function() { _triggerAutoPlay('returning', force); }, 400);
            } else {
                // 非登录/新用户：播语言匹配列表的第一个
                setTimeout(function() { _triggerAutoPlay('language', force); }, 400);
            }
        } catch(e) {
            console.warn('[BR] _autoFilterByLocale error:', e);
        }
    }

    /**
     * 根据用户类型自动播放
     * mode: 'returning' → 播最常听的电台, 'language' → 播语言匹配列表的第一个
     */
    async function _triggerAutoPlay(mode, force) {
        try {
            // 起播宽限期：冻结原生列表推送，确保本次自动播放不被任何原生交互干扰
            if (window.PlayerCore && window.PlayerCore._blockPlaylistPush) window.PlayerCore._blockPlaylistPush(2500);
            // 优先检查 URL 参数（分享链接打开）
            try {
                var params = new URLSearchParams(location.search);
                var shareUuid = params.get('uuid');
                var shareUrl = params.get('url');
                var shareName = params.get('name');
                var shareFavicon = params.get('favicon');
                
                if (shareUuid || shareUrl) {
                    console.log('[AutoPlay] 检测到分享链接参数，优先处理');
                    // 如果 stations 已加载，先尝试 ID 匹配
                    if (shareUuid && typeof playStation === 'function' && stations && stations.length > 0) {
                        for (var i = 0; i < stations.length; i++) {
                            var sUuid = stations[i].station_uuid || stations[i].stationuuid || stations[i].id || '';
                            if (sUuid === shareUuid) {
                                console.log('[AutoPlay] 分享链接 ID 匹配: ' + stations[i].name);
                                playStation(i);
                                return;
                            }
                        }
                    }
                    // 直接播放（不依赖 stations）
                    if (shareUrl && typeof window.playDirectUrl === 'function') {
                        console.log('[AutoPlay] 分享链接 URL 直连: ' + (shareName || shareUrl));
                        window.playDirectUrl(shareUrl, shareName || '电台', shareFavicon || '', shareUuid || '');
                        return;
                    }
                }
            } catch(e) {
                console.warn('[AutoPlay] 检查分享链接参数失败:', e);
            }
            
            if (typeof window.isAutoPlayEnabled === 'function' && !window.isAutoPlayEnabled()) return;
            // force=true（如显式登录）时跳过守卫，允许覆盖当前已播放的电台；
            // 但 safeAutoPlay 会避免把"正在播放的目标台"误切到暂停
            if (!force && typeof currentStationIndex !== 'undefined' && currentStationIndex >= 0) return;
            // force 模式下，若目标台恰为当前正在播放的台，保持播放（避免被切到暂停）
            function safeAutoPlay(idx) {
                if (force && idx === window.currentStationIndex) {
                    var _pi = document.getElementById('playIcon');
                    if (_pi && _pi.classList.contains('playing')) {
                        console.log('[AutoPlay] 目标台已在播放，跳过（force 避免误暂停）');
                        return;
                    }
                }
                playStation(idx);
            }

            // ===== 自动播放模式：按 localStorage 里选的 mode 分支 =====
            var _mode = localStorage.getItem('radioAutoPlayMode') || 'default';
            if (_mode === 'last' || _mode === 'custom') {
                var _playLast = function() {
                    var last = null;
                    try { last = JSON.parse(localStorage.getItem('radioLastPlayed') || 'null'); } catch (e) {}
                    if (!last || !last.uuid) {
                        console.log('[AutoPlay] 无上次播放记录，降级按语言播放');
                        _playFirstByLanguage();
                        return;
                    }
                    // 优先在 stations 列表内匹配（保住播放列表环绕）
                    for (var i = 0; i < (window.stations || []).length; i++) {
                        var sUuid = window.stations[i].station_uuid || window.stations[i].id || '';
                        if (sUuid === last.uuid) {
                            console.log('[AutoPlay] 上次播放命中列表: ' + window.stations[i].name);
                            safeAutoPlay(i);
                            return;
                        }
                    }
                    // 列表外 → URL 直连（playDirectUrl / playStationByUrl 均不占列表）
                    if (last.url && typeof window.playStationByUrl === 'function') {
                        console.log('[AutoPlay] 上次播放 URL 直连: ' + (last.name || last.url));
                        window.playStationByUrl(last.url, last.name || '电台', '', last.uuid);
                        return;
                    }
                    console.log('[AutoPlay] 上次播放无 URL，降级按语言播放');
                    _playFirstByLanguage();
                };
                var _playCustom = function() {
                    var uuid = localStorage.getItem('radioAutoPlayCustomUuid') || '';
                    if (!uuid) {
                        console.log('[AutoPlay] 自定义模式未设置电台，降级按语言播放');
                        _playFirstByLanguage();
                        return;
                    }
                    for (var i = 0; i < (window.stations || []).length; i++) {
                        var sUuid = window.stations[i].station_uuid || window.stations[i].id || '';
                        if (sUuid === uuid) {
                            console.log('[AutoPlay] 自定义开机电台命中列表: ' + window.stations[i].name);
                            safeAutoPlay(i);
                            return;
                        }
                    }
                    // 不在 stations 里 → 按 uuid 找收藏（收藏数据带完整 url/name）
                    var favs = [];
                    try { favs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch (e) {}
                    var fav = null;
                    for (var f = 0; f < favs.length; f++) {
                        var fu = favs[f].station_uuid || favs[f].station_id || favs[f].id || '';
                        if (String(fu) === uuid) { fav = favs[f]; break; }
                    }
                    if (fav && fav.url && typeof window.playStationByUrl === 'function') {
                        console.log('[AutoPlay] 自定义开机电台走收藏 URL: ' + fav.name);
                        window.playStationByUrl(fav.url, fav.name || '电台', fav.favicon || '', uuid);
                        return;
                    }
                    console.log('[AutoPlay] 自定义开机电台找不到，降级按语言播放');
                    _playFirstByLanguage();
                };
                if (_mode === 'last') { _playLast(); return; }
                if (_mode === 'custom') { _playCustom(); return; }
            }
            // ===== default：现有逻辑（登录用户最常听 / 游客按语言）=====
            // 自动播放可能早于 stations 就绪（5.40.7+ 初始化时机整体推迟），
            // 先等待列表加载完成再播，避免边界检查直接 return 导致无声。
            if (typeof stations === 'undefined' || !stations || stations.length === 0) {
                if (typeof window.loadStations === 'function') {
                    try { await window.loadStations(); } catch(e) {}
                }
            }
            if (typeof stations === 'undefined' || !stations || stations.length === 0) return;

            if (mode === 'returning' && typeof window.fetchTopStations === 'function') {
                window.fetchTopStations(1).then(function(resp) {
                    var data = resp && resp.data ? resp.data : [];
                    if (data.length > 0) {
                        var top = data[0];
                        var topId = String(top.station_id);
                        var topName = (top.station_name || '').toLowerCase();
                        var found = false;
                        // 优先 station_id 匹配
                        for (var i = 0; i < stations.length; i++) {
                            var sId = String(stations[i].id || stations[i].station_uuid || '');
                            if (sId && topId && sId === topId) {
                                console.log('[AutoPlay] 老用户播放最常听(ID): ' + stations[i].name);
                                safeAutoPlay(i); found = true; return;
                            }
                        }
                        // 名称匹配
                        if (!found) {
                            for (var j = 0; j < stations.length; j++) {
                                var sName = (stations[j].name || '').toLowerCase();
                                if (topName && sName === topName) {
                                    console.log('[AutoPlay] 老用户播放最常听(名称): ' + stations[j].name);
                                    safeAutoPlay(j); found = true; return;
                                }
                            }
                        }
                        // URL 直连
                        if (!found && top.url_resolved && typeof window.playStationByUrl === 'function') {
                            console.log('[AutoPlay] 老用户最常听不在列表，直连: ' + top.station_name);
                            window.playStationByUrl(top.url_resolved, top.station_name, top.favicon || '', top.station_id);
                            return;
                        }
                    }
                    // 无收听记录 → 按语言播第一个
                    console.log('[AutoPlay] 无收听记录，按语言播放');
                    _playFirstByLanguage();
                }).catch(function() {
                    console.warn('[AutoPlay] 拉取最常听失败，按语言播放');
                    _playFirstByLanguage();
                });
            } else {
                // 非登录/新用户 → 播语言匹配列表的第一个
                console.log('[AutoPlay] 按用户语言播放');
                _playFirstByLanguage();
            }
        } catch(e) {
            console.warn('[AutoPlay] _triggerAutoPlay error:', e);
        }
    }

    /**
     * 根据浏览器语言找第一个匹配电台播放
     */
    function _playFirstByLanguage() {
        try {
            if (typeof stations === 'undefined' || !stations || stations.length === 0) return;
            getGeoStationLang(function(stationLang) {
                try {
                    // 第一遍：优先找纯目标语言电台（language 字段不含逗号，即非多语言混标）
                    var i;
                    for (i = 0; i < stations.length; i++) {
                        var sLang = (stations[i].language || '').toLowerCase();
                        if (sLang.indexOf(',') === -1 && sLang.indexOf(stationLang) !== -1) {
                            console.log('[AutoPlay] 播放纯语言匹配: ' + stations[i].name);
                            playStation(i);
                            return;
                        }
                    }
                    // 第二遍：无纯语言匹配，再找多语言电台
                    for (i = 0; i < stations.length; i++) {
                        sLang = (stations[i].language || '').toLowerCase();
                        if (sLang.indexOf(stationLang) !== -1) {
                            console.log('[AutoPlay] 播放多语言匹配: ' + stations[i].name);
                            playStation(i);
                            return;
                        }
                    }
                    // 无匹配 → 播第一个
                    console.log('[AutoPlay] 无语言匹配电台，播放第一个');
                    playStation(0);
                } catch(e) {
                    console.warn('[AutoPlay] _playFirstByLanguage inner error:', e);
                    playStation(0);
                }
            });
        } catch(e) {
            console.warn('[AutoPlay] _playFirstByLanguage error:', e);
        }
    }

    // 跳过登录：关闭弹窗、存储跳过标记、显示主页面
    window.dismissAuth = function() {
        try { localStorage.setItem(SKIP_KEY, '1'); } catch(e) {}
        window.closeLogin();
        // 非登录用户：按浏览器语言筛选并自动播放
        setTimeout(function() { _autoFilterByLocale(false); }, 300);
        // 额外检查：如果是分享链接打开，跳过登录后立即自动播放
        setTimeout(function() {
            if (typeof window._checkShareUrlParams === 'function') {
                window._checkShareUrlParams();
            }
        }, 800);
    };
    window.logout = function() {
        // 立即清除所有遮罩，防止设置面板残留
        _removeAllOverlays();
        overlay = null;
        if (typeof window.stopPlayback === 'function') window.stopPlayback();
        stopAutoSync();
        var token = getStoredToken();
        try { localStorage.removeItem(SKIP_KEY); } catch(e) {}
        // 先同步收藏夹到云端，再注销
        var doLogout = function() {
            clearUserInfo();
            if (window.favorites && Array.isArray(window.favorites)) {
                BRState.setFavorites([]);
            }
            try { localStorage.removeItem('radioFavorites'); } catch(e) {}
            try { localStorage.removeItem(FIRST_SYNC_KEY); } catch(e) {}
            // 登出后清除 VIP 权益缓存，使游客态下会员待遇立即失效（VIP 严格绑定登录账号）
            try { localStorage.removeItem('br_entitlement'); } catch(e) {}
            if (typeof window.displayFavoritesList === 'function') window.displayFavoritesList();
            if (token) authPost('/auth/logout', { token: token }).catch(function() {});
            // 分组同步队列/未解析记录属于上一个账号 → 必须清掉，避免串号上传
            if (window.FavGroupsSync && window.FavGroupsSync.resetForLogout) {
                window.FavGroupsSync.resetForLogout();
            }
            setAuthenticated(false);
            window.showLogin();
        };
        if (typeof window.syncFavorites === 'function') {
            window.syncFavorites('upload').then(doLogout).catch(doLogout);
        } else {
            doLogout();
        }
    };

    // ============ 注销账号（App Store 5.1.1(v)：支持账号创建的应用必须允许账号内删除） ============
    // 双重确认：二次弹层 + 手输确认短语；服务端 POST /api/v2/me/delete-account
    // 删除账号与云端关联数据（收藏/历史/会员/画像/埋点），本地仅保留离线缓存。
    var _delAccText = function(key, def) {
        try {
            var v = window.t ? window.t(key) : null;
            if (v && v !== key) return v;
        } catch (e) { /* 无 i18n 时用默认中文 */ }
        return def;
    };

    window.deleteAccount = function() {
        if (!getStoredToken()) { window.showLogin(); return; }

        var old = document.getElementById('brDeleteAccountOverlay');
        if (old) old.remove();

        var CONF_OK = 'DELETE';
        var ov = document.createElement('div');
        ov.id = 'brDeleteAccountOverlay';
        ov.style.cssText = 'position:fixed;inset:0;z-index:12000;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:24px;';
        ov.innerHTML =
            '<div role="dialog" aria-modal="true" style="background:#fff;max-width:420px;width:100%;border-radius:18px;padding:22px 22px 18px;font-family:inherit;max-height:80vh;overflow:auto;">'
            + '<div style="font-size:17px;font-weight:700;color:#111;margin-bottom:10px;">' + _delAccText('delAccTitle', '注销账号') + '</div>'
            + '<div style="font-size:13px;line-height:1.6;color:#444;margin-bottom:12px;">'
            + _delAccText('delAccDesc', '将删除你的账号及云端保存的全部关联数据，包括：收藏与分组（云端）、收听历史、收听画像、会员权益与 AI 使用记录。此操作不可恢复，无法撤销；本地缓存的电台与下载内容不受影响；登录历史将从登录页清除。')
            + '</div>'
            + '<div style="font-size:12px;color:#6b6b73;margin-bottom:6px;">'
            + _delAccText('delAccTypeHint', '在下方输入 DELETE 确认注销：') + '</div>'
            + '<input id="brDelAccConfirm" type="text" autocomplete="off" spellcheck="false" placeholder="DELETE" '
            + 'style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #e3e3e8;border-radius:10px;font-size:14px;font-family:inherit;" />'
            + '<div style="display:flex;gap:10px;margin-top:14px;">'
            + '<button type="button" id="brDelAccCancel" style="flex:1;padding:11px 0;border:0;border-radius:12px;background:#f1f1f4;color:#333;font-size:14px;cursor:pointer;">'
            + _delAccText('delAccCancelButton', '取消') + '</button>'
            + '<button type="button" id="brDelAccGo" disabled style="flex:1;padding:11px 0;border:0;border-radius:12px;background:#f3c1c1;color:#fff;font-size:14px;font-weight:600;cursor:not-allowed;">'
            + _delAccText('delAccConfirmButton', '永久注销') + '</button>'
            + '</div>'
            + '</div>';
        document.body.appendChild(ov);

        function close() { if (ov) { ov.remove(); ov = null; } }
        var inputEl = ov.querySelector('#brDelAccConfirm');
        var goBtn = ov.querySelector('#brDelAccGo');
        inputEl.addEventListener('input', function() {
            var v = (inputEl.value || '').trim().toUpperCase();
            var ok = (v === CONF_OK || v === _delAccText('delAccConfirmPhrase', 'DELETE'));
            goBtn.disabled = !ok;
            goBtn.style.cursor = ok ? 'pointer' : 'not-allowed';
            goBtn.style.background = ok ? '#ef4444' : '#f3c1c1';
        });
        ov.querySelector('#brDelAccCancel').addEventListener('click', close);
        ov.addEventListener('click', function(e) { if (e.target === ov) close(); });

        function _finishDeleteLocal() {
            _removeAllOverlays();
            overlay = null;
            if (typeof window.stopPlayback === 'function') window.stopPlayback();
            stopAutoSync();
            clearUserInfo();
            try { localStorage.removeItem(SKIP_KEY); } catch (e) {}
            try { localStorage.removeItem('br_entitlement'); } catch (e) {}
            try { localStorage.removeItem(FIRST_SYNC_KEY); } catch (e) {}
            // 清除登录历史：注销后该账号不再存在于历史列表中，避免下次打开登录页看到已注销账号
            try { localStorage.removeItem(LOGIN_HISTORY_KEY); } catch (e) {}
            if (window.FavGroupsSync && window.FavGroupsSync.resetForLogout) {
                window.FavGroupsSync.resetForLogout();
            }
            setAuthenticated(false);
            close();
            if (typeof window.showLogin === 'function') window.showLogin();
        }

        goBtn.addEventListener('click', function() {
            if (goBtn.disabled) return;
            goBtn.disabled = true;
            goBtn.textContent = _delAccText('delAccSubmitting', '正在注销…');
            authPostV2('/me/delete-account', { confirm: CONF_OK }).then(function() {
                _finishDeleteLocal();
            }).catch(function(err) {
                goBtn.disabled = false;
                goBtn.textContent = _delAccText('delAccConfirmButton', '永久注销');
            });
        });
    };
    window.checkAuthStatus = function() {
        var token = getStoredToken();
        if (!token) return Promise.resolve({ status: 'invalid' });
        // 5 秒超时：防止慢网时认证请求挂起，登录页迟迟不显示
        var controller = new AbortController();
        var timeoutId = setTimeout(function() { controller.abort(); }, 5000);
        return fetch(getApiBase() + '/auth/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: token }),
            signal: controller.signal
        }).then(function(r) {
            clearTimeout(timeoutId);
            return r.json();
        }).catch(function(err) {
            clearTimeout(timeoutId);
            if (err.name === 'AbortError') {
                console.warn('[BR] Auth check timed out (5s), treating as network timeout');
                return { status: 'timeout' };
            }
            throw err;
        });
    };

    function buildLoginUI() {
        var _t = window.t || function(k) { return k; };
        // 仅 Android 原生发 7 天试用（iOS 走 App Store IAP、web/桌面一律不发）→ 非 Android 不显示「+ 7天VIP」
        var _authHideTrial = true;  // 默认隐藏，确认是 Android 原生才显示
        try {
            _authHideTrial = !(window.Entitlement && typeof window.Entitlement.platform === 'function'
                && window.Entitlement.platform() === 'android');
        } catch (e) {}

        // 动态创建登录页面（index.html 中已无静态 HTML）
        overlay = document.getElementById('brAuthOverlay');
        if (!overlay) {
        // 动态创建登录页面 DOM
        overlay = document.createElement('div');
        overlay.className = 'br-auth-overlay';
        overlay.id = 'brAuthOverlay';
        document.body.appendChild(overlay);
        }

        // 确保覆盖层可见
        overlay.style.display = 'flex';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'authTitle');
        overlay.setAttribute('aria-label', _t('appTitle'));
        overlay.classList.remove('br-auth-fadeout');
        overlay.classList.add('br-auth-visible');

        // 如果已有 authCard（动态创建或外部注入），更新文字为当前语言
        var existingCard = document.getElementById('authCard');
        if (existingCard) {
            // 更新已有 DOM 中的文字为当前语言版本
            var titleEl = existingCard.querySelector('.auth-title');
            var subtitleEl = existingCard.querySelector('.auth-subtitle');
            var featTitles = existingCard.querySelectorAll('.auth-feature-title');
            var featDescs = existingCard.querySelectorAll('.auth-feature-desc');
            var howToTitle = existingCard.querySelector('.auth-howto-title');
            var stepTexts = existingCard.querySelectorAll('.auth-step-text');
            var nameLabel = existingCard.querySelector('.auth-label');
            var emailLabel = existingCard.querySelectorAll('.auth-label')[1];
            var namePlaceholder = document.getElementById('authNameInput');
            var emailPlaceholder = document.getElementById('authEmailInput');
            var submitText = existingCard.querySelector('.auth-submit-text');
            var skipBtn = existingCard.querySelector('.auth-skip-btn');

            if (titleEl) titleEl.textContent = _t('appTitle');
            if (subtitleEl) subtitleEl.textContent = _t('authSubtitle');
            if (featTitles[0]) featTitles[0].textContent = _t('authFeatGlobal');
            if (featDescs[0]) featDescs[0].textContent = _t('authFeatGlobalDesc');
            if (featTitles[1]) featTitles[1].textContent = _t('authFeatVolStab');
            if (featDescs[1]) featDescs[1].textContent = _t('authFeatVolStabDesc');
            if (featTitles[2]) featTitles[2].textContent = _t('authFeatRecommend');
            if (featDescs[2]) featDescs[2].textContent = _t('authFeatRecommendDesc');
            if (howToTitle) howToTitle.textContent = _t('authHowTo');
            if (stepTexts[0]) stepTexts[0].textContent = _t('authStepName');
            if (stepTexts[1]) stepTexts[1].textContent = _t('authStepEmail');
            if (stepTexts[2]) {
                var s3main = stepTexts[2].querySelector('.auth-step-main');
                var s3vip = stepTexts[2].querySelector('.auth-step-vip');
                if (s3main) s3main.textContent = _t('authStepDone');
                if (s3vip) s3vip.textContent = _t('authStepVip');
                var howToEl = existingCard.querySelector('.auth-howto');
                if (howToEl) howToEl.classList.toggle('auth-no-trial', _authHideTrial);
            }
            if (nameLabel) nameLabel.textContent = _t('authNameLabel');
            if (emailLabel) emailLabel.textContent = _t('authEmailLabel');
            if (namePlaceholder) namePlaceholder.placeholder = _t('authNamePlaceholder');
            if (emailPlaceholder) emailPlaceholder.placeholder = _t('authEmailPlaceholder');
            if (submitText) submitText.textContent = _t('authStart');
            if (skipBtn) skipBtn.textContent = _t('authSkip');
            // P3 纯收听模式行：文案 + 高亮与持久化偏好同步
            var modeLabelEl = existingCard.querySelector('.auth-mode-label');
            var modeBtns = existingCard.querySelectorAll('.auth-mode-btn');
            if (modeLabelEl) modeLabelEl.textContent = _t('authModeLabel', '收听模式');
            for (var _mi = 0; _mi < modeBtns.length; _mi++) {
                var _mb = modeBtns[_mi];
                var _mp = _mb.getAttribute('data-plmode');
                if (_mp === 'standard') _mb.textContent = _t('modeStandard', '标准');
                else if (_mp === 'pure') _mb.textContent = _t('modePure', '极简');
                var _mon = _mp === ((window.PureListen && window.PureListen.getMode()) || 'standard');
                _mb.classList.toggle('pl-mode-active', _mon);
                _mb.setAttribute('aria-pressed', _mon ? 'true' : 'false');
            }
        } else {
            overlay.innerHTML = [
                '<div class="auth-particles" id="authParticles"></div>',
                '<div class="auth-card" id="authCard">',
                    '<div class="auth-hero">',
                        '<div class="auth-logo-wrapper">',
                            '<img src="app-icon.png" class="auth-logo" alt="', _t('appTitle'), '">',
                            '<div class="auth-logo-ring"></div>',
                        '</div>',
                        '<h1 class="auth-title" id="authTitle">', _t('appTitle'), '</h1>',
                        '<p class="auth-subtitle">', _t('authSubtitle'), '</p>',
                    '</div>',
                    '<div class="auth-features">',
                        '<div class="auth-feature">',
                            '<span class="auth-feature-icon">🌍</span>',
                            '<div class="auth-feature-text">',
                                '<div class="auth-feature-title">', _t('authFeatGlobal'), '</div>',
                                '<div class="auth-feature-desc">', _t('authFeatGlobalDesc'), '</div>',
                            '</div>',
                        '</div>',
                        '<div class="auth-feature">',
                            '<span class="auth-feature-icon">🔊</span>',
                            '<div class="auth-feature-text">',
                                '<div class="auth-feature-title">', _t('authFeatVolStab'), '</div>',
                                '<div class="auth-feature-desc">', _t('authFeatVolStabDesc'), '</div>',
                            '</div>',
                        '</div>',
                        '<div class="auth-feature">',
                            '<span class="auth-feature-icon">🎯</span>',
                            '<div class="auth-feature-text">',
                                '<div class="auth-feature-title">', _t('authFeatRecommend'), '</div>',
                                '<div class="auth-feature-desc">', _t('authFeatRecommendDesc'), '</div>',
                            '</div>',
                        '</div>',
                    '</div>',
                    '<div class="auth-divider"></div>',
                    '<div class="auth-howto' + (_authHideTrial ? ' auth-no-trial' : '') + '">',
                        '<div class="auth-howto-title">', _t('authHowTo'), '</div>',
                        '<div class="auth-howto-steps">',
                            '<div class="auth-step"><span class="auth-step-num">1</span><span class="auth-step-text">', _t('authStepName'), '</span></div>',
                            '<div class="auth-step"><span class="auth-step-num">2</span><span class="auth-step-text">', _t('authStepEmail'), '</span></div>',
                            '<div class="auth-step"><span class="auth-step-num">3</span><span class="auth-step-text"><span class="auth-step-main">', _t('authStepDone'), '</span><span class="auth-step-vipwrap"><span class="auth-step-plus"> + </span><b class="auth-step-vip">', _t('authStepVip'), '</b></span></span></div>',
                        '</div>',
                    '</div>',
                                        '<div class="auth-mode" id="authModeRow">',
                    '    <span class="auth-mode-label" id="authModeLabel">', _t('authModeLabel', '收听模式'), '</span>',
                    '    <div class="auth-mode-seg">',
                    '        <button type="button" class="auth-mode-btn" data-plmode="standard" aria-pressed="true">', _t('modeStandard', '标准'), '</button>',
                    '        <button type="button" class="auth-mode-btn" data-plmode="pure" aria-pressed="false">', _t('modePure', '极简'), '</button>',
                    '    </div>',
                    '</div>',
'<div class="auth-skip"><button class="auth-skip-btn" onclick="window.dismissAuth()">', _t('authSkip'), '</button></div>',
                    '<div class="auth-form" id="authForm">',
                        '<div class="auth-form-group">',
                            '<label class="auth-label">', _t('authNameLabel'), '</label>',
                            '<div class="auth-input-wrapper">',
                                '<span class="auth-input-icon">👤</span>',
                                '<input type="text" class="auth-input" id="authNameInput" placeholder="', _t('authNamePlaceholder'), '" aria-label="', _t('authNameLabel'), '" maxlength="30" autocomplete="name">',
                            '</div>',
                        '</div>',
                        '<div class="auth-form-group">',
                            '<label class="auth-label">', _t('authEmailLabel'), '</label>',
                            '<div class="auth-input-wrapper">',
                                '<span class="auth-input-icon">✉️</span>',
                                '<input type="email" class="auth-input" id="authEmailInput" placeholder="', _t('authEmailPlaceholder'), '" aria-label="', _t('authEmailLabel'), '" autocomplete="email">',
                            '</div>',
                        '</div>',
                        '<div class="auth-history" id="authHistory"></div>',
                        '<div class="auth-error" id="authError"></div>',
                        '<button class="auth-submit-btn" id="authSubmitBtn" onclick="_handleAuthSubmit()">',
                            '<span class="auth-submit-text">', _t('authStart'), '</span>',
                            '<span class="auth-submit-spinner" style="display:none;"></span>',
                        '</button>',
                    '</div>',
                '</div>'
            ].join('');
        }

        requestAnimationFrame(function() {
            overlay.classList.add('br-auth-visible');
            var card = document.getElementById('authCard');
            if (card) {
                // 移除静态 HTML 中的 transition:none，恢复 CSS 过渡动画
                card.style.transition = '';
                card.classList.add('auth-card-visible');
            }
        });

        // 粒子
        var container = document.getElementById('authParticles');
        if (container && container.children.length === 0) {
            var count = Math.min(40, Math.floor(window.innerWidth / 20));
            for (var i = 0; i < count; i++) {
                var dot = document.createElement('div');
                dot.className = 'auth-particle';
                var size = Math.random() * 3 + 1;
                dot.style.cssText = 'left:' + (Math.random() * 100) + '%;top:' + (Math.random() * 100) + '%;width:' + size + 'px;height:' + size + 'px;animation-delay:' + (Math.random() * 8) + 's;animation-duration:' + (4 + Math.random() * 6) + 's;opacity:' + (0.2 + Math.random() * 0.5);
                container.appendChild(dot);
            }
        }

        // 渲染登录历史
        _renderLoginHistory();

        // 聚焦
        setTimeout(function() {
            var inp = document.getElementById('authNameInput');
            if (inp) inp.focus();
        }, 100);

        // 键盘
        if (document._authKeyHandler) document.removeEventListener('keydown', document._authKeyHandler);
        document._authKeyHandler = function(e) {
            var ov = document.getElementById('brAuthOverlay');
            if (!ov || getComputedStyle(ov).display === 'none') return;
            if (e.key === 'Enter' && !(e.target && e.target.closest && e.target.closest('button'))) _handleAuthSubmit();
            if (e.key === 'Tab') {
                var card = document.getElementById('authCard');
                if (!card) return;
                var nodes = Array.prototype.slice.call(card.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href]')).filter(function (node) {
                    var r = node.getBoundingClientRect();
                    return r.width > 1 && r.height > 1;
                });
                if (!nodes.length) return;
                var first = nodes[0], last = nodes[nodes.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
            if (e.key === 'Escape' && window.isLoggedIn()) {
                window.closeLogin();
            }
        };
        document.addEventListener('keydown', document._authKeyHandler);
    }

    // ============ 登录历史 ============
    function _getLoginHistory() {
        try {
            var raw = localStorage.getItem(LOGIN_HISTORY_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch(e) { return []; }
    }

    function _saveLoginHistory(name, email) {
        try {
            var history = _getLoginHistory();
            // 去重：同名同邮箱的不重复添加
            history = history.filter(function(h) {
                return !(h.name === name && h.email === email);
            });
            history.unshift({ name: name, email: email, time: Date.now() });
            // 最多保留 5 条
            if (history.length > 5) history = history.slice(0, 5);
            localStorage.setItem(LOGIN_HISTORY_KEY, JSON.stringify(history));
        } catch(e) {}
    }

    function _renderLoginHistory() {
        var container = document.getElementById('authHistory');
        if (!container) return;
        var history = _getLoginHistory();
        if (history.length === 0) { container.style.display = 'none'; return; }
        container.style.display = 'block';
        var _t = window.t || function(k) { return k; };
        var html = '<div class="auth-history-title">' + (_t('quickLogin') || '快速登录') + '</div>';
        history.forEach(function(h) {
            html += '<div class="auth-history-item" onclick="_fillLogin(\'' + h.name.replace(/'/g, "\\'") + '\', \'' + h.email.replace(/'/g, "\\'") + '\')">' +
                '<span class="auth-history-name">' + h.name + '</span>' +
                '<span class="auth-history-email">' + h.email + '</span>' +
                '</div>';
        });
        html += '<div class="auth-history-clear" onclick="_clearLoginHistory(event)">' + (_t('clearHistory') || '清除历史') + '</div>';
        container.innerHTML = html;
    }

    window._fillLogin = function(name, email) {
        var nameInput = document.getElementById('authNameInput');
        var emailInput = document.getElementById('authEmailInput');
        if (nameInput) nameInput.value = name;
        if (emailInput) emailInput.value = email;
        // 自动提交
        _handleAuthSubmit();
    };

    window._clearLoginHistory = function(e) {
        if (e) e.stopPropagation();
        try { localStorage.removeItem(LOGIN_HISTORY_KEY); } catch(ex) {}
        var container = document.getElementById('authHistory');
        if (container) { container.style.display = 'none'; container.innerHTML = ''; }
    };

    function showAuthError(msg) {
        var el = document.getElementById('authError');
        if (el) { el.textContent = msg; el.style.display = 'block'; }
    }
    function resetSubmitBtn(btn, spinner, textEl) {
        if (btn) { btn.disabled = false; btn.classList.remove('auth-submit-loading'); }
        if (spinner) spinner.style.display = 'none';
        if (textEl) textEl.textContent = (window.t || function(k){return k})('authStart');
    }

    window._handleAuthSubmit = function() {
        var nameInput = document.getElementById('authNameInput');
        var emailInput = document.getElementById('authEmailInput');
        var errorEl = document.getElementById('authError');
        var submitBtn = document.getElementById('authSubmitBtn');
        var spinner = submitBtn ? submitBtn.querySelector('.auth-submit-spinner') : null;
        var textEl = submitBtn ? submitBtn.querySelector('.auth-submit-text') : null;
        var _t = window.t || function(k) { return k; };

        if (!nameInput || !emailInput) return;
        var name = nameInput.value.trim();
        var email = emailInput.value.trim();

        if (!name) { showAuthError(_t('authErrNameRequired')); nameInput.focus(); return; }
        if (!email || email.indexOf('@') < 0) { showAuthError(_t('authErrEmailInvalid')); emailInput.focus(); return; }

        if (submitBtn) { submitBtn.disabled = true; submitBtn.classList.add('auth-submit-loading'); }
        if (spinner) spinner.style.display = 'inline-block';
        if (textEl) textEl.textContent = _t('authLoggingIn');
        if (errorEl) errorEl.style.display = 'none';

        doLogin(name, email).then(function(resp) {
            if (resp.status === 'ok' && resp.token) {
                // 保存登录历史
                _saveLoginHistory(name, email);
                // 存储日期（优先使用服务器返回的真实日期）
                var now = new Date().toISOString();
                var serverCreated = resp.created_at || null;
                var serverLastLogin = resp.last_login || null;
                if (resp.is_new) {
                    storeUserInfo(name, email, resp.token, resp.user_id, serverCreated || now, serverLastLogin || now);
                } else {
                    var existingInfo = getUserInfo();
                    var created = serverCreated || (existingInfo && existingInfo.createdAt) || now;
                    storeUserInfo(name, email, resp.token, resp.user_id, created, serverLastLogin || now);
                }
                // 将 token 同步给 Native 播放器（收听历史上报用）
                if (window.RadioPlayer && window.RadioPlayer.setAuthToken) {
                    window.RadioPlayer.setAuthToken(resp.token);
                }
                // 立即显示主界面，彻底清除所有遮罩弹出层
                // 必须走 setAuthenticated()，不能直接加 class：
                // setAuthenticated 会在登录态切换时派发 br:auth-changed，
                // Entitlement 监听到才重新拉取会员状态（entitlement.js:371）。
                // 此前这里直接加 class，登录后会员状态一直停留在"未登录/非会员"，
                // 只能等 5 分钟定时轮询才恢复——表现就是"重装登录后 VIP 没了、
                // 我的页显示免费用户、还挂着邀请码输入框、VIP 功能被拦截"。
                setAuthenticated(true);
                // 双保险：token 已写入，立即主动拉一次（不等事件/轮询）
                if (window.Entitlement && typeof window.Entitlement.refresh === 'function') {
                    window.Entitlement.refresh();
                }
                _removeAllOverlays();
                // 登录浮层已被摘除，但 showLogin() 设置的 inert 只在 closeLogin()（跳过登录/Esc）路径释放——
                // 这里必须主动释放，否则 .app-container 等四大节点仍 inert，整屏点击失效（2026-11-10 界面审计引入的回归）
                _setAuthBackgroundInert(false);
                overlay = null;
                if (resp.is_new) {
                    // 新用户（云端必然为空）：本地有收藏则上传本地，无则空对空；标记首次同步完成
                    window.syncFavorites('upload').then(function() {
                        markFirstSyncDoneForAccount(email);
                        startAutoSync();
                    }).catch(function() {
                        startAutoSync();
                    });
                    _autoFilterByLocale(false);
                } else {
                    // 老用户：本设备未对该账号做过首次同步 → 云端权威覆盖本地（'first'）；
                    // 已同步过 → 本地覆盖云端（'upload'，内部含空列表守卫）
                    var _afterSync = function() { _autoFilterByLocale(true, true); };
                    if (isFirstSyncDoneForAccount(email)) {
                        window.syncFavorites('upload').then(function() {
                            startAutoSync();
                            _afterSync();
                        }).catch(function() {
                            startAutoSync();
                            _afterSync();
                        });
                    } else {
                        window.syncFavorites('first').then(function() {
                            startAutoSync();
                            _afterSync();
                        }).catch(function() {
                            startAutoSync();
                            _afterSync();
                        });
                    }
                }
                if (window.eventBus) window.eventBus.emit('user-login', { name: name, email: email });
                // 登录后先把本设备的匿名收听记录并入账号（幂等）；确有并入时它会自行刷新推荐
                mergeDeviceHistoryOnce();
                // 登录完成后刷新推荐数据
                if (typeof window._refreshRecommendations === 'function') {
                    setTimeout(window._refreshRecommendations, 300);
                }
                // 刷新收听统计数据
                if (typeof window._refreshListeningStats === 'function') {
                    setTimeout(window._refreshListeningStats, 300);
                }
            } else {
                showAuthError(resp.detail || _t('authErrLoginFailed'));
                resetSubmitBtn(submitBtn, spinner, textEl);
            }
        }).catch(function() {
            showAuthError(_t('authErrNetwork'));
            resetSubmitBtn(submitBtn, spinner, textEl);
        });
    };

    // ============ 欢迎页（已登录用户展示） ============



    // ============ 首次自动弹出 ============

    /**
     * 自动登录：检测本地 token，并向服务器验证有效性
     * 有效 → 显示欢迎页；过期 → 清除 token 并弹登录
     * @returns {Promise<boolean>} 是否成功登录
     */
    window.checkAutoLogin = function() {
        return new Promise(function(resolve) {
            try {
                if (!window.isLoggedIn()) {
                    resolve(false);
                    return;
                }

                // 有本地 token，向服务器验证有效性
                window.checkAuthStatus().then(function(resp) {
                    if (resp && (resp.status === 'ok' || resp.valid === true)) {
                        // token 有效 — 更新缓存中的日期
                        if (resp.created_at || resp.last_login) {
                            var info = getUserInfo() || {};
                            if (resp.created_at) info.createdAt = resp.created_at;
                            if (resp.last_login) info.lastLoginAt = resp.last_login;
                            try { localStorage.setItem(USER_KEY, JSON.stringify(info)); } catch(e) {}
                        }
                        var info = getUserInfo();
                        if (info && window.eventBus) window.eventBus.emit('user-login', info);
                        // 已登录老用户每次启动都静默补一次「设备历史并入账号」（幂等）
                        mergeDeviceHistoryOnce();
                        resolve(true);
                    } else if (resp && resp.status === 'timeout') {
                        // 网络超时：保留 token，允许离线使用
                        console.warn('[BR] Auth check timed out (network), keeping token for offline use');
                        resolve(true);
                    } else {
                        // token 已过期或无效，清除并弹出登录
                        clearUserInfo();
                        try { localStorage.removeItem(SKIP_KEY); } catch(e) {}
                        window.showLogin();
                        resolve(false);
                    }
                }).catch(function() {
                    // 网络异常：保留 token，允许离线使用
                    console.warn('[BR] Token validation failed (network?), keeping token for offline use');
                    resolve(true);
                });
            } catch(e) {
                console.warn('[BR] checkAutoLogin fatal error:', e);
                resolve(true);
            }
        });
    };

    // ============ 退出 APP ============

    /**
     * 退出 APP（调用 Android/iOS 原生退出）
     */
    window.exitApp = function() {
        console.log('[BR-Auth] 用户确认退出 APP');
        
        // 停止播放
        if (typeof window.stopPlayback === 'function') {
            window.stopPlayback();
        }
        
        // 尝试调用 Android WebView 退出（通过 RadioPlayer 桥接接口）
        if (window.RadioPlayer && window.RadioPlayer.exitApp) {
            try {
                window.RadioPlayer.exitApp();
                return;
            } catch(e) {}
        }
        if (window.Android && window.Android.exitApp) {
            try {
                window.Android.exitApp();
                return;
            } catch(e) {}
        }
        
        // 尝试调用 iOS WebView 退出
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.exitApp) {
            try {
                window.webkit.messageHandlers.exitApp.postMessage('');
                return;
            } catch(e) {}
        }
        
        // 兜底：尝试关闭页面（对 Web 有效）
        window.close();
        
        // 如果 close() 不生效（某些 WebView 中），延迟跳转空白页
        setTimeout(function() {
            window.location.href = 'about:blank';
        }, 100);
    };

    // 页面加载 → 先验证 token，验证通过才显示主界面
    document.addEventListener('DOMContentLoaded', function() {
        // 等待 i18n 就绪（defer 脚本可能还未解析完成），最多等 1 秒
        var _i18nWaitStart = Date.now();
        function waitForI18n(callback) {
            if (typeof window.t === 'function') {
                callback();
            } else if (Date.now() - _i18nWaitStart > 1000) {
                // 超时兜底：不阻塞启动
                console.warn('[BR] i18n not ready after 1s, proceeding without translations');
                callback();
            } else {
                setTimeout(function() { waitForI18n(callback); }, 10);
            }
        }
        waitForI18n(function() {
            _authDOMContentLoaded();
        });
    });

    function _authDOMContentLoaded() {
        // 读取「跳过登录」标记，语义与 index.html 内联脚本一致：
        // 缺失 → 无效；旧值 '1' → 原地升级为时间戳（计 3 天 TTL）；时间戳 → 3 天内有效
        function _readSkipFlag() {
            try {
                var v = localStorage.getItem(SKIP_KEY);
                if (!v) return false;
                if (v === '1') {
                    try { localStorage.setItem(SKIP_KEY, String(Date.now())); } catch (e) {}
                    return true;
                }
                var ts = Number(v);
                return !isNaN(ts) && ts > 0 && (Date.now() - ts) < 3 * 24 * 3600 * 1000;
            } catch (e) { return false; }
        }

        // 立即检查：有 token 还是没 token
        var hasToken = window.isLoggedIn();
        var hasSkipFlag = _readSkipFlag();

        if (!hasToken && !hasSkipFlag) {
            // 没 token 且没跳过 → 立即弹登录页
            window.showLogin();
            return;
        }

        // 有 token 或跳过登录 → 先隐藏主界面，验证后再显示
        setAuthenticated(false);

        // 断网时直接跳过认证，无需等待超时
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            console.warn('[BR] Offline detected (navigator.onLine), skipping auth check');
            setAuthenticated(true);
            if (!hasToken) {
                _autoFilterByLocale(false);
            }
            return;
        }

        // 验证 token 有效性
        var verifyAndShow = function() {
            window.checkAuthStatus().then(function(resp) {
                    // token 有效 → 显示主界面
                    if (resp && (resp.status === 'ok' || resp.valid === true)) {
                        // 更新缓存信息
                        if (resp.created_at || resp.last_login) {
                            var info = getUserInfo() || {};
                            if (resp.created_at) info.createdAt = resp.created_at;
                            if (resp.last_login) info.lastLoginAt = resp.last_login;
                            try { localStorage.setItem(USER_KEY, JSON.stringify(info)); } catch(e) {}
                        }
                        setAuthenticated(true);
                        // token 有效 → 同步到 Native 播放器（收听历史上报用）
                        var curToken = window.getAuthToken && window.getAuthToken();
                        if (curToken && window.RadioPlayer && window.RadioPlayer.setAuthToken) {
                            window.RadioPlayer.setAuthToken(curToken);
                        }
                        // 页面启动即已登录（老用户最常见路径）：静默补一次设备历史并入（幂等）
                        if (hasToken) {
                            mergeDeviceHistoryOnce();
                            // 已登录用户开机：由前端驱动"最常听"自动播放，
                            // 修复 5.40.x 登录用户自动播放丢失，并让播放栏/浮动页联动
                            _triggerAutoPlay('returning', true);
                        }
                        // 跳过登录的用户，直接自动筛选
                        if (!hasToken) {
                            _autoFilterByLocale(false);
                        }
                    } else if (resp && resp.status === 'timeout') {
                        // 网络超时：保留 token，以访客身份进入（不弹登录页）
                        console.warn('[BR] Auth check timed out (network), entering as guest');
                        setAuthenticated(true);
                        if (!hasToken) {
                            _autoFilterByLocale(false);
                        }
                    } else {
                        // token 已过期 → 清除 token 并弹登录
                        console.warn('[BR] Token expired, showing login');
                        clearUserInfo();
                        try { localStorage.removeItem(SKIP_KEY); } catch(e) {}
                        window.showLogin();
                    }
                }).catch(function() {
                    // 网络异常：保留 token，显示主界面（离线模式）
                    console.warn('[BR] Token validation failed (network), keeping logged in');
                    setAuthenticated(true);
                    // 网络异常也尝试同步 token 到 Native（防止播放后 token 未设置）
                    var curToken = window.getAuthToken && window.getAuthToken();
                    if (curToken && window.RadioPlayer && window.RadioPlayer.setAuthToken) {
                        window.RadioPlayer.setAuthToken(curToken);
                    }
                    if (!hasToken) {
                        _autoFilterByLocale(false);
                    }
                });
        };

        if (hasToken) {
            verifyAndShow();
        } else {
            // 跳过登录的用户，直接显示主界面
            setAuthenticated(true);
            _autoFilterByLocale(false);
        }
    }

})();
