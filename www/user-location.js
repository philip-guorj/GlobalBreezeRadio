/**
 * user-location.js — 用户定位链路（手动选择 > 浏览器定位 > IP 兜底）
 *
 * 背景
 * ----
 * IP 只能反映**出口网络**的位置。用户挂代理 / 用 Clash 之类的分流工具时，出口 IP
 * 常常在异地（实测：人在合肥、出口 IP 在北京 → "附近电台"错判成北京）。
 * 所以把定位拆成三级，按可信度取用：
 *
 *   1. 手动选择   用户在设置里明确选定的国家/省份，持久化 localStorage，最可靠
 *   2. 浏览器定位 需 HTTPS + 授权；网页端仅在权限**已授予**时静默使用，不主动弹窗打扰；
 *                 APK 原生容器内允许自动唤起一次系统授权弹窗（定位权限由原生层申请），
 *                 否则 App 里 GPS 永远用不上，只能退化成 IP 定位
 *   3. IP 兜底    前两者都拿不到时，调用服务端 /geo/language
 *
 * 对外接口（window.UserLocation）
 * ------------------------------
 *   resolve(opts)                 解析当前位置 → Promise<loc|null>
 *   getCurrent()                  最近一次解析结果
 *   subscribe(fn)                 位置变化订阅，返回取消订阅函数
 *   refresh()                     重新解析并通知订阅者
 *   getManualRegion()             手动选择的地区（无则 null）
 *   setManualRegion(region, from) 写入手动地区（from: 'picker' | 'gps'）
 *   clearManualRegion()           清除手动地区，回到自动定位
 *   requestGps()                  用户手势触发的定位（可能弹权限）→ Promise<loc|null>
 *   describe(loc)                 生成"地区 · 来源"的可读文案
 *
 * loc = { country, country_name, language, language_code, state, state_name, source, origin }
 *   origin: 'manual' | 'gps' | 'ip'  （source 保留服务端原值，origin 是归一化后的来源）
 */
(function () {
    'use strict';

    var MANUAL_KEY = 'radioRegionManual';
    var GPS_KEY = 'radioRegionGps';
    var GPS_TS_KEY = 'radioRegionGpsTs';
    var GPS_FAIL_KEY = 'radioRegionGpsFailTs';

    var GPS_TTL = 6 * 60 * 60 * 1000;   // GPS 结果缓存 6 小时，避免每 10 分钟重复定位
    var GPS_TIMEOUT = 8000;             // 权限已授予后的定位预算
    var GPS_TIMEOUT_FIRST = 15000;      // 首次定位要等用户在系统弹窗上做决定，放宽预算
    var GPS_DENY_BACKOFF = 24 * 60 * 60 * 1000;   // 用户明确拒绝 → 24h 内不再自动请求
    var GPS_FAIL_BACKOFF = 30 * 60 * 1000;        // 其它失败（超时/无信号/反查失败）→ 30min 后重试
    var IP_CACHE_MS = 60 * 1000;        // IP 结果短缓存，避免手动/自动混合路径重复请求

    var _current = null;
    var _subs = [];
    var _gpsPromise = null;             // GPS 并发去重
    var _ipPromise = null;
    var _ipCache = { ts: 0, loc: null };
    var _permGranted = false;           // 最近一次权限查询结果，决定本次定位预算
    var _gpsErrCode = 0;                // 最近一次失败码（GeolocationPositionError.code）

    // ---------------------------------------------------------------- 基础设施

    function _apiBase() {
        return (typeof window.getApiUrl === 'function')
            ? window.getApiUrl()
            : 'https://breezeradio.com.cn/api/v1';
    }

    function _read(key) {
        try {
            var raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function _write(key, val) {
        try {
            if (val === null || val === undefined) localStorage.removeItem(key);
            else localStorage.setItem(key, JSON.stringify(val));
        } catch (e) { /* 隐私模式 / 配额满：忽略，不做持久化 */ }
    }

    function _clone(obj) {
        var out = {};
        for (var k in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
        }
        return out;
    }

    /** 补齐字段并标记来源 */
    function _tag(loc, origin) {
        if (!loc || !loc.country) return null;
        var out = _clone(loc);
        out.country = String(out.country).toUpperCase();
        out.country_name = out.country_name || out.country;
        out.state = out.state || '';
        out.state_name = out.state_name || out.state;
        out.language = out.language || '';
        out.language_code = out.language_code || '';
        out.origin = origin;
        return out;
    }

    // ---------------------------------------------------------------- 手动地区

    function getManualRegion() {
        var m = _read(MANUAL_KEY);
        return (m && m.country) ? m : null;
    }

    function setManualRegion(region, from) {
        if (!region || !region.country) return;
        var rec = {
            country: String(region.country).toUpperCase(),
            country_name: region.country_name || region.country,
            state: region.state || '',
            state_name: region.state_name || region.state || '',
            from: from || 'picker',
            ts: Date.now()
        };
        _write(MANUAL_KEY, rec);
        refresh();
    }

    function clearManualRegion() {
        _write(MANUAL_KEY, null);
        refresh();
    }

    // ---------------------------------------------------------------- 浏览器定位

    /**
     * 是否运行在 APK 原生容器内。
     * 原生容器里定位权限由 Capacitor 的 BridgeWebChromeClient 负责申请，
     * 所以允许自动唤起一次系统授权弹窗；网页端保持"已授权才静默定位"，不打扰访客。
     */
    function _isNativeApp() {
        try {
            // Capacitor Android 默认 androidScheme=https + hostname=localhost
            if (location.origin === 'https://localhost') return true;
            if (location.protocol === 'capacitor:' || location.protocol === 'ionic:') return true;
            if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function'
                && window.Capacitor.isNativePlatform()) return true;
        } catch (e) { /* 环境探测失败：按普通浏览器处理 */ }
        return !!window.RadioPlayer;   // Android 注入的原生桥，兜底判断
    }

    /** 失败退避是否生效：拒绝授权按天退避，其它失败按半小时退避，避免反复弹窗/空转 */
    function _gpsBackoffActive() {
        var rec = _read(GPS_FAIL_KEY);
        var ts = 0;
        var code = 0;
        if (rec && typeof rec === 'object') {
            ts = parseInt(rec.ts, 10) || 0;
            code = parseInt(rec.code, 10) || 0;
        } else {
            ts = parseInt(rec, 10) || 0;   // 兼容早期只存时间戳的格式
        }
        if (!ts) return false;
        var wait = (code === 1) ? GPS_DENY_BACKOFF : GPS_FAIL_BACKOFF;
        return (Date.now() - ts) < wait;
    }

    /** 记录失败时间与失败码（跨页面刷新仍能区分"拒绝授权"与"偶发失败"） */
    function _markGpsFail() {
        _write(GPS_FAIL_KEY, { ts: Date.now(), code: _gpsErrCode || 0 });
    }

    function _permissionGranted() {
        return new Promise(function (resolve) {
            if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
                resolve(false);   // 无法判断 → 不主动请求，避免打扰
                return;
            }
            try {
                navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
                    _permGranted = !!st && st.state === 'granted';
                    resolve(_permGranted);
                }).catch(function () { resolve(false); });
            } catch (e) {
                resolve(false);
            }
        });
    }

    function _getPosition() {
        return new Promise(function (resolve) {
            if (!navigator.geolocation) { _gpsErrCode = 1; resolve(null); return; }
            // 未授权时首屏要等用户在系统弹窗上选择，预算放宽；已授权则用常规预算快速兜底
            var budget = _permGranted ? GPS_TIMEOUT : GPS_TIMEOUT_FIRST;
            var done = false;
            var timer = setTimeout(function () {
                if (!done) { done = true; _gpsErrCode = 3; resolve(null); }
            }, budget + 3000);
            navigator.geolocation.getCurrentPosition(
                function (pos) { if (done) return; done = true; clearTimeout(timer); _gpsErrCode = 0; resolve(pos); },
                function (err) {
                    if (done) return; done = true; clearTimeout(timer);
                    _gpsErrCode = (err && err.code) || 2;   // 1=拒绝授权 2=无信号 3=超时
                    resolve(null);
                },
                { enableHighAccuracy: false, timeout: budget, maximumAge: 10 * 60 * 1000 }
            );
        });
    }

    function _reverse(lat, lon) {
        var url = _apiBase() + '/geo/reverse?lat=' + encodeURIComponent(lat)
            + '&lon=' + encodeURIComponent(lon);
        return fetch(url, { mode: 'cors', cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .catch(function () { return null; });
    }

    /**
     * 读取 GPS 地区。
     * @param {boolean} force 为 true 时允许触发权限弹窗（只能由用户手势调用）
     */
    function getGpsRegion(force) {
        if (!force) {
            var cached = _read(GPS_KEY);
            var ts = parseInt(_read(GPS_TS_KEY) || 0, 10) || 0;
            if (cached && cached.country && (Date.now() - ts) < GPS_TTL) {
                return Promise.resolve(cached);
            }
        }
        if (_gpsPromise) return _gpsPromise;

        _gpsPromise = _permissionGranted().then(function (granted) {
            // 触发条件：
            //   force   → 用户在地区选择器里明确点了"使用我的当前位置"
            //   granted → 权限已授予，静默定位（网页端也走这条）
            //   native  → APK 内允许自动唤起一次系统授权弹窗（受失败退避约束）
            var allowPrompt = force || granted || (_isNativeApp() && !_gpsBackoffActive());
            if (!allowPrompt) return null;
            return _getPosition().then(function (pos) {
                if (!pos || !pos.coords) { _markGpsFail(); return null; }
                var lat = pos.coords.latitude;
                var lon = pos.coords.longitude;
                return _reverse(lat, lon).then(function (geo) {
                    if (geo && geo.country) {
                        geo.geo_lat = lat;   // 保存 GPS 经纬度供距离排序使用
                        geo.geo_long = lon;
                        _write(GPS_KEY, geo);
                        _write(GPS_TS_KEY, Date.now());
                        _write(GPS_FAIL_KEY, null);   // 成功即清退避，恢复正常定位节奏
                        return geo;
                    }
                    _markGpsFail();   // 反查失败：按普通失败退避，不影响下次正常重试
                    return null;
                });
            });
        }).then(function (r) {
            _gpsPromise = null;
            return r;
        }, function () {
            _gpsPromise = null;
            return null;
        });
        return _gpsPromise;
    }

    // ---------------------------------------------------------------- IP 兜底

    function fetchIpRegion() {
        var now = Date.now();
        if (_ipCache.loc && (now - _ipCache.ts) < IP_CACHE_MS) {
            return Promise.resolve(_ipCache.loc);
        }
        if (_ipPromise) return _ipPromise;

        _ipPromise = fetch(_apiBase() + '/geo/language', { mode: 'cors', cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                var loc = (data && data.country) ? data : null;
                _ipCache = { ts: Date.now(), loc: loc };
                return loc;
            })
            .catch(function () { return null; })
            .then(function (r) {
                _ipPromise = null;
                return r;
            });
        return _ipPromise;
    }

    // ---------------------------------------------------------------- 组合解析

    /** 所有解析路径统一在此记录最近结果，保证 getCurrent() 在非手动路径下也可用 */
    function _latch(promise) {
        return promise.then(function (loc) {
            if (loc) _current = loc;
            return loc;
        });
    }

    /**
     * 解析当前位置。
     * @param {object} [opts]
     * @param {boolean} [opts.forceGps] 允许触发权限弹窗（仅用户手势场景）
     * @param {boolean} [opts.skipGps]  跳过浏览器定位（例如"自动"降级重试）
     */
    function resolve(opts) {
        opts = opts || {};

        var manual = getManualRegion();
        if (manual) {
            return _latch(Promise.resolve(_tag(manual, manual.from === 'gps' ? 'gps' : 'manual')));
        }

        var chain;
        if (opts.skipGps) {
            chain = Promise.resolve(null);
        } else {
            chain = getGpsRegion(!!opts.forceGps).catch(function () { return null; });
        }

        return _latch(chain.then(function (gps) {
            if (gps) return _tag(gps, 'gps');
            return fetchIpRegion().then(function (ip) {
                return ip ? _tag(ip, 'ip') : null;
            });
        }).catch(function () {
            return null;
        }));
    }

    // ---------------------------------------------------------------- 订阅广播

    function _differs(a, b) {
        return !a
            || a.country !== b.country
            || (a.state || '') !== (b.state || '')
            || (a.origin || '') !== (b.origin || '');
    }

    function _notify(loc, prev) {
        if (!loc || !_differs(prev, loc)) return;
        for (var i = 0; i < _subs.length; i++) {
            try { _subs[i](loc, prev); } catch (e) { /* 单个订阅者异常不影响其它 */ }
        }
    }

    function subscribe(fn) {
        if (typeof fn !== 'function') return function () {};
        _subs.push(fn);
        return function () {
            var i = _subs.indexOf(fn);
            if (i >= 0) _subs.splice(i, 1);
        };
    }

    function refresh() {
        var prev = _current;
        return resolve().then(function (loc) {
            _notify(loc, prev);
            return loc;
        });
    }

    /** 用户手势触发的定位（"使用我的当前位置"），成功后写入手动地区以保证稳定 */
    function requestGps() {
        return getGpsRegion(true).then(function (gps) {
            if (!gps || !gps.country) return null;
            var loc = _tag(gps, 'gps');
            setManualRegion(loc, 'gps');
            return loc;
        });
    }

    // ---------------------------------------------------------------- 展示文案

    var SOURCE_KEYS = {
        manual: 'regionSourceManual',
        gps: 'regionSourceGps',
        ip: 'regionSourceIp'
    };
    // 兜底文案必须是人话；不能拿 origin 原始值兜底（i18n 缺 key 时会露出 'manual'）
    var SOURCE_FALLBACK = {
        manual: '手动设置',
        gps: '当前位置',
        ip: '网络定位'
    };

    function _t(key, fallback) {
        var v = (typeof window.t === 'function') ? window.t(key) : key;
        return (v && v !== key) ? v : fallback;
    }

    function sourceLabel(origin) {
        var key = SOURCE_KEYS[origin] || SOURCE_KEYS.ip;
        return _t(key, SOURCE_FALLBACK[origin] || SOURCE_FALLBACK.ip);
    }

    /** "中国 · 安徽（手动设置）" */
    function describe(loc) {
        loc = loc || _current;
        if (!loc || !loc.country) return _t('regionUnknown', '未定位');
        var parts = [];
        var cname = loc.country_name || loc.country;
        // 翻译州/省名（英文→中文）
        var _sNames = (_t('stateNames') || {});
        var _sname = loc.state_name || '';
        var _translatedSname = _sNames[_sname] || _sNames[_sname.toLowerCase()] || _sname;
        // 国家名与州名同为中文/英文混排时无伤大雅，仅做去重
        if (cname) parts.push(cname);
        if (_translatedSname && _translatedSname !== cname) parts.push(_translatedSname);
        return parts.join(' · ') + '（' + sourceLabel(loc.origin) + '）';
    }

    function getCurrent() {
        return _current;
    }

    window.UserLocation = {
        resolve: resolve,
        getCurrent: getCurrent,
        subscribe: subscribe,
        refresh: refresh,
        getManualRegion: getManualRegion,
        setManualRegion: setManualRegion,
        clearManualRegion: clearManualRegion,
        requestGps: requestGps,
        sourceLabel: sourceLabel,
        describe: describe
    };
})();
