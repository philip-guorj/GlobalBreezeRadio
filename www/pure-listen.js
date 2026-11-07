/**
 * pure-listen.js - P3 极简收音机「纯收听模式」
 *
 * 全屏“一台收音机”形态：一个台、一个动作，与浏览界面完全隔离。
 * 屏面元素（4 个，无音量条）：电台大图（复用 _stationIconResolve 图标管线）/ 台名（一行）/ 国家小字 / 播放大圆钮
 * 手势（2026-11-08 用户拍板）：
 *   - 右滑：轮播 封面 → 电台简介 → 相似推荐（末位再右滑回封面）
 *   - 左滑：回退一步；封面页左滑 = 退出回主页
 *   - 上滑 = 上一台，下滑 = 下一台（走 PlayerCore，与迷你栏/原生通知同步）
 *   - 点按（非列表区）= 播放/暂停
 * 入口（2026-11-07 用户拍板）：登录页模式选择（user-auth.js）+「我的」页入口（index.html + mine-page.js）；
 * 偏好设备级持久化 localStorage(brListenMode)；后台续播走既有原生链，不动。
 * 零新依赖：纯 CSS 过渡 + fetch /api/v1/stations/similar。
 */
(function () {
    'use strict';

    var MODE_KEY = 'brListenMode';
    var PANE_COUNT = 3;
    var SWIPE_THRESHOLD = 48;
    var AXIS_LOCK = 10;
    var TAP_MAX_DIST = 12;
    var TAP_MAX_MS = 300;

    var root = null;
    var el = {};
    var state = {
        open: false,
        pane: 0,
        stationKey: null,
        lastPaused: null,
        similar: [],
        similarFor: '',
        similarDone: false,
        timer: null,
        touch: null,
        trackTransitioning: true
    };

    function $(id) { return document.getElementById(id); }
    function t(key, fb) {
        try {
            var v = (typeof window.t === 'function') ? window.t(key) : null;
            if (v && v !== key) return v;
        } catch (e) {}
        return fb;
    }
    function dispatchMode(mode) {
        try {
            var ev;
            try { ev = new CustomEvent('pl-mode-changed', { detail: { mode: mode } }); }
            catch (e) { ev = document.createEvent('Event'); ev.initEvent('pl-mode-changed', false, false); ev.mode = mode; }
            window.dispatchEvent(ev);
        } catch (e) {}
    }

    // ---------- 偏好 ----------
    function getMode() {
        try { return localStorage.getItem(MODE_KEY) === 'pure' ? 'pure' : 'standard'; }
        catch (e) { return 'standard'; }
    }
    function setMode(mode) {
        var m = (mode === 'pure') ? 'pure' : 'standard';
        try { localStorage.setItem(MODE_KEY, m); } catch (e) {}
        syncEntries();
        dispatchMode(m);
        if (m === 'pure') open();
        else if (state.open) close();
    }
    // 登录页分段钮 + 我的页行值，两处入口的高亮态与持久值保持同步
    function syncEntries() {
        var m = getMode();
        var btns = document.querySelectorAll('[data-plmode]');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-plmode') === m;
            btns[i].classList.toggle('pl-mode-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }

    // ---------- 当前台 ----------
    function currentStation() {
        var idx = window.currentStationIndex;
        var list = window.stations;
        if (Array.isArray(list) && list.length) {
            if (typeof idx === 'number' && idx >= 0 && idx < list.length) return list[idx] || null;
            return list[0] || null;
        }
        return null;
    }
    function stationKey(st) {
        if (!st) return '';
        return String(st.station_uuid || st.id || st.name || '');
    }
    function stationName(st) {
        return st ? String(st.name || st.station_name || '').trim() : '';
    }
    function stationCountry(st) {
        if (!st) return '';
        var c = st.country || st.countrycode || '';
        return String(c).trim();
    }
    function stationLang(st) {
        if (!st) return '';
        var l = st.language || st.languagecodes || '';
        return String(l).trim();
    }
    function stationTags(st) {
        if (!st) return '';
        var g = st.tags_enriched || st.tags || '';
        return String(g).trim();
    }

    // ---------- DOM ----------
    function ensureDom() {
        if (root) return root;
        root = document.createElement('div');
        root.id = 'pureListenView';
        root.className = 'pl-view';
        root.innerHTML =
            '<div class="pl-bg" id="plBg" aria-hidden="true"></div>' +
            '<div class="pl-viewport" id="plViewport">' +
                '<div class="pl-track" id="plTrack">' +
                    '<section class="pl-panel pl-panel-cover">' +
                        '<div class="pl-art-wrap" id="plArtWrap"><img class="pl-art" id="plArt" alt=""></div>' +
                        '<div class="pl-name" id="plName"></div>' +
                        '<div class="pl-country" id="plCountry"></div>' +
                        '<button type="button" class="pl-play" id="plPlayBtn" aria-label="' + t('purePlayPause', '播放/暂停') + '">' +
                            '<svg class="pl-ico pl-ico-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>' +
                            '<svg class="pl-ico pl-ico-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>' +
                        '</button>' +
                        '<div class="pl-dots" id="plDots">' +
                            '<span class="pl-dot pl-dot-on"></span><span class="pl-dot"></span><span class="pl-dot"></span>' +
                        '</div>' +
                        '<div class="pl-hint" id="plHint"></div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-info">' +
                        '<div class="pl-info-card">' +
                            '<div class="pl-panel-title" id="plInfoTitle"></div>' +
                            '<div class="pl-info-name" id="plInfoName"></div>' +
                            '<div class="pl-info-row"><span id="plInfoCountryLabel"></span><b id="plInfoCountry"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoLangLabel"></span><b id="plInfoLang"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoTagsLabel"></span><b id="plInfoTags"></b></div>' +
                        '</div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-similar">' +
                        '<div class="pl-panel-title" id="plSimTitle"></div>' +
                        '<div class="pl-sim-list" id="plSimList"></div>' +
                    '</section>' +
                '</div>' +
            '</div>';
        document.body.appendChild(root);

        el.bg = $('plBg'); el.art = $('plArt'); el.name = $('plName'); el.country = $('plCountry');
        el.playBtn = $('plPlayBtn'); el.dots = $('plDots'); el.hint = $('plHint');
        el.track = $('plTrack'); el.viewport = $('plViewport');
        el.infoName = $('plInfoName'); el.infoCountry = $('plInfoCountry');
        el.infoLang = $('plInfoLang'); el.infoTags = $('plInfoTags');
        el.simList = $('plSimList');

        el.playBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (typeof window.togglePlay === 'function') window.togglePlay();
        });
        el.simList.addEventListener('click', function (e) {
            var row = e.target && e.target.closest ? e.target.closest('.pl-sim-row') : null;
            if (!row) return;
            e.stopPropagation();
            var i = parseInt(row.getAttribute('data-sim-idx'), 10);
            if (!isNaN(i)) playSimilar(i);
        });
        bindGestures();
        bindKeys();
        window.addEventListener('resize', applyTrackTransform);
        return root;
    }

    function bindKeys() {
        window.addEventListener('keydown', function (e) {
            if (!state.open) return;
            if (e.key === 'Escape') { close(); }
            else if (e.key === ' ' && (e.target === document.body || e.target === root)) {
                e.preventDefault();
                if (typeof window.togglePlay === 'function') window.togglePlay();
            }
        });
    }

    // ---------- 手势 ----------
    function bindGestures() {
        var opts = { passive: false };
        root.addEventListener('touchstart', function (e) {
            if (!state.open || e.touches.length !== 1) return;
            var tg = e.target;
            var inList = tg && tg.closest ? !!tg.closest('.pl-sim-list') : false;
            state.touch = {
                x0: e.touches[0].clientX, y0: e.touches[0].clientY, t0: Date.now(),
                axis: null, inList: inList, baseX: -state.pane * 100 / 3
            };
        }, opts);

        root.addEventListener('touchmove', function (e) {
            var tc = state.touch;
            if (!tc || !state.open) return;
            var dx = e.touches[0].clientX - tc.x0;
            var dy = e.touches[0].clientY - tc.y0;
            if (!tc.axis) {
                if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return;
                tc.axis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
                if (tc.axis === 'h') el.track.style.transition = 'none';
            }
            if (tc.axis === 'h') {
                e.preventDefault();
                var off = dx;
                // 两端橡皮筋：封面页左滑有阻尼（暗示可退出），末页右滑阻尼（暗示回卷）
                if ((state.pane === 0 && dx < 0) || (state.pane === PANE_COUNT - 1 && dx > 0)) off = dx * 0.35;
                var pct = off * 100 / (window.innerWidth * 3);
                el.track.style.transform = 'translate3d(' + (tc.baseX + pct) + '%,0,0)';
            } else if (tc.axis === 'v') {
                // 相似列表内：竖滑交给列表原生滚动（不切台、不抢手势）
                if (tc.inList) return;
                e.preventDefault();
                el.track.style.transform = 'translate3d(' + tc.baseX + '%,' + (dy * 0.22) + 'px,0)';
            }
        }, opts);

        root.addEventListener('touchend', function (e) {
            var tc = state.touch;
            if (!tc) return;
            state.touch = null;
            if (!state.open) return;
            var dx = (e.changedTouches[0] ? e.changedTouches[0].clientX : tc.x0) - tc.x0;
            var dy = (e.changedTouches[0] ? e.changedTouches[0].clientY : tc.y0) - tc.y0;
            el.track.style.transition = '';
            if (!tc.axis) {
                // 轻点 = 播放/暂停（列表区点击走行处理，不在这触发）
                if (Math.abs(dx) <= TAP_MAX_DIST && Math.abs(dy) <= TAP_MAX_DIST && (Date.now() - tc.t0) <= TAP_MAX_MS) {
                    var tg = e.target;
                    var interactive = tg && tg.closest ? !!tg.closest('button,.pl-sim-row,input,a') : false;
                    if (!interactive && typeof window.togglePlay === 'function') window.togglePlay();
                }
                return;
            }
            if (tc.axis === 'h') {
                if (dx > SWIPE_THRESHOLD) {
                    // 右滑 = 轮播前进（封面→简介→推荐→回卷封面）
                    setPane((state.pane + 1) % PANE_COUNT);
                } else if (dx < -SWIPE_THRESHOLD) {
                    if (state.pane > 0) setPane(state.pane - 1);
                    else close(); // 封面页左滑 = 退出回主页
                } else {
                    setPane(state.pane); // 回弹
                }
            } else if (tc.axis === 'v' && !tc.inList) {
                if (Math.abs(dy) >= SWIPE_THRESHOLD) {
                    var pc = window.PlayerCore;
                    if (dy < 0) { if (pc && pc.playPreviousStation) pc.playPreviousStation(); }
                    else { if (pc && pc.playNextStation) pc.playNextStation(); }
                }
                applyTrackTransform();
            }
        }, opts);
        root.addEventListener('touchcancel', function () {
            state.touch = null;
            if (el.track) el.track.style.transition = '';
            applyTrackTransform();
        });
    }

    // ---------- 轮播 ----------
    function setPane(n, instant) {
        state.pane = ((n % PANE_COUNT) + PANE_COUNT) % PANE_COUNT;
        el.track.style.transition = instant ? 'none' : '';
        applyTrackTransform();
        if (instant) { void el.track.offsetWidth; el.track.style.transition = ''; }
        var dots = el.dots ? el.dots.children : [];
        for (var i = 0; i < dots.length; i++) dots[i].classList.toggle('pl-dot-on', i === state.pane);
    }
    function applyTrackTransform() {
        if (!el.track) return;
        el.track.style.transform = 'translate3d(' + (-state.pane * 100 / 3) + '%,0,0)';
    }

    // ---------- 渲染 ----------
    function renderStation() {
        var st = currentStation();
        if (!st) {
            el.name.textContent = t('pureNoStation', '还没有可播放的电台');
            el.country.textContent = '';
            el.art.removeAttribute('src');
            el.art.style.display = 'none';
            el.bg.style.backgroundImage = '';
            el.infoName.textContent = '';
            el.infoCountry.textContent = '';
            el.infoLang.textContent = '';
            el.infoTags.textContent = '';
            return;
        }
        el.art.style.display = '';
        var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(st) : null;
        var src = (res && res.src) ? res.src : 'app-icon.png';
        el.art.src = src;
        el.name.textContent = stationName(st);
        el.country.textContent = stationCountry(st);
        // 背景：大图模糊铺底（暗色 scrim 由 CSS 负责，明暗双套）
        if (res && res.kind !== 'app') el.bg.style.backgroundImage = 'url("' + src + '")';
        else el.bg.style.backgroundImage = '';
        el.infoName.textContent = stationName(st);
        el.infoCountry.textContent = stationCountry(st) || '—';
        el.infoLang.textContent = stationLang(st) || '—';
        el.infoTags.textContent = stationTags(st) || '—';
        loadSimilar(st);
    }

    function renderPlayState(paused) {
        el.playBtn.classList.toggle('pl-paused', !!paused);
        el.playBtn.classList.toggle('pl-playing', !paused);
        el.playBtn.setAttribute('aria-label', paused ? t('purePlay', '播放') : t('purePause', '暂停'));
    }

    // ---------- 相似电台 ----------
    function loadSimilar(st) {
        var uuid = st.station_uuid || st.id || '';
        state.similarDone = false;
        if (state.similarFor === uuid && state.similar.length) { renderSimilar(); return; }
        state.similarFor = uuid;
        if (!uuid) { renderSimilar(); return; }
        renderSimilar(); // 先出「加载中」
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
        fetch(apiBase + '/stations/similar?station_uuid=' + encodeURIComponent(uuid) + '&limit=8',
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.similarFor !== uuid) return;
                state.similar = (data && Array.isArray(data.data)) ? data.data.slice(0, 8) : [];
                state.similarDone = true;
                renderSimilar();
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                if (state.similarFor === uuid) { state.similarDone = true; renderSimilar(); }
            });
    }

    function renderSimilar() {
        var st = currentStation();
        var loading = (state.similarFor === stationKey(st)) && !state.similarDone;
        var html = '';
        if (loading) {
            html = '<div class="pl-sim-empty">' + t('pureSimilarLoading', '加载中…') + '</div>';
        } else if (!state.similar.length) {
            html = '<div class="pl-sim-empty">' + t('pureSimilarEmpty', '暂无相似电台') + '</div>';
        } else {
            for (var i = 0; i < state.similar.length; i++) {
                var s = state.similar[i];
                var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(s) : null;
                var src = (res && res.src) ? res.src : 'app-icon.png';
                html += '<div class="pl-sim-row" data-sim-idx="' + i + '">' +
                    '<img class="pl-sim-art" src="' + src + '" alt="" loading="lazy">' +
                    '<span class="pl-sim-name">' + escapeHtml(stationName(s)) + '</span>' +
                    '<span class="pl-sim-country">' + escapeHtml(stationCountry(s)) + '</span>' +
                '</div>';
            }
        }
        el.simList.innerHTML = html;
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function playSimilar(i) {
        var s = state.similar[i];
        if (!s) return;
        var list = window.stations;
        if (!Array.isArray(list)) return;
        for (var j = 0; j < list.length; j++) {
            var m = list[j];
            if (!m) continue;
            var hit = (s.station_uuid && m.station_uuid === s.station_uuid) ||
                (s.id != null && (m.id === s.id || m.station_uuid === s.id));
            if (hit) {
                if (typeof window.playStation === 'function') window.playStation(j);
                return;
            }
        }
    }

    // ---------- 状态同步（轮询：换台/暂停态，轻量 300ms） ----------
    function startPolling() {
        stopPolling();
        state.timer = setInterval(function () {
            if (!state.open) { stopPolling(); return; }
            var st = currentStation();
            var key = stationKey(st);
            if (key !== state.stationKey) {
                state.stationKey = key;
                setPane(0, true); // 换台 → 回到封面
                renderStation();
            }
            var audio = $('audioPlayer');
            var paused = audio ? (audio.paused || audio.ended) : true;
            if (paused !== state.lastPaused) {
                state.lastPaused = paused;
                renderPlayState(paused);
            }
        }, 300);
    }
    function stopPolling() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
    }

    // ---------- 开/关 ----------
    function open() {
        if (state.open) return;
        ensureDom();
        state.open = true;
        state.pane = 0;
        state.lastPaused = null;
        setPane(0, true);
        root.classList.add('pl-active');
        try { document.body.classList.add('pl-open'); } catch (e) {}
        renderStation();
        syncEntries();
        startPolling();
        // 初始暂停态即时落定
        var audio = $('audioPlayer');
        renderPlayState(audio ? (audio.paused || audio.ended) : true);
        if (el.hint) el.hint.textContent = t('pureHint', '右滑看电台信息 · 左滑退出 · 上下滑切台 · 点按播放/暂停');
        if (el.infoTitle) el.infoTitle.textContent = t('pureInfoTitle', '电台信息');
        var simTitle = $('plSimTitle');
        if (simTitle) simTitle.textContent = t('pureSimilarTitle', '相似电台');
        if (el.infoCountry) {
            $('plInfoCountryLabel').textContent = t('pureInfoCountry', '国家/地区');
            $('plInfoLangLabel').textContent = t('pureInfoLanguage', '语言');
            $('plInfoTagsLabel').textContent = t('pureInfoTags', '标签');
        }
    }

    function close() {
        if (!state.open) return;
        state.open = false;
        root.classList.remove('pl-active');
        try { document.body.classList.remove('pl-open'); } catch (e) {}
        stopPolling();
    }

    // ---------- 入口事件 ----------
    // 登录页/我的页的分段钮用事件委托绑一次（登录卡 innerHTML 会被重建）
    function bindEntryDelegation() {
        document.addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('[data-plmode]') : null;
            if (!btn) return;
            var m = btn.getAttribute('data-plmode') === 'pure' ? 'pure' : 'standard';
            setMode(m);
        }, true);
    }
    bindEntryDelegation();
    // 语言切换后重刷纯收听页文案
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        try {
            window.eventBus.on('language-changed', function () { if (state.open) { renderStation(); renderSimilar(); } });
        } catch (e) {}
    }
    window.addEventListener('language-changed', function () { if (state.open) { renderStation(); renderSimilar(); } });

    window.PureListen = {
        getMode: getMode,
        setMode: setMode,
        open: open,
        close: close,
        isOpen: function () { return state.open; }
    };
    console.log('[pure-listen] 模块加载完成');
})();
