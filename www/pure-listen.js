/**
 * pure-listen.js - P3 极简收音机「纯收听模式」
 *
 * 全屏“一台收音机”形态：一个台、一个动作，与浏览界面完全隔离。
 * 屏面元素（4 个，无音量条）：电台大图（复用 _stationIconResolve 图标管线）/ 台名（一行）/ 国家小字 / 播放大圆钮
 * 手势（2026-11-08 用户拍板）：
 *   - 右滑：轮播 封面 → 电台简介 → 相似推荐（末位再右滑回卷封面）
 *   - 左滑：回退一步；封面页左滑 = 退出回主页
 *   - 上滑 = 上一台，下滑 = 下一台（在切台序列内循环）
 *   - 点按（非列表区）= 播放/暂停
 * 切台序列（2026-11-08 用户插入）：默认对接「收藏电台」列表，封面页顶部分段可切「推荐」列表
 *   （收藏为空时自动落到推荐；推荐数据里的台走 playStation，收藏里的外部台走 playStationByUrl 兜底）。
 * 入口（2026-11-07 用户拍板）：登录页模式选择（user-auth.js）+「我的」页入口（index.html + mine-page.js）；
 * 偏好设备级持久化 localStorage(brListenMode)；后台续播走既有原生链，不动。
 * 零新依赖：纯 CSS 过渡 + fetch /api/v1/stations/similar。
 */
(function () {
    'use strict';

    var MODE_KEY = 'brListenMode';        // standard | pure
    var LIST_KEY = 'brPureListSource';    // 推荐栏目 key（默认 recommend-favorites，见 SRC_SECTIONS）
    var PANE_COUNT = 3;
    var SWIPE_THRESHOLD = 48;
    var AXIS_LOCK = 10;
    var TAP_MAX_DIST = 12;
    var TAP_MAX_MS = 300;

    // 切台序列源 = 推荐页面全部栏目（横向 chips，横向滚动）；默认「我的收藏」
    var SRC_SECTIONS = [
        { key: 'recommend-favorites', i18n: 'pureSrcFav', fb: '我的收藏' },
        { key: 'recommend-personal', i18n: 'pureSrcPersonal', fb: '猜你喜欢' },
        { key: 'recommend-local-hot', i18n: 'pureSrcLocal', fb: '本地热播' },
        { key: 'recommend-global-hot', i18n: 'pureSrcGlobal', fb: '全球热播' },
        { key: 'recommend-playlist', i18n: 'pureSrcScene', fb: '场景歌单' },
        { key: 'recommend-nearby-station', i18n: 'pureSrcNearby', fb: '附近电台' }
    ];
    var SRC_DEFAULT = 'recommend-favorites';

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
        stepDir: 1,          // 1386: 最近换台方向（1=下一台/-1=上一台，驱动粘性换台动画）
        progFor: '',         // 1386: 节目名（EPG）在途请求守卫
        progCache: {},       // 1386: uuid → {ts, title}（60s 缓存，与 epg-now 同窗口）
        aiFor: '',           // 1386: AI 简介在途请求守卫
        timer: null,
        touch: null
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

    // ---------- 模式偏好 ----------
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

    // ---------- 切台序列（源 = 推荐页各栏目，默认「我的收藏」） ----------
    function validSrc(key) {
        for (var i = 0; i < SRC_SECTIONS.length; i++) if (SRC_SECTIONS[i].key === key) return true;
        return false;
    }
    function getListSource() {
        var k = null;
        try { k = localStorage.getItem(LIST_KEY); } catch (e) {}
        return validSrc(k) ? k : SRC_DEFAULT;
    }
    function setListSource(src) {
        var s = validSrc(src) ? src : SRC_DEFAULT;
        try { localStorage.setItem(LIST_KEY, s); } catch (e) {}
        syncSrcUI();
        if (state.open) renderStation(); // 换源后封面按新源当前台刷新
    }
    function syncSrcUI() {
        var s = getListSource();
        var btns = document.querySelectorAll('.pl-src-btn');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-plsrc') === s;
            btns[i].classList.toggle('pl-src-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }
    function activeList() {
        var sec = getListSource();
        if (typeof window._recommendSectionList === 'function') {
            var list = window._recommendSectionList(sec);
            if (Array.isArray(list) && list.length) return list;
        }
        // 兜底：栏目无数据（如猜你喜欢未加载 / 收藏为空）时，回退收藏→全量，保证序列可用
        var favs = (Array.isArray(window.favorites) && window.favorites.length) ? window.favorites : null;
        var recs = (Array.isArray(window.stations) && window.stations.length) ? window.stations : null;
        return favs || recs || [];
    }
    function findStationIndex(st) {
        var list = window.stations;
        if (!Array.isArray(list) || !st) return -1;
        var u = st.station_uuid, id = st.id, url = st.url_resolved || st.url;
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (!m) continue;
            if (u && m.station_uuid === u) return i;
            if (id != null && (m.id === id || m.station_uuid === id)) return i;
            if (url && (m.url === url || m.url_resolved === url)) return i;
        }
        return -1;
    }
    function playListStation(st) {
        if (!st) return;
        var si = findStationIndex(st);
        if (si >= 0) {
            if (typeof window.playStation === 'function') window.playStation(si);
            return;
        }
        // 收藏里的外部台（不在推荐数据里）：走既有 URL 播放兜底
        if (typeof window.playStationByUrl === 'function') {
            var url = st.url_resolved || st.url || '';
            if (url) window.playStationByUrl(url, stationName(st), st.favicon || '', st.station_uuid || st.id || '', null);
        }
    }
    function stepStation(dir) { // dir: 1=下一台, -1=上一台
        var list = activeList();
        if (!list || !list.length) return;
        var curKey = stationKey(currentStation());
        var idx = -1;
        for (var i = 0; i < list.length; i++) {
            if (stationKey(list[i]) === curKey) { idx = i; break; }
        }
        var n = (idx < 0) ? (dir === 1 ? 0 : list.length - 1) : (idx + dir + list.length) % list.length;
        playListStation(list[n]);
    }

    // ---------- 当前台 ----------
    function currentStation() {
        var idx = window.currentStationIndex;
        var list = window.stations;
        if (typeof idx === 'number' && idx >= 0 && Array.isArray(list) && idx < list.length && list[idx]) return list[idx];
        // 未在播：按当前序列源给“当前台”（收藏源→第一个收藏，推荐源→第一个推荐）
        var al = activeList();
        return (al && al.length) ? al[0] : null;
    }
    function stationKey(st) {
        if (!st) return '';
        return String(st.station_uuid || st.id || st.name || '');
    }
    function stationName(st) { return st ? String(st.name || st.station_name || '').trim() : ''; }
    function stationCountry(st) { return st ? String(st.country || st.countrycode || '').trim() : ''; }
    function stationLang(st) { return st ? String(st.language || st.languagecodes || '').trim() : ''; }
    function stationTags(st) { return st ? String(st.tags_enriched || st.tags || '').trim() : ''; }

    // ---------- DOM ----------
    function ensureDom() {
        if (root) return root;
        var srcBtns = '';
        for (var si = 0; si < SRC_SECTIONS.length; si++) {
            var sc = SRC_SECTIONS[si];
            srcBtns += '<button type="button" class="pl-src-btn" data-plsrc="' + sc.key + '" aria-pressed="false">' + t(sc.i18n, sc.fb) + '</button>';
        }
        root = document.createElement('div');
        root.id = 'pureListenView';
        root.className = 'pl-view';
        // 1386（方案A 阀式收音机）：调谐表盘刻度（60 格，每 5 格长刻）
        var dialTicks = '';
        for (var di = 0; di < 60; di++) {
            var dm = (di % 5 === 0);
            dialTicks += '<line class="pl-tick' + (dm ? ' pl-tick-major' : '') + '" x1="125" y1="' + (dm ? 9 : 5) + '" x2="125" y2="' + (dm ? 21 : 15) + '" stroke-width="' + (dm ? 1.6 : 1) + '" transform="rotate(' + (di * 6) + ' 125 125)"/>';
        }
        root.innerHTML =
            '<div class="pl-bg" id="plBg" aria-hidden="true"></div>' +
            '<div class="pl-viewport" id="plViewport">' +
                '<div class="pl-track" id="plTrack">' +
                    '<section class="pl-panel pl-panel-cover">' +
                        '<div class="pl-hero" id="plHero">' +
                            '<div class="pl-dial">' +
                                '<svg class="pl-dial-svg" viewBox="0 0 250 250" aria-hidden="true"><circle class="pl-dial-ring" cx="125" cy="125" r="121" fill="none"></circle><g>' + dialTicks + '</g></svg>' +
                                '<div class="pl-art-wrap" id="plArtWrap"><img class="pl-art" id="plArt" alt=""></div>' +
                            '</div>' +
                            '<div class="pl-name" id="plName"></div>' +
                            '<div class="pl-prog" id="plProg" style="display:none"></div>' +
                            '<div class="pl-country" id="plCountry"></div>' +
                        '</div>' +
                        '<div class="pl-src" id="plSrc">' + srcBtns + '</div>' +
                        '<div class="pl-ctrls">' +
                            '<button type="button" class="pl-ctl pl-prev" id="plPrevBtn" aria-label="' + t('purePrev', '上一台') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5l-10 7 10 7z"/></svg></button>' +
                            '<button type="button" class="pl-play" id="plPlayBtn" aria-label="' + t('purePlayPause', '播放/暂停') + '">' +
                                '<svg class="pl-ico pl-ico-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>' +
                                '<svg class="pl-ico pl-ico-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>' +
                            '</button>' +
                            '<button type="button" class="pl-ctl pl-next" id="plNextBtn" aria-label="' + t('pureNext', '下一台') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5l10 7-10 7z"/></svg></button>' +
                        '</div>' +
                        '<div class="pl-dots" id="plDots">' +
                            '<span class="pl-dot pl-dot-on"></span><span class="pl-dot"></span><span class="pl-dot"></span>' +
                        '</div>' +
                        '<div class="pl-hint" id="plHint"></div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-info">' +
                        '<div class="pl-panel-title" id="plInfoTitle"></div>' +
                        '<div class="pl-info-card">' +
                            '<div class="pl-info-name" id="plInfoName"></div>' +
                            '<div class="pl-info-row"><span id="plInfoCountryLabel"></span><b id="plInfoCountry"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoStateLabel"></span><b id="plInfoState"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoLangLabel"></span><b id="plInfoLang"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoTagsLabel"></span><b id="plInfoTags"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoDelayLabel"></span><b id="plInfoDelay"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoRateLabel"></span><b id="plInfoRate"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoTypeLabel"></span><b id="plInfoType"></b></div>' +
                            '<div class="pl-info-row"><span id="plInfoClicksLabel"></span><b id="plInfoClicks"></b></div>' +
                            '<div class="pl-info-ai"><span class="pl-info-ai-lab" id="plInfoAILabel"></span><span class="pl-info-ai-text" id="plInfoAI"></span></div>' +
                        '</div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-similar">' +
                        '<div class="pl-panel-title" id="plSimTitle"></div>' +
                        '<div class="pl-sim-grid" id="plSimList"></div>' +
                        '<div class="pl-sim-reason" id="plSimReason"></div>' +
                    '</section>' +
                '</div>' +
            '</div>';
        document.body.appendChild(root);

        el.bg = $('plBg'); el.art = $('plArt'); el.name = $('plName'); el.country = $('plCountry');
        el.hero = $('plHero'); el.prog = $('plProg');
        el.prev = $('plPrevBtn'); el.next = $('plNextBtn');
        el.playBtn = $('plPlayBtn'); el.dots = $('plDots'); el.hint = $('plHint');
        el.track = $('plTrack');
        el.infoName = $('plInfoName'); el.infoCountry = $('plInfoCountry');
        el.infoState = $('plInfoState'); el.infoDelay = $('plInfoDelay'); el.infoRate = $('plInfoRate');
        el.infoType = $('plInfoType'); el.infoClicks = $('plInfoClicks'); el.infoAI = $('plInfoAI');
        el.infoLang = $('plInfoLang'); el.infoTags = $('plInfoTags');
        el.simList = $('plSimList'); el.simReason = $('plSimReason');

        el.playBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            togglePlayOptimistic();
        });
        // 🔴 无图标/图标加载失败 → 直接落 APP 图标（与 _stationIconResolve 终态一致）
        el.art.addEventListener('error', function () {
            if (el.art && el.art.getAttribute('src') !== 'app-icon.png') el.art.src = 'app-icon.png';
        });
        el.prev.addEventListener('click', function (e) { e.stopPropagation(); stepStation(-1); });
        el.next.addEventListener('click', function (e) { e.stopPropagation(); stepStation(1); });
        el.simList.addEventListener('click', function (e) {
            var card = e.target && e.target.closest ? e.target.closest('.pl-sim-card') : null;
            if (!card) return;
            e.stopPropagation();
            var i = parseInt(card.getAttribute('data-sim-idx'), 10);
            if (!isNaN(i)) playSimilar(i);
        });
        bindGestures();
        bindKeys();
        return root;
    }

    function bindKeys() {
        window.addEventListener('keydown', function (e) {
            if (!state.open) return;
            if (e.key === 'Escape') close();
            else if (e.key === ' ' && (e.target === document.body || e.target === root)) {
                e.preventDefault();
                togglePlayOptimistic();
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
                // 右滑=退出（轻阻尼，拉开即走）；左滑=轮播切换（跟手前进）
                if (dx > 0) off = dx * 0.3;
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
                // 轻点 = 播放/暂停（按钮/列表行点击各自处理，不在这触发）
                if (Math.abs(dx) <= TAP_MAX_DIST && Math.abs(dy) <= TAP_MAX_DIST && (Date.now() - tc.t0) <= TAP_MAX_MS) {
                    var tg = e.target;
                    var interactive = tg && tg.closest ? !!tg.closest('button,.pl-sim-row,input,a') : false;
                    if (!interactive) togglePlayOptimistic();
                }
                return;
            }
            if (tc.axis === 'h') {
                if (dx > SWIPE_THRESHOLD) {
                    close(); // 右滑 = 退出回主页（任意页）
                } else if (dx < -SWIPE_THRESHOLD) {
                    setPane((state.pane + 1) % PANE_COUNT); // 左滑 = 轮播切换（封面→信息→相似，循环）
                } else {
                    setPane(state.pane); // 回弹
                }
            } else if (tc.axis === 'v' && !tc.inList) {
                if (Math.abs(dy) >= SWIPE_THRESHOLD) stepStation(dy < 0 ? -1 : 1); // 上滑=上一台，下滑=下一台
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
        if (el.track) el.track.style.transform = 'translate3d(' + (-state.pane * 100 / 3) + '%,0,0)';
    }

    // ---------- 渲染 ----------
    function renderStation() {
        var st = currentStation();
        if (!st) {
            el.name.textContent = t('pureNoStation', '还没有可播放的电台');
            el.country.textContent = '';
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

    // ---------- 播放/暂停：点击乐观翻转 + audio 事件回正（不等 300ms 轮询） ----------
    function togglePlayOptimistic() {
        if (typeof window.togglePlay !== 'function') return;
        var audio = $('audioPlayer');
        var wasPaused = audio ? (audio.paused || audio.ended) : (state.lastPaused === true);
        window.togglePlay();
        state.lastPaused = !wasPaused;
        renderPlayState(!wasPaused);
    }
    function bindAudioSync() {
        var audio = $('audioPlayer');
        if (!audio) return;
        var sync = function () {
            var paused = audio.paused || audio.ended;
            if (paused !== state.lastPaused) { state.lastPaused = paused; renderPlayState(paused); }
        };
        var evts = ['play', 'playing', 'pause', 'ended', 'error', 'waiting', 'canplay'];
        for (var i = 0; i < evts.length; i++) { try { audio.addEventListener(evts[i], sync); } catch (e) {} }
    }
    // ---------- 换台动画：hero 区块交叉淡入 + 轻微位移（~300ms，一次） ----------
    function animateHero() {
        if (!el.track) return;
        var cover = el.track.querySelector('.pl-panel-cover');
        if (!cover) return;
        cover.classList.remove('pl-switching');
        void cover.offsetWidth; // 强制回流重启动画
        cover.classList.add('pl-switching');
        if (animateHero._t) clearTimeout(animateHero._t);
        animateHero._t = setTimeout(function () { cover.classList.remove('pl-switching'); }, 340);
    }

    function renderStaticLabels() {
        if (el.hint) el.hint.textContent = t('pureHint', '左滑看电台信息 · 右滑退出 · 上下滑切台 · 点按播放/暂停');
        var infoTitle = $('plInfoTitle');
        if (infoTitle) infoTitle.textContent = t('pureInfoTitle', '电台信息');
        var simTitle = $('plSimTitle');
        if (simTitle) simTitle.textContent = t('pureSimilarTitle', '相似电台');
        var cl = $('plInfoCountryLabel'), ll = $('plInfoLangLabel'), tl = $('plInfoTagsLabel');
        if (cl) cl.textContent = t('pureInfoCountry', '国家/地区');
        if (ll) ll.textContent = t('pureInfoLanguage', '语言');
        if (tl) tl.textContent = t('pureInfoTags', '标签');
        var srcBtns = document.querySelectorAll('.pl-src-btn');
        for (var i = 0; i < srcBtns.length; i++) {
            var k = srcBtns[i].getAttribute('data-plsrc');
            for (var j = 0; j < SRC_SECTIONS.length; j++) {
                if (SRC_SECTIONS[j].key === k) { srcBtns[i].textContent = t(SRC_SECTIONS[j].i18n, SRC_SECTIONS[j].fb); break; }
            }
        }
    }

    // ---------- 相似电台 ----------
    function loadSimilar(st) {
        var uuid = st.station_uuid || st.id || '';
        state.similarDone = false;
        if (state.similarFor === uuid && state.similar.length) { renderSimilar(); return; }
        state.similarFor = uuid;
        if (!uuid) { state.similarDone = true; renderSimilar(); return; }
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

    function playSimilar(i) { playListStation(state.similar[i]); }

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
                animateHero();    // 换台 → hero 区块交叉淡入 + 轻微位移（一次，~300ms）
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
        bindAudioSync();
        state.open = true;
        state.pane = 0;
        state.lastPaused = null;
        setPane(0, true);
        root.classList.add('pl-active');
        try { document.body.classList.add('pl-open'); } catch (e) {}
        renderStation();
        renderStaticLabels();
        syncEntries();
        syncSrcUI();
        state.stationKey = stationKey(currentStation()); // 基线：首帧不算换台，避免误触发切换动画
        startPolling();
        var audio = $('audioPlayer');
        renderPlayState(audio ? (audio.paused || audio.ended) : true);
    }

    function close() {
        if (!state.open) return;
        state.open = false;
        root.classList.remove('pl-active');
        try { document.body.classList.remove('pl-open'); } catch (e) {}
        stopPolling();
    }

    // ---------- 入口事件（登录页/我的页分段钮，事件委托绑一次；登录卡 innerHTML 会被重建） ----------
    document.addEventListener('click', function (e) {
        var tg = e.target;
        if (!tg || !tg.closest) return;
        var srcBtn = tg.closest('[data-plsrc]');
        if (srcBtn) {
            setListSource(srcBtn.getAttribute('data-plsrc'));
            return;
        }
        var modeBtn = tg.closest('[data-plmode]');
        if (modeBtn) setMode(modeBtn.getAttribute('data-plmode') === 'pure' ? 'pure' : 'standard');
    }, true);

    // 语言切换后重刷纯收听页文案
    function onLangChanged() {
        if (!state.open) return;
        renderStaticLabels();
        renderStation();
    }
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        try { window.eventBus.on('language-changed', onLangChanged); } catch (e) {}
    }
    window.addEventListener('language-changed', onLangChanged);

    window.PureListen = {
        getMode: getMode,
        setMode: setMode,
        getListSource: getListSource,
        setListSource: setListSource,
        open: open,
        close: close,
        isOpen: function () { return state.open; }
    };

    // ---------- 极简模式：点击电台播放后自动弹出极简页 ----------
    // 收听模式 = 「极简」时，任何入口（推荐页 / 收藏 / 探索 / 搜索）点击电台开始播放，
    // 都自动打开纯收听全屏页；已打开时不重复触发；纯收听内部切台（playListStation → playStation）
    // 也走这里，会被 state.open 拦住，不会循环。
    (function () {
        var _origPlayStation = window.playStation;
        if (typeof _origPlayStation !== 'function') return;
        window.playStation = function () {
            var r = _origPlayStation.apply(this, arguments);
            if (getMode() === 'pure' && !state.open) {
                // 等播放侧把 currentStationIndex 等状态落定，再开全屏，避免首帧显示旧台
                setTimeout(function () {
                    if (!state.open) {
                        try { open(); } catch (e) { console.error('[pure-listen] auto open failed:', e); }
                    }
                }, 80);
            }
            return r;
        };
    })();

    console.log('[pure-listen] 模块加载完成');
})();
