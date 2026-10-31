/* ============================================================================
 * audio-rum.js — BreezeRadio Web 端播放 RUM（轻量，离线优先）
 * 记录两类而非一场：
 *   1) 起播时延 ttaf_ms     : 点播放 → 首帧（play 事件起点 → playing/canplay）
 *   2) 卡顿 stall_ms / stall_cnt : waiting→正在播的间隙总和与次数
 *   3) 各出口 TTFB exit_ttfbs : 由 audio-prefetch 的 warm 结果回传（exit|host）
 *
 * 设计原则：
 *   - 完全离线优先：数据只写入 localStorage，绝不阻塞播放、不依赖后端上报。
 *   - 幂等/防御式：所有上报走 best-effort、捕获异常、静默失败。
 *   - 指标可 dump() 到 console，供团队本地定位某台/某出口是否卡。
 *   后续接服务端遥测：在外部调用 AudioRUM.flush('https://.../rum')，服务器另建路由并授权（需 发放）。
 * ========================================================================== */
(function () {
    'use strict';

    var STORAGE_KEY = 'AudioRUM:v1';
    var MAX_ENTRIES = 240;          // 内存事件快照上限
    var EXIT_TTFB_WINDOW = 3 * 60 * 1000; // 最近 3 分钟的出口 TTFB 供分析
    var SESSION_TTL = 24 * 3600 * 1000;

    var session = {
        start: Date.now(),
        plays: 0,
        ttafMs: 0,                   // 最近一次起播
        ttafSum: 0,
        ttafCnt: 0,
        stallMs: 0,                  // 卡顿总时长
        stallCnt: 0,
        exits: {}                    // "host|exit" -> {sum: ms, cnt: n}
    };
    var entries = [];               // 最近事件快照
    var _playStation = null;        // 当前即将播放的 station 对象
    var _lastPlayKey = null;        // 同上 hashed
    var _playTs = null;             // 按 key 存 play 起点
    var _pendingStall = null;       // {key, ts}
    var _ttafDone = null;           // per key 是否已记录过 ttaf
    var _endCounted = false;        // 本次 ended 是否已计入 stall
    var _rumLoaded = false;
    var _audio = null;

    // --------------------------------------------------------------------------
    function _hash(st) {
        if (!st || !st.url) return '';
        if (st.stationuuid) return 's:' + st.stationuuid;
        if (st.id) return 's:' + st.id;
        return 'u:' + st.url;
    }

    function _getStations() {
        try { return window.stations || null; } catch (e) { return null; }
    }

    function _currentStation() {
        var list = _getStations();
        var idx = typeof window.currentStationIndex === 'number' ? window.currentStationIndex : -1;
        if (list && idx >= 0 && idx < list.length) return list[idx];
        return null;
    }

    function _entry(msg) {
        return {
            ts: Date.now(),
            play: _lastPlayKey,
            msg: msg,
            ttafMs: session.ttafMs,
            stallMs: session.stallMs,
            stallCnt: session.stallCnt
        };
    }

    // --------------------------------------------------------------------------
    function _persist() {
        try {
            var data = {
                s: session,
                e: entries.slice(-MAX_ENTRIES)
            };
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
            }
        } catch (e) { /* 私有存储不可用时静默忽略 */ }
    }

    function _load() {
        try {
            var raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
            if (!raw) return;
            var data = JSON.parse(raw);
            if (data && data.s && typeof data.s === 'object') {
                session = Object.assign(session, data.s);
                if (data.e && Array.isArray(data.e)) entries = data.e.slice(-MAX_ENTRIES);
            }
        } catch (e) { /* 兼容旧版本 / 损坏数据 */ }
    }

    // --------------------------------------------------------------------------
    // 外部 API
    var AudioRUM = {
        /**
         * 播放开始（由 player-core.playStation 调用）。
         * 在 audio 元素的 'play' 事件里记起点，保持与 native 路径解耦。
         */
        markPlay: function (station) {
            _playStation = station;
            _lastPlayKey = _hash(station);
            _playTs = _playTs || {};
            _playTs[_lastPlayKey] = Date.now();
            _ttafDone = _ttafDone || {};
            if (!_ttafDone[_lastPlayKey]) _ttafDone[_lastPlayKey] = false;
            if (!session.stallCnt) session.stallCnt = 0;
            if (!session.stallMs) session.stallMs = 0;
            _persist();
        },

        /**
         * 播放器实际进入播放状态（歌曲/电台真的在推送）。
         * 记录首帧到达时间（ttaf）并消除卡顿。
         */
        onPlaying: function (station) {
            var key = _hash(station);
            if (!_playTs || !_playTs[key]) return;
            if (_ttafDone[key]) return;
            var now = Date.now();
            session.plays++;
            session.ttafMs = now - _playTs[key];
            session.ttafSum += session.ttafMs;
            session.ttafCnt++;
            _ttafDone[key] = true;
            _lastPlayKey = key;
            _persist();

            entries.push(_entry('ttaf=' + session.ttafMs + 'ms'));
            _persist();

            // 闭合未结束的卡顿
            closeStall(now, station);
        },

        /**
         * 缓冲中（下载暂停）。
         * 开启一段卡顿的计时。
         */
        onWaiting: function (station) {
            var key = _hash(station);
            // 已有本台未闭合的卡顿（等待中）→ 跳过，不开重复计时
            if (_pendingStall && _pendingStall.key === key) return;
            _pendingStall = { key: key, ts: Date.now() };
            entries.push(_entry('stall start'));
            _persist();
        },

        /**
         * 流结束/出错：若仍有未闭合的卡顿，计入。
         */
        onEnded: function (station) {
            if (_endCounted) return;
            _endCounted = true;
            closeStall(Date.now(), station);
            _persist();
        },

        /**
         * 记录一次出口 TTFB（由 audio-prefetch.warm 结果回传）。
         * 用于汇总各出口首字节表现。
         */
        recordExit: function (rec) {
            if (!rec || rec.ok !== true || !rec.ttfb) return;
            var host = rec.host || 'unknown';
            var label = host + '|' + (rec.exit != null ? rec.exit : '0');
            if (!session.exits[label]) session.exits[label] = { sum: 0, cnt: 0 };
            session.exits[label].sum += (rec.ttfb || 0);
            session.exits[label].cnt++;
            // 只保留最近 window 内的数据
            var cut = Date.now() - EXIT_TTFB_WINDOW;
            try {
                var keys = Object.keys(session.exits);
                for (var i = 0; i < keys.length; i++) {
                    if (session.exits[keys[i]] && session.exits[keys[i]].ts && session.exits[keys[i]].ts < cut) {
                        delete session.exits[keys[i]];
                    }
                }
            } catch (e) {}
            _persist();
        },

        /**
         * 本次会话的聚合快照（供 dump / 供外部 flush）。
         */
        getSession: function () {
            return {
                start: session.start,
                plays: session.plays,
                ttafMs: session.ttafMs,
                ttafAvg: session.ttafCnt ? session.ttafSum / session.ttafCnt : 0,
                stallMs: session.stallMs,
                stallCnt: session.stallCnt
            };
        },

        /**
         * 所有事件快照（最后 MAX_ENTRIES 条）。
         */
        getEntries: function () { return entries.slice(); },

        /**
         * 控制台 dump（定位某台/某出口）。
         */
        dump: function () {
            var lines = [];
            lines.push('[AudioRUM] 会话: ttaf_avg=' + (session.ttafCnt ? (session.ttafSum / session.ttafCnt).toFixed(0) : '--') +
                'ms, ttaf=**=' + session.ttafMs + 'ms, 卡顿=' + session.stallMs + 'ms/' + session.stallCnt + '次, 播放=' + session.plays + '次');
            var exits = session.exits;
            for (var k in exits) {
                if (exits.hasOwnProperty(k)) {
                    lines.push('  exit ' + k + ': avg=' + (exits[k].cnt ? (exits[k].sum / exits[k].cnt).toFixed(0) : '--') + 'ms (' + exits[k].cnt + '次)');
                }
            }
            if (entries.length) {
                lines.push('  最近事件: ' + entries.slice(-5).map(function (x) { return x.msg; }).join(' | '));
            }
            console.log(lines.join('\n'));
        },

        /**
         * 输出最近事件（供工具链采集）。
         */
        getEntriesJson: function () { return JSON.stringify(entries.slice(-100)); },

        /**
         * 清理本会话。
         */
        reset: function () {
            session = { start: Date.now(), plays: 0, ttafMs: 0, ttafSum: 0, ttafCnt: 0, stallMs: 0, stallCnt: 0, exits: {} };
            entries = [];
            _pendingStall = null;
            _playTs = {};
            _ttafDone = {};
            _endCounted = false;
            _rumLoaded = false;
            _persist();
        },

        /**
         * 补环·上报：把本会话「各 host × 出口 的 TTFB」上报到服务端 /api/v1/rum/audio，
         * 供服务端聚合成 stations.fastest_exit（前端冷启动时 seed 出口起点）。
         * best-effort：离线跳过（留待下次）、异常静默；成功即排空已上报的出口样本。
         * 走 sendBeacon（不阻塞、页面关闭也能发出），回退 keepalive fetch。
         */
        upload: function (url) {
            if (typeof navigator === 'undefined' || navigator.onLine === false) return false;
            var target = url || window.AudioRUMFlushUrl || '/api/v1/rum/audio';
            var exits = [];
            for (var k in session.exits) {
                if (!session.exits.hasOwnProperty(k)) continue;
                var o = session.exits[k];
                var parts = String(k).split('|');
                var host = parts[0] || 'unknown';
                var ex = parts[1] != null ? parseInt(parts[1], 10) : 0;
                if (o && o.cnt > 0) exits.push({ host: host, exit: ex, ttfb_ms: Math.round(o.sum / o.cnt), samples: o.cnt });
            }
            if (!exits.length) return false;
            var cur = _currentStation();
            var body = JSON.stringify({
                v: '1', t: Date.now(),
                station_id: (cur && cur.id) ? cur.id : null,
                exits: exits,
                version: window.__BR_VERSION || ''
            });
            var sent = false;
            try {
                if (typeof navigator.sendBeacon === 'function') {
                    var blob = new Blob([body], { type: 'application/json' });
                    sent = !!navigator.sendBeacon(target, blob);
                }
                if (!sent) {
                    var p = fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true });
                    if (p && p.catch) p.catch(function () {});
                    sent = true;   // fire-and-forget
                }
                if (sent) { session.exits = {}; _persist(); }   // 排空已上报
            } catch (e) { /* 静默 */ }
            return sent;
        },

        /* 私有 */
        _persist: _persist,
        _load: _load,
        _hash: _hash,
        _currentStation: _currentStation,
        _entry: _entry,
        _getStations: _getStations
    };

    // --------------------------------------------------------------------------
    // 卡顿闭合
    function closeStall(now, station) {
        if (!_pendingStall) return;
        var key = _hash(station || _playStation);
        if (_pendingStall.key !== key) return;
        session.stallMs += now - _pendingStall.ts;
        session.stallCnt++;
        _pendingStall = null;
        entries.push(_entry('stall end ' + (now - 0) + 'ms'));
        _persist();
    }

    // --------------------------------------------------------------------------
    // 音频事件总线（挂在 #audioPlayer 上，供整个播放流程复用）
    function _attach(audio) {
        if (!_audio) _audio = audio;
        if (!audio) return;
        audio.addEventListener('play', function (ev) {
            var st = _currentStation();
            if (st) AudioRUM.markPlay(st);
        });
        audio.addEventListener('playing', function (ev) {
            var st = _currentStation();
            if (st) AudioRUM.onPlaying(st);
        });
        audio.addEventListener('waiting', function (ev) {
            var st = _currentStation();
            if (st) AudioRUM.onWaiting(st);
        });
        audio.addEventListener('ended', function (ev) {
            var st = _currentStation();
            if (st) AudioRUM.onEnded(st);
        });
        audio.addEventListener('error', function (ev) {
            var st = _currentStation();
            if (st) AudioRUM.onEnded(st);
        });
    }

    // --------------------------------------------------------------------------
    // 最佳努力上报（可选，默认只持久化到本地）
    function flush(uri) {
        var target = uri || window.AudioRUMFlushUrl;
        if (!target) return;
        try {
            var body = JSON.stringify({
                v: '1',
                t: Date.now(),
                session: session,
                entries: entries.slice(-100),
                version: window.__BR_VERSION || ''
            });
            var xhr = new XMLHttpRequest();
            xhr.open('POST', target, true);
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.onreadystatechange = function () {
                if (xhr.readyState === 4) {
                    try { xhr.abort(); } catch (e) {}
                }
            };
            xhr.onerror = function () {};
            xhr.timeout = 3000;
            xhr.send(body);
        } catch (e) { /* 静默 */ }
    }

    // --------------------------------------------------------------------------
    function init() {
        _load();
        _rumLoaded = true;
        var audio = document.getElementById('audioPlayer');
        if (audio) _attach(audio);
        else {
            // 极早（如手动注入）时，等待 DOM 就绪
            var t = function () { var a = document.getElementById('audioPlayer'); if (a) _attach(a); };
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', t);
            else setTimeout(t, 0);
        }

        // 补环：周期（90s）+ 页面隐藏时上报出口 TTFB；best-effort、离线自动留待、异常静默
        if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
            window.setInterval(function () { AudioRUM.upload(); }, 90000);
        }
        if (typeof document !== 'undefined' && document.addEventListener) {
            document.addEventListener('pagehide', function () { AudioRUM.upload(); }, { once: true });
        }
    }

    // 挂到全局，供其他模块使用
    window.AudioRUM = AudioRUM;

    // 暴露可选的上报地址（由工程方配置）
    window.AudioRUMFlushUrl = null;

    init();
    console.log('[AudioRUM] 已加载（离线优先，不阻塞播放）');
})();
