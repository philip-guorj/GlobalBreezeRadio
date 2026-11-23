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
    var POLL_MS = 1200;   // 预热更快；命中缓存时请求很便宜
    var TICK_MS = 500;

    var st = {
        on: false,
        stationId: null,
        url: '',
        pollTimer: null,
        tickTimer: null,
        pending: [],
        unsupported: 0,
        dueAt: 0,
        latestSn: 0,
        avgDur: 6.4,
        snOffset: 3,
        probed: false,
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

    // ---------- SVIP 权益（字幕单独购买，与 VIP 完全无关）----------
    // 注意：这里刻意不读 Entitlement.isVip()——字幕是 SVIP 单独权益，
    // 普通 VIP 不包含。服务端 SVIP 字段接入前用本地标记占位。
    function isEntitled() {
        try {
            if (new URLSearchParams(location.search).get('sub') === '1') return true; // 沙箱测试通道
            return localStorage.getItem('br_svip_subtitle_entitled') === '1';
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

    /** 播放位置所在的分片（按 audio.currentTime 在 frag list 里定位）。
     *  不能用 hls.fragPlaying —— 部分流它为空/滞后；更不能用播放列表最后一片
     *  （那是直播边缘，会比声音早十几秒，正是「字幕领先」的来源）。 */
    function fragAtPlayback() {
        var h = hlsRef();
        var a = audioEl();
        if (!h || !a) return null;
        try {
            var d = h.latestLevelDetails;
            if (d && d.fragments && d.fragments.length) {
                var t = a.currentTime;
                for (var i = 0; i < d.fragments.length; i++) {
                    var f = d.fragments[i];
                    if (t >= f.start && t < f.start + f.duration) return f;
                }
                if (t < d.fragments[0].start) return d.fragments[0];
                // 播放位置已越过当前已知窗口末尾（level details 还没刷新）：
                // 先返回最后一片保持轮询，刷新后自然纠正。
                // 否则这里返回 null → poll 直接 return → 字幕「一阵子后不再更新」。
                return d.fragments[d.fragments.length - 1];
            }
            var fp = h.fragPlaying;
            if (fp && typeof fp.sn === 'number') return fp;
        } catch (e) { /* ignore */ }
        return null;
    }

    /** 当前播放位置对应的分片序号（多级回退，保证「永远有 sn 可轮询」）：
     *  ① 用 latestLevelDetails.fragments 按 currentTime 精确定位；
     *  ② 定位不到（details 未刷新/为空）→ 用 hls.js 的 latency 与最近一次
     *     latest_sn 反推（sn ≈ latest_sn − latency/分片时长）；
     *  ③ fragPlaying；
     *  ④ 上一次的值。 */
    function currentSn() {
        var f = fragAtPlayback();
        if (f && typeof f.sn === 'number') {
            // 自校准：播放位置与直播边缘差几个分片（hls.js 默认 3）。
            // 之后即使拿不到 frag list，也能按这个偏移反推当前 sn。
            if (st.latestSn && f.sn <= st.latestSn) st.snOffset = st.latestSn - f.sn;
            return f.sn;
        }
        if (st.latestSn) return Math.max(1, st.latestSn - (st.snOffset || 3));
        var h = hlsRef();
        if (h && h.fragPlaying && typeof h.fragPlaying.sn === 'number') return h.fragPlaying.sn;
        return st.lastSn || 0;
    }

    /** 字幕相对分片起点延后多少毫秒再上屏。
     *  一段 6.4s 音频的整段文字如果一进分片就显示，会比真正说到那句话早最多几秒；
     *  默认 1200ms 作为折中，可在控制台 BRSubtitle.setLeadMs(ms) 调。 */
    var LEAD_MS = 0;
    try { var _lm = Number(localStorage.getItem('br_sub_lead_ms')); if (_lm > 0) LEAD_MS = _lm; } catch (e) { /* ignore */ }

    // ---------- UI ----------
    function pureBox() {
        var b = document.getElementById('plSubbox');
        return (b && document.getElementById('plCcBtn')) ? b : null;
    }

    function ensureUi() {
        var box = pureBox();
        if (box) {
            var cc = document.getElementById('plCcBtn');
            if (!cc.dataset.brWired) {
                cc.dataset.brWired = '1';
                cc.addEventListener('click', toggle);
            }
            // 极简播放页存在时不注入浮动按钮（字幕入口只在页内）
            var fb = document.getElementById('brSubBtn');
            if (fb && fb.style.display !== 'none') fb.style.display = 'none';
            return;
        }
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
        var tEl = document.getElementById('plSubTrans');
        var oEl = document.getElementById('plSubOrig');
        if (tEl) { tEl.textContent = trans || ''; if (oEl) oEl.textContent = orig || ''; return; }
        var o = document.getElementById('brSubOverlay');
        if (!o) return;
        o.querySelector('.br-sub-trans').textContent = trans || '';
        o.querySelector('.br-sub-orig').textContent = orig || '';
        o.classList.add('br-sub-visible');
    }

    function hideOverlay() {
        var tEl = document.getElementById('plSubTrans');
        if (tEl) { tEl.textContent = ''; var oEl = document.getElementById('plSubOrig'); if (oEl) oEl.textContent = ''; return; }
        var o = document.getElementById('brSubOverlay');
        if (o) o.classList.remove('br-sub-visible');
    }

    function setBtnState(on) {
        var cc = document.getElementById('plCcBtn');
        if (cc) cc.setAttribute('aria-pressed', on ? 'true' : 'false');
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
        var sn = currentSn();
        if (!sn && st.probed) return;   // 已知 latest 却仍算不出 sn，等下一次
        st.lastSn = sn || st.lastSn;
        var q = WORKER + '/api/subtitle?sn=' + sn + '&url=' + encodeURIComponent(st.url);
        fetch(q, { credentials: 'omit' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!st.on) return;
                if (!j || !j.supported) {
                    st.unsupported = (st.unsupported || 0) + 1;
                    if (st.unsupported >= 3) { stop(false); toast(t('subtitleUnsupported', '该电台暂不支持字幕')); }
                    return;
                }
                st.failures = 0;
                st.unsupported = 0;
                st.probed = true;
                if (j.latest_sn) st.latestSn = j.latest_sn;
                if (j.avg_duration_s) st.avgDur = j.avg_duration_s;
                var known = {};
                for (var i = 0; i < st.pending.length; i++) known[st.pending[i].sn] = 1;
                if (st.shown) known[st.shown.sn] = 1;
                (j.captions || []).forEach(function (c) {
                    if (c.sn > st.shownSn && !known[c.sn] && c.translation) st.pending.push(c);
                });
                st.pending.sort(function (a, b) { return a.sn - b.sn; });
            })
            .catch(function () {
                // 网络抖动不停用：继续按 2s 重试（此前 5 次失败就整体停掉，
                // 表现就是「字幕一阵子后消失、要重新点 CC」）
                st.failures++;
            });
    }

    /** 每 500ms：播放进度真的走到某段（并过 LEAD_MS）才上屏；
     *  字幕保持到下一句/暂停/关闭，不再「过一会儿自动消失」。 */
    function tick() {
        if (!st.on) return;
        var a = audioEl();
        if (!a) return;
        if (a.paused) return; // 暂停不清屏，恢复后继续
        var f = fragAtPlayback();
        var sn = currentSn();
        if (!sn) return;
        var t = a.currentTime;
        while (st.pending.length) {
            var c = st.pending[0];
            var due = f
                ? ((c.sn < f.sn) || (c.sn === f.sn && (t - f.start) * 1000 >= LEAD_MS))
                : (c.sn <= sn);
            if (!due) break;
            // 统一延后 LEAD_MS 再上屏：整段文字在分片一开始就显示，会比真正
            // 说到那句话早几秒（用户反馈「字幕领先」的主要残余来源）。
            if (!st.dueAt) st.dueAt = Date.now() + LEAD_MS;
            if (Date.now() < st.dueAt) break;
            st.dueAt = 0;
            st.pending.shift();
            // 落后超过 2 段的字幕直接丢弃，避免积压后一次性刷屏
            if (f && c.sn < f.sn - 2) continue;
            st.shown = c;
            st.shownSn = c.sn;
            st.shownAt = Date.now();
            showOverlay(c.translation, c.text);
        }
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
            ensureUi();  // 极简播放页是懒创建的：每次检查一次，出现后接管 UI
            var ok = supportedStation();
            var station = currentStation();
            var url = streamUrl(station);
            if (st.on && (!station || !/\.m3u8/i.test(url))) stop(false);
            var box = document.getElementById('plSubbox');
            if (box) {
                box.hidden = !(ok || st.on);
                var floatBtn = document.getElementById('brSubBtn');
                if (floatBtn) floatBtn.style.display = 'none';
            }
            var b = document.getElementById('brSubBtn');
            if (b) b.style.display = (ok || st.on) ? '' : 'none';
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
        setLeadMs: function (ms) {
            LEAD_MS = Math.max(0, Number(ms) || 0);
            try { localStorage.setItem('br_sub_lead_ms', String(LEAD_MS)); } catch (e) { /* ignore */ }
            return LEAD_MS;
        },
        getLeadMs: function () { return LEAD_MS; },
        _debug: function () {
            var f = fragAtPlayback();
            return { on: st.on, sn: f ? f.sn : null, t: (audioEl()||{}).currentTime,
                     pending: st.pending.length, shown: st.shown ? st.shown.sn : null,
                     latest: st.latestSn, avg: st.avgDur, offset: st.snOffset, probed: st.probed,
                     failures: st.failures, unsupported: st.unsupported, url: st.url.slice(0,60) };
        },
        _isEntitled: isEntitled,
    };
})();
