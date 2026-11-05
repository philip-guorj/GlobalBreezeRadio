/**
 * stats-source.js — /api/v1/stats 单一真源（P2-③ 轮询治理）
 *
 * 治理前：server-status.js（10s 探针）与 station-data.js（60s 统计轮询）各自
 *   独立 fetch /api/v1/stats，首页实测约 6.5 次/分钟。
 * 治理后：所有调用方一律走 window._BRStats：
 *   - Promise 去重：并发调用共享同一 in-flight 请求（加载瞬间多模块同调 = 1 次网络）
 *   - TTL 缓存（60s）：窗口内直接读缓存，不发网络请求
 *   - 失败不写缓存：断线/超时后，下一次 10s 探针立即重试（恢复感知仍保持 10s 节奏）
 *   - 订阅：每次成功拉取新数据时推送给订阅者（调用方无需各自轮询）
 *
 * API：
 *   window._BRStats.get(opts?)       → Promise<stats>
 *       opts.ttl    本次读取的 TTL（ms），默认 60000
 *       opts.force  true 跳过缓存强制拉取
 *   window._BRStats.subscribe(fn)    → unsubscribe()，fn(stats)；已有缓存时立即投递一次
 *   window._BRStats.last()           → { data, ts }，ts = 最近一次成功拉取时间戳(ms)，0 = 从未成功
 *
 * 错误标记（供探针区分失败形态，保留原 server-status 双层降级语义）：
 *   err.brStatsCode = 'http'     HTTP 非 2xx（服务器可达但异常 → server-offline）
 *   err.brStatsCode = 'network'  网络层失败/超时中止（→ 走 jsDelivr/百度 CDN 降级判断）
 */
(function () {
    'use strict';

    var TTL_MS = 60000;          // 60s 足够：页脚统计 + 语速 P40/P70 阈值 + 在线探测都是分钟级数据
    var FETCH_TIMEOUT = 5000;    // 与原 server-status SERVER_TIMEOUT 一致，弱网行为不漂移

    var _cache = { data: null, ts: 0 };   // 仅成功拉取写缓存；ts=0 表示从未成功
    var _inflight = null;                 // 进行中的请求 Promise（去重用）
    var _subs = [];                       // 订阅者列表

    function _statsUrl() {
        try {
            if (typeof window.getApiUrl === 'function') {
                var base = String(window.getApiUrl('') || '').replace(/\/+$/, '');
                if (base) return base + '/stats';
            }
        } catch (e) { /* 落到默认值 */ }
        return 'https://breezeradio.com.cn/api/v1/stats';
    }

    function _fetchOnce() {
        if (_inflight) return _inflight;
        var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var tid = controller ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT) : null;
        var p = fetch(_statsUrl(), {
            method: 'GET',
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        }).then(function (r) {
            if (!r.ok) {
                var he = new Error('HTTP ' + r.status);
                he.brStatsCode = 'http';
                throw he;
            }
            return r.json().then(function (d) {
                _cache = { data: d, ts: Date.now() };
                for (var i = 0; i < _subs.length; i++) {
                    try { _subs[i](_cache.data); } catch (e) { /* 单个订阅者异常不影响其他 */ }
                }
                return _cache.data;
            });
        }).catch(function (e) {
            // 网络层失败（DNS/拒连/超时中止/CORS）：补标记，探针据此走 CDN 降级判断
            if (e && !e.brStatsCode) {
                var ne = (e instanceof Error) ? e : new Error(String((e && e.message) || e));
                ne.brStatsCode = 'network';
                throw ne;
            }
            throw e;
        });
        // 请求 settle（无论成败）即清超时计时器并解除 in-flight 标记
        p.then(function () { if (tid) clearTimeout(tid); _inflight = null; },
               function () { if (tid) clearTimeout(tid); _inflight = null; });
        _inflight = p;
        return p;
    }

    function get(opts) {
        opts = opts || {};
        var ttl = (typeof opts.ttl === 'number' && opts.ttl >= 0) ? opts.ttl : TTL_MS;
        if (opts.force !== true && _cache.data && (Date.now() - _cache.ts) < ttl) {
            return Promise.resolve(_cache.data);
        }
        return _fetchOnce();
    }

    function subscribe(fn) {
        if (typeof fn !== 'function') return function () {};
        _subs.push(fn);
        if (_cache.data) {
            try { fn(_cache.data); } catch (e) { /* 忽略 */ }
        }
        return function () {
            var i = _subs.indexOf(fn);
            if (i !== -1) _subs.splice(i, 1);
        };
    }

    window._BRStats = {
        get: get,
        subscribe: subscribe,
        last: function () { return { data: _cache.data, ts: _cache.ts }; }
    };
})();
