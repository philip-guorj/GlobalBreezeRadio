/**
 * proxy-sign.js — /proxy/audio 的 URL 绑定签名（防盗链，前端侧）
 *
 * 背景：服务端 /proxy/audio 现在校验 sig=HMAC(url)。签名只能由服务端算，
 * 所以这里负责「批量取签 + 本地缓存」，供 proxy-config.js 同步拼 URL 时使用。
 *
 * 三条硬约束：
 *  1. 绝不阻塞播放。取签是异步的，未命中就返回空串 → proxy-config 拼出不带 sig
 *     的地址，服务端按来源白名单放行。签名是「加了更安全」，不是「没有就不能听」。
 *  2. 绝不在播放同步路径里发请求。只在列表渲染后预取 + 后台补齐。
 *  3. 缓存持久化（localStorage，7 天）。同一批台反复进出页面不重复取签。
 */
(function () {
    'use strict';

    var LS_KEY = 'br_proxy_sig';
    var TTL = 7 * 24 * 3600 * 1000;
    var MAX_ENTRIES = 800;
    var MAX_BATCH = 40;          // 单次请求条数（服务端上限 60）

    var _cache = null;           // url -> [sig, ts]
    var _inflight = {};          // url -> true，避免重复请求
    var _persistTimer = 0;

    function _load() {
        if (_cache) return _cache;
        _cache = {};
        try {
            var raw = localStorage.getItem(LS_KEY);
            if (raw) {
                var obj = JSON.parse(raw);
                var now = Date.now();
                for (var k in obj) {
                    var v = obj[k];
                    if (v && v.length === 2 && v[1] > now) _cache[k] = v;
                }
            }
        } catch (e) { /* 隐私模式：退化为纯内存 */ }
        return _cache;
    }

    function _persist() {
        if (_persistTimer) return;
        _persistTimer = setTimeout(function () {
            _persistTimer = 0;
            try {
                var keys = Object.keys(_cache);
                if (keys.length > MAX_ENTRIES) {
                    keys.sort(function (a, b) { return _cache[a][1] - _cache[b][1]; });
                    for (var i = 0; i < keys.length - MAX_ENTRIES; i++) delete _cache[keys[i]];
                }
                localStorage.setItem(LS_KEY, JSON.stringify(_cache));
            } catch (e) { /* 存满/隐私模式：不持久化，内存态仍生效 */ }
        }, 800);
    }

    function _apiBase() {
        try {
            var u = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
            return u ? u.replace('/api/v1', '') : '';
        } catch (e) {
            return '';
        }
    }

    // 同步取签：未命中返回空串（调用方按「无签名」处理）
    function get(url) {
        if (!url) return '';
        var c = _load()[url];
        if (c && c[1] > Date.now()) return c[0];
        return '';
    }

    function _fetchBatch(urls) {
        var base = _apiBase();
        if (!base || !urls.length) return;
        var pending = [];
        for (var i = 0; i < urls.length && pending.length < MAX_BATCH; i++) {
            var u = urls[i];
            if (!u || _inflight[u] || get(u)) continue;
            if (!/^https?:\/\//i.test(u)) continue;
            _inflight[u] = true;
            pending.push(u);
        }
        if (!pending.length) return;
        var q = encodeURIComponent(pending.join('|'));
        fetch(base + '/api/v2/proxy/sig?urls=' + q, { credentials: 'omit', cache: 'no-store' })
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (j) {
                var data = (j && j.data) || {};
                var exp = Date.now() + TTL;
                for (var u in data) {
                    if (Object.prototype.hasOwnProperty.call(data, u) && data[u]) {
                        _load()[u] = [data[u], exp];
                    }
                }
                _persist();
            })
            .catch(function () { /* 静默：无签名仍可走来源白名单 */ })
            .then(function () {
                for (var i2 = 0; i2 < pending.length; i2++) delete _inflight[pending[i2]];
            });
    }

    // 预取：传入 station 数组，取 resolveStreamUrl 后的真实源站 URL
    function prefetch(stations, limit) {
        try {
            if (!stations || !stations.length) return;
            if (typeof window.resolveStreamUrl !== 'function') return;
            var max = limit || 30;
            var urls = [];
            for (var i = 0; i < stations.length && urls.length < max; i++) {
                var st = stations[i];
                if (!st) continue;
                var u = '';
                try { u = window.resolveStreamUrl(st) || ''; } catch (e) { u = ''; }
                if (u) urls.push(u);
            }
            _fetchBatch(urls);
        } catch (e) { /* 静默 */ }
    }

    window._BRProxySig = {
        get: get,
        prefetch: prefetch
    };
})();
