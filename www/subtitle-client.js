/**
 * subtitle-client.js — 电台实时字幕（沙箱接入版）
 *
 * 链路：本机 hls.js 正在播的 HLS 台 → 每 2s 把「当前分片序号 sn」发给字幕 Worker
 *       → Worker 只转写/翻译 sn 前方最多 8 段 → 返回带 sn 的字幕
 *       → 前端等播放进度真的走到该 sn 才上屏（音字对齐的关键）
 *
 * 为什么按 sn 对齐：hls.js 默认落后直播边缘 ~3 个分片（6.4s 分片 ≈ 19s），
 * 服务端字幕是从「边缘」取的；直接显示会比声音早十几秒。按分片序号出字，
 * 无论缓冲多深，字幕和声音始终同一段。
 *
 * 依赖：window.__BR._currentPlayingStation / window.resolveStreamUrl /
 *       #audioPlayer 上的 hls.js 实例（audio._hls）
 */
(function () {
    'use strict';

    var WORKER = 'https://subtitle.breezeradio.com.cn';
    var POLL_MS = 2000;
    var TICK_MS = 500;

    var st = {
        on: false,
        stationId: null,
        url: '',
        pollTimer: null,
        tickTimer: null,
        pending: [],
        shownSn: 0,
        shown: null,
        shownAt: 0,
        lastSn: 0,
        failures: 0,
    };

    function t(key, fb) {
        try { return (window.t && window.t(key)) || fb; } catch (e) { return fb; }
    }

    function toast(msg, type, ms) {
        if (typeof window.showToast === 'function') window.showToast(msg, type || 'info', ms || 2600);
    }

    // ---------- SVIP 权益（占位：服务端 SVIP 字段接入后替换这里）----------
    function isEntitled() {
        try {
            if (new URLSearchParams(location.search).get('sub') === '1') return true; // 沙箱测试通道
            return localStorage.getItem('br_subtitle_entitled') === '1';
        } catch (e) { return false; }
    }

    // ---------- 当前电台 / HLS 实例 ----------
    function currentStation() {
        var BR = window.__BR || {};
        return BR._currentPlayingStation || null;
    }

    function audioEl() { return document.getElementById('audioPlayer'); }

    function hlsRef() {
        var a = audioEl();
        return (a && a._hls) || null;
    }

    /** 字幕 Worker 要的是「原始 HLS 地址」：优先 url_resolved/url 里的 .m3u8，
     *  因为 resolveStreamUrl 在 https 页面里会把 http 流改写成 /proxy/audio 代理地址，
     *  那个地址 Worker 拉不了、也不是播放列表本身。 */
    function streamUrl(station) {
        if (!station) return '';
        var raw = station.url_resolved || station.url || '';
        if (/\.m3u8/i.test(raw)) return raw;
        try { return (window.resolveStreamUrl && window.resolveStreamUrl(station)) || ''; } catch (e) { return ''; }
    }

    /** 当前正在播放的分片序号（hls.js 的 fragPlaying.sn）；拿不到返回 0 */
    function playingSn() {
        var h = hlsRef();
        if (!h) return 0;
        try {
            var f = h.fragPlaying;
            if (f && typeof f.sn === 'number') return f.sn;
            var d = h.latestLevelDetails;
            if (d && typeof d.startSN === 'number' && d.fragments && d.fragments.length) {
                return d.startSN + d.fragments.length - 1;
            }
        } catch (e) { /* ignore */ }
        return 0;
    }

    // ---------- UI ----------
    function ensureUi() {
        if (!document.getElementById('brSubBtn')) {
            var b = document.createElement('button');
            b.id = 'brSubBtn';
            b.type = 'button';
            b.className = 'br-sub-btn';
            b.textContent = 'CC';
            b.setAttribute('aria-label', t('subtitle', '字幕'));
            b.addEventListener('click', toggle);
            document.body.appendChild(b);
        }
        if (!document.getElementById('brSubOverlay')) {
            var o = document.createElement('div');
            o.id = 'brSubOverlay';
            o.className = 'br-sub-overlay';
            o.innerHTML = '<div class="br-sub-trans"></div><div class="br-sub-orig"></div>';
            document.body.appendChild(o);
        }
    }

    function showOverlay(trans, orig) {
        var o = document.getElementById('brSubOverlay');
        if (!o) return;
        o.querySelector('.br-sub-trans').textContent = trans || '';
        o.querySelector('.br-sub-orig').textContent = orig || '';
        o.classList.add('br-sub-visible');
    }

    function hideOverlay() {
        var o = document.getElementById('brSubOverlay');
        if (o) o.classList.remove('br-sub-visible');
    }

    function setBtnState(on) {
        var b = document.getElementById('brSubBtn');
        if (!b) return;
        b.classList.toggle('br-sub-on', !!on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    // ---------- 主流程 ----------
    function toggle() {
        ensureUi();
        if (st.on) { stop(true); return; }
        if (!isEntitled()) {
            toast(t('subtitleSvpNeed', '字幕是 SVIP 权益，需单独开通'), 'info', 3200);
            return;
        }
        start();
    }

    function start() {
        var station = currentStation();
        if (!station) return;
        var url = streamUrl(station);
        if (!/\.m3u8/i.test(url)) { toast(t('subtitleUnsupported', '该电台暂不支持字幕')); return; }
        if (!hlsRef()) { toast(t('subtitleUnsupported', '该电台暂不支持字幕')); return; }

        st.on = true;
        st.stationId = station.id;
        st.url = url;
        st.pending = [];
        st.shownSn = 0;
        st.shown = null;
        st.failures = 0;
        setBtnState(true);
        showOverlay(t('subtitleLoading', '字幕加载中…'), '');
        stopTimers();
        st.pollTimer = setInterval(poll, POLL_MS);
        st.tickTimer = setInterval(tick, TICK_MS);
        poll();
    }

    function stop(notify) {
        st.on = false;
        stopTimers();
        st.pending = [];
        setBtnState(false);
        hideOverlay();
        if (notify) toast(t('subtitleOff', '字幕已关闭'), 'info', 1600);
    }

    function stopTimers() {
        if (st.pollTimer) { clearInterval(st.pollTimer); st.pollTimer = null; }
        if (st.tickTimer) { clearInterval(st.tickTimer); st.tickTimer = null; }
    }

    function poll() {
        if (!st.on) return;
        var snap = currentStation();
        if (!snap || snap.id !== st.stationId) {
            // 换台：新台不支持就自动关，支持就重启一轮
            var nu = snap ? streamUrl(snap) : '';
            if (!snap || !/\.m3u8/i.test(nu) || !hlsRef()) { stop(false); return; }
            st.stationId = snap.id; st.url = nu; st.pending = []; st.shownSn = 0;
        }
        var sn = playingSn();
        if (!sn) return;
        st.lastSn = sn;
        var q = WORKER + '/api/subtitle?sn=' + sn + '&url=' + encodeURIComponent(st.url);
        fetch(q, { credentials: 'omit' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!st.on) return;
                if (!j || !j.supported) { stop(false); toast(t('subtitleUnsupported', '该电台暂不支持字幕')); return; }
                st.failures = 0;
                var known = {};
                for (var i = 0; i < st.pending.length; i++) known[st.pending[i].sn] = 1;
                if (st.shown) known[st.shown.sn] = 1;
                (j.captions || []).forEach(function (c) {
                    if (c.sn > st.shownSn && !known[c.sn] && c.translation) st.pending.push(c);
                });
                st.pending.sort(function (a, b) { return a.sn - b.sn; });
            })
            .catch(function () {
                st.failures++;
                if (st.failures >= 5) { stop(false); toast(t('subtitleUnsupported', '该电台暂不支持字幕')); }
            });
    }

    /** 每 500ms：播放进度走到哪一段，就上哪一段的字幕 */
    function tick() {
        if (!st.on) return;
        var a = audioEl();
        if (a && a.paused) { hideOverlay(); return; }
        var sn = playingSn();
        if (!sn) return;
        while (st.pending.length && st.pending[0].sn <= sn) {
            var c = st.pending.shift();
            st.shown = c;
            st.shownSn = c.sn;
            st.shownAt = Date.now();
            showOverlay(c.translation, c.text);
        }
        // 12s 没有新字幕就清屏，避免残留；不按 sn 跳变判断（拖缓冲/切段会误清）
        if (st.shown && Date.now() - st.shownAt > 12000) hideOverlay();
    }

    /** 当前台是否支持字幕：HLS（.m3u8）+ 有 hls.js 实例 */
    function supportedStation() {
        var station = currentStation();
        if (!station) return false;
        if (!/\.m3u8/i.test(streamUrl(station))) return false;
        return !!hlsRef();
    }

    // 初始化：注入 UI；只在「正在播 HLS 台」时显示按钮，
    // 避免首页悬浮无意义按钮，也避免 MP3 台点了才发现不支持。
    function boot() {
        ensureUi();
        setBtnState(false);
        setInterval(function () {
            var b = document.getElementById('brSubBtn');
            if (!b) return;
            var ok = supportedStation();
            if (!ok && st.on) stop(false);
            b.style.display = (ok || st.on) ? '' : 'none';
        }, 1000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    window.BRSubtitle = {
        toggle: toggle,
        start: start,
        stop: stop,
        isOn: function () { return st.on; },
        _isEntitled: isEntitled,
    };
})();
