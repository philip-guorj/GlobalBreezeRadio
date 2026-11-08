/**
 * BR Audio Prefetch — 音频预取 + 备用路径（第 1 项改造）
 *
 * 背景（2026-10-30 实测）：
 *   部分海外源站（stream.zeno.fm / streamtheworld 等）经主代理 TTFB 长达 10~12s，
 *   用户点播放后要等十几秒才出声，页脚状态还显示「与服务器的连接：缓慢」。
 *
 * 方案：预取 + 备用路径
 *   1. 预取（prefetch）：电台列表空闲时，后台以 fetch 预热「代理流」地址，读到首字节
 *      即断开。目的不是缓存音频，而是把「客户端↔代理↔源站」的 TCP/TLS 连接提前建好，
 *      点播放时复用连接池，首字节延迟大幅下降。
 *   2. 备用路径（fallback）：预取时测 TTFB；命中出口（0=直连 / 1=主代理 / 2=CF Worker /
 *      3=明文）超过 SLOW_TTFB 时，记一次该出口失败（复用 proxy-config.js 的
 *      brInvalidateExit），下次 getAudioUrl 自动选更快的出口。
 *
 * 设计要点：
 *   - 任何异常都静默失败，不影响正常播放（降级安全）。
 *   - 只 GET 不消费完整流：拿到响应头/首字节即 abort，省流量、不占连接。
 *   - 并发上限 2，避免同时预热过多源站压垮代理与源站。
 *   - 原生容器（Capacitor + RadioPlayer）不预取：原生走 ExoPlayer，Web fetch 无用。
 *
 * 挂载点：由 player-core.js 的 playStation 在切换电台前调用 AudioPrefetch.warm(station)，
 *         并在列表数据就绪后由 station-data.js 调用 AudioPrefetch.primeList(...)。
 */
(function () {
    'use strict';

    var SLOW_TTFB = 3000;        // 超过 3s 视为该出口慢，记一次失败
    var PREFETCH_TIMEOUT = 12000; // 单次预取最长 12s（覆盖最慢源站，超时静默放弃）
    var MAX_CONCURRENT = 2;      // 同时预取上限
    var RESULT_TTL = 90000;      // 预取结果 90s 内有效（源站地址变更/网络切换后重取）
    var _cache = {};             // key -> { ts, ttfb, ok, exit, url }
    var _inflight = {};          // key -> Promise（防重复预取同一电台）
    var _queue = [];             // 待预取队列 [{station, resolve}]
    var _running = 0;            // 当前并发数

    function _isNative() {
        try { return !!(window.Capacitor && window.RadioPlayer); } catch (e) { return false; }
    }

    function _stationKey(st) {
        if (!st) return '';
        return st.id || st.station_uuid || st.stationuuid || st.url_resolved || st.url || '';
    }

    function _sourceUrl(st) {
        if (!st) return '';
        return st.url_resolved || st.url || '';
    }

    // 解析该电台「Web 播放地址」（含出口选择）；失败返回 ''。
    // 优先用 getAudioUrl（含 HLS / 代理 / 出口偏好学习），否则退回源站直连。
    function _resolvePlayUrl(st) {
        var url = '';
        try {
            if (typeof window.getAudioUrl === 'function') url = window.getAudioUrl(st) || '';
        } catch (e) {}
        if (!url) url = _sourceUrl(st);
        // 剥原生路由前缀（exoplayer://direct:// / exoplayer://tencent://）
        url = String(url).replace(/^exoplayer:\/\/(direct:\/\/|tencent:\/\/)?/, '');
        return /^https?:/i.test(url) ? url : '';
    }

    function _exitOf(url) {
        try {
            if (typeof window._exitIndexOf === 'function') return window._exitIndexOf(url);
        } catch (e) {}
        return -1;
    }

    function _isCacheFresh(rec) {
        return !!rec && (Date.now() - rec.ts) < RESULT_TTL;
    }

    // 单个电台预取：GET 流地址，读到首字节即 abort，测量 TTFB 并记录出口表现。
    function _doWarm(st) {
        var key = _stationKey(st);
        if (!key) return Promise.resolve(null);
        var cached = _cache[key];
        if (_isCacheFresh(cached)) return Promise.resolve(cached);
        if (_inflight[key]) return _inflight[key];

        var playUrl = _resolvePlayUrl(st);
        var srcUrl = _sourceUrl(st);
        if (!playUrl) return Promise.resolve(null);

        // 【2026-11-05 P0-3】CORS 受限域名的 m3u8 流（station-hls.js _CORS_BAD 单一真源，
        // 如 ngcdn002.cnr.cn：响应只带固定 ACAO=http://vod.cctv.cn）直连 fetch 必被浏览器
        // 拦 → 列表空闲预取时反复触发控制台 CORS 报错。播放主链路（initHlsPlayback →
        // _loadHlsViaProxy）对这类台本就只走主代理，预取此处同样改走代理：既消除 CORS
        // 报错，测出的 TTFB/出口也正是播放真实使用的出口（语义一致）。
        try {
            if (typeof window._isCorsRestricted === 'function'
                && /\.m3u8(\?|$)/i.test(playUrl)
                && window._isCorsRestricted(playUrl)
                && playUrl.indexOf('/proxy/audio?url=') < 0) {
                var _corsPb = (window.RadioConfig && window.RadioConfig.cloudProxyUrl)
                    || 'https://breezeradio.com.cn/proxy/audio?url=';
                playUrl = _corsPb + encodeURIComponent(playUrl);
            }
        } catch (eCors) {}

        var t0 = Date.now();
        var p = new Promise(function (resolve) {
            var done = false;
            var ctrl = null;
            var timer = null;

            function finish(rec) {
                if (done) return;
                done = true;
                if (timer) clearTimeout(timer);
                _cache[key] = rec;
                delete _inflight[key];
                resolve(rec);
            }

            try {
                ctrl = new AbortController();
                timer = setTimeout(function () {
                    try { ctrl.abort(); } catch (e) {}
                    finish({ ts: Date.now(), ttfb: Date.now() - t0, ok: false, exit: _exitOf(playUrl), url: playUrl, timeout: true });
                }, PREFETCH_TIMEOUT);

                fetch(playUrl, {
                    method: 'GET',
                    mode: 'cors',
                    cache: 'no-store',
                    signal: ctrl.signal,
                    // 只读前 4KB：确认连接/流可达，同时把基础连接保持住（Keep-Alive），
                    // 下次播放时可复用。4KB 只够建底层，不会进入流。
                    headers: { 'Range': 'bytes=0-4095' }
                }).then(async function (resp) {
                    var ttfb = Date.now() - t0;
                    var ok = !!resp.ok || resp.status === 206;
                    var body = null;
                    try { body = await resp.arrayBuffer().catch(function () { return null; }); }
                    catch (e) { body = null; }
                    // 只消费 4KB 内，确认连接活着；超出 4KB 不再读。
                    if (body && body.byteLength > 4095) body = body.slice(0, 4095);
                    try { ctrl.abort(); } catch (e) {}
                    finish({ ts: Date.now(), ttfb: ttfb, ok: ok, exit: _exitOf(playUrl), url: playUrl, status: resp.status });
                    return body;
                }).catch(function (err) {
                    finish({ ts: Date.now(), ttfb: Date.now() - t0, ok: false, exit: _exitOf(playUrl), url: playUrl, error: String(err) });
                });
            } catch (e) {
                finish({ ts: Date.now(), ttfb: 0, ok: false, exit: -1, url: playUrl, error: String(e) });
            }
        });

        _inflight[key] = p;
        return p;
    }

    // 对外：把 warm 结果回传给 RUM 做出口/首帧统计（离线存储，不阻塞）
    function _reportToRUM(rec) {
        try {
            if (typeof window.AudioRUM === 'object' && window.AudioRUM && typeof window.AudioRUM.recordExit === 'function') {
                var _rec = {
                    ts: rec.ts || Date.now(),
                    ok: !!rec.ok,
                    ttfb: rec.ttfb,
                    host: '',
                    exit: rec.exit,
                    url: rec.url
                };
                try { _rec.host = new URL(rec.url || '', location.href).hostname.toLowerCase(); } catch (e) {}
                window.AudioRUM.recordExit(_rec);
            }
        } catch (e) {}
    }

    // 对外：取预取结果（不触发新预取）

    // 记录出口表现：成功且快 → 记成功；成功但慢 / 失败 → 记该出口失败
    function _recordExit(srcUrl, playUrl, ok, ttfb) {
        try {
            var host = '';
            try { host = new URL(srcUrl || playUrl, location.href).hostname.toLowerCase(); } catch (e) {}
            if (!host) return;
            var exit = _exitOf(playUrl);
            if (exit < 0) return;
            if (ok && ttfb < SLOW_TTFB) {
                if (typeof window.brRecordExit === 'function') window.brRecordExit(host, exit, ttfb);
                if (typeof window.brClearDirectFailed === 'function') window.brClearDirectFailed(host);
            } else {
                if (typeof window.brInvalidateExit === 'function') window.brInvalidateExit(host, exit);
                // 直连出口慢/失败 → 记入直连失败表（若 exit=0）
                if (exit === 0 && typeof window.brMarkDirectFailed === 'function') {
                    window.brMarkDirectFailed(host);
                }
                console.log('[BR预取] 慢出口 e' + exit + ' ' + host + ' TTFB=' + ttfb + 'ms，已记失败以驱动备用路径');
            }
        } catch (e) {}
    }

    // 队列调度：最多 MAX_CONCURRENT 个并行
    function _pump() {
        while (_running < MAX_CONCURRENT && _queue.length) {
            var job = _queue.shift();
            _running++;
            _doWarm(job.station).then(function (rec) {
                _running--;
                try { job.resolve(rec); } catch (e) {}
                _pump();
            }).catch(function () {
                _running--;
                try { job.resolve(null); } catch (e) {}
                _pump();
            });
        }
    }

    // 对外：预取单个电台（返回 Promise<{ttfb, ok, exit, url}>）
    function warm(station) {
        if (!station || _isNative()) return Promise.resolve(null);
        var key = _stationKey(station);
        if (!key) return Promise.resolve(null);
        var cached = _cache[key];
        if (_isCacheFresh(cached)) return Promise.resolve(cached);
        if (_inflight[key]) return _inflight[key];
        return new Promise(function (resolve) {
            _queue.push({ station: station, resolve: resolve });
            _pump();
        });
    }

    // 对外：按意图预取（hover/focus）。
    // 只 warm 本电台；nxt 为相邻电台（列表下一台），与本台并发预取。
    // 幂等：TTL 缓存 + _inflight dedup 保证不会重复预取同一电台。
    function warmIntent(station, opts) {
        if (!station || _isNative()) return Promise.resolve(null);
        var p = warm(station);
        if (opts && opts.nxt && opts.nxt.url) {
            try { warm(opts.nxt).catch(function () {}); } catch (e) {}
        }
        return p;
    }

    // 对外：批量预取（列表就绪后调用，只预取前 limit 个，避免打爆代理）
    function primeList(list, limit) {
        if (_isNative() || !list || !list.length) return;
        limit = limit || 8;
        var n = Math.min(limit, list.length);
        for (var i = 0; i < n; i++) {
            try { warm(list[i]); } catch (e) {}
        }
    }

    // 对外：取预取结果（不触发新预取）
    function take(station) {
        var key = _stationKey(station);
        if (!key) return null;
        var rec = _cache[key];
        return _isCacheFresh(rec) ? rec : null;
    }

    // 页面切到后台时清空队列，避免无谓占用
    try {
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'hidden') {
                _queue.length = 0;
            }
        });
    } catch (e) {}

    window.AudioPrefetch = {
        warm: warm,
        primeList: primeList,
        take: take,
        stats: function () { return { cache: _cache, inflight: Object.keys(_inflight), queued: _queue.length, running: _running }; }
    };

    console.log('[audio-prefetch.js] 已加载（预取 + 备用路径，SLOW_TTFB=' + SLOW_TTFB + 'ms）');
})();
