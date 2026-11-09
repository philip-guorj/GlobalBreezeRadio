/**
 * pure-listen.js - P3 极简收音机「纯收听模式」
 *
 * 全屏“一台收音机”形态：一个台、一个动作，与浏览界面完全隔离。
 * 屏面元素（4 个，无音量条）：电台大图（复用 _stationIconResolve 图标管线）/ 台名（一行）/ 国家小字 / 播放大圆钮
 * 手势（2026-11-08 用户拍板，1386 方案A 更新）：
 *   - 左滑：翻面 封面 → 电台信息 → 相似电台（循环、不回弹，3D 翻面效果）
 *   - 右滑：退出回主页（任意页）
 *   - 上滑 = 上一台，下滑 = 下一台（粘性换台动画；序列内循环无尽头；1399 跟手阻尼 + 松手弹性回滑）
 *   - 1399：取消整页轻点播控（空白处点按不再播控，仅播放/暂停按钮响应）；封面页加节目单（EPG 当前+后续）
 *   - 1400：表盘刻度环 → 旋钮（用户拍板方向③）：滚花+指针整组按台在列表中的位置旋转，切台随转
 *   - 1405：上下滑换台仅封面页；左右滑改双向翻页（三页循环），右上角 × 退出（过渡）
 *   - 1406：顶部下滑退出（用户拍板方向②）：从屏幕顶区（96px）起手、下滑=跟手拉出+淡出，过 64px 松手退出；与封面页换台/翻页不冲突
 *   - 1407：播放按钮状态改走权威源——ExoPlayer（APK 原生播放）时 DOM audio 不播放，#playIcon 类（player-core 维护）为准；Web 播放才用 audio 元素
 *   - 1409：信息页去掉数据表格（国家/省州/语言/标签/延迟/语速/类型/点击数），只留台名 + AI 简介（字号放大）
 *   - 1410：图标统一源头（以页面卡片图标为准）：极简页大图标打 data-fav-bgkey 进入落定同步链（_faviconLoadOk/_favBgApplyToKey），与迷你栏/通知栏同一来源；直连台（direct-*）相似/AI 无数据时给出可见说明
 *   - 1413：相似卡片图标加载失败（代理 404 等）兜底 APP 图标（此前裸 img 无 onerror，个别台显示空白）
 *   - 1414：切台序列 chips 全栏目兜底——DOM 收集并上静态标准栏目（主页异步加载时节流不缺项），开页后每 2s 重收集（栏目变化才重绘，保滚动位置与选中态）
 *   - 1411：相似列表去近似重复（去填充词后同名/词集包含即合并，如「KEXP 90.3 FM Seattle」「KEXP 90.3 Seattle, WA」）；国家名过长改显示 2 位代码（避免「United Stat…」截断）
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
    var TOP_EXIT_ZONE = 96;   // 1406: 顶区高度（touchstart 落在此区 → 竖滑预留退出）
    var EXIT_RELEASE = 64;    // 1406: 顶区下滑松手退出阈值

    // 切台序列源 = 主页（推荐页）实际存在的全部栏目（1391 插入：主页所有栏目都是切换对象，
    // 以主页 DOM 为准动态收集，主页加栏目后极简页自动跟上）。SRC_SECTIONS 仅作键→文案映射
    // 与主页未渲染时的兜底清单；默认「我的收藏」。
    var SRC_SECTIONS = [
        { key: 'recommend-favorites', i18n: 'pureSrcFav', fb: '我的收藏' },
        { key: 'recommend-personal', i18n: 'pureSrcPersonal', fb: '猜你喜欢' },
        { key: 'recommend-local-hot', i18n: 'pureSrcLocal', fb: '本地热播' },
        { key: 'recommend-global-hot', i18n: 'pureSrcGlobal', fb: '全球热播' },
        { key: 'recommend-playlist', i18n: 'pureSrcScene', fb: '场景歌单' },
        { key: 'recommend-nearby-station', i18n: 'pureSrcNearby', fb: '附近电台' }
    ];
    var SRC_DEFAULT = 'recommend-favorites';
    var srcSections = SRC_SECTIONS.slice(); // 当前生效栏目（open 时按主页 DOM 刷新）

    function srcLabelOf(key) {
        for (var i = 0; i < SRC_SECTIONS.length; i++) if (SRC_SECTIONS[i].key === key) return SRC_SECTIONS[i];
        return null;
    }
    // 以主页推荐区 DOM 为准收集栏目（key + 栏目标题），保证「主页上的所有栏目」都能切
    function collectSrcSections() {
        var out = [];
        var seen = {};
        try {
            var secs = document.querySelectorAll('.recommend-section[data-section-key]');
            for (var i = 0; i < secs.length; i++) {
                var sec = secs[i];
                var key = sec.getAttribute('data-section-key') || '';
                if (!key || seen[key]) continue;
                var title = '';
                var titleEl = sec.querySelector('.serif-group-title');
                if (titleEl) {
                    var node = titleEl.firstChild; // 标题首文本节点（其后是副标题 span）
                    while (node) {
                        if (node.nodeType === 3 && node.nodeValue.trim()) { title = node.nodeValue.trim(); break; }
                        node = node.nextSibling;
                    }
                }
                seen[key] = true;
                var known = srcLabelOf(key);
                out.push({ key: key, i18n: known ? known.i18n : null, fb: title || (known ? known.fb : key) });
            }
        } catch (e) {}
        // 1414：并上静态标准栏目——主页栏目异步加载（猜你喜欢/热播/歌单/附近）时 chips 不再缺项；
        // 主页后续新增的非常规栏目仍按 DOM 顺序排在前（seen 去重）
        for (var si2 = 0; si2 < SRC_SECTIONS.length; si2++) {
            var sc2 = SRC_SECTIONS[si2];
            if (!seen[sc2.key]) { seen[sc2.key] = true; out.push({ key: sc2.key, i18n: sc2.i18n, fb: sc2.fb }); }
        }
        return out;
    }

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
        knobAngle: 0,      // 1400: 旋钮累积角（不取模，保证换台时按方向短弧旋转）
        progFor: '',         // 1386: 节目名（EPG）在途请求守卫
        progCache: {},       // 1386: uuid → {ts, title}（60s 缓存，与 epg-now 同窗口）
        aiFor: '',           // 1386: AI 简介在途请求守卫
        schedFor: '',        // 1401: /schedule 在途请求守卫
        schedCache: {},      // 1401: uuid → {ts, data}（30 分钟，按需抓取结果）
        progFrom: '',        // 1403: 节目区数据源（'epg'/'schedule'/'icy'）
        srcTimer: null,      // 1414: chips 重收集计时器
        icyFor: '',          // 1403: /stream-now 在途守卫
        icyTimer: null,      // 1403: ICY 30s 刷新计时器
        icyTitle: '',
        seqSig: '',          // 1422: 切台序列指纹（栏目全量数据到货后重对齐旋钮/序列）
        sleepEnd: 0,         // 1419: 定时关闭截止时间（epoch ms，持久化 brPureSleepEnd）
        sleepMins: 0,        // 1419: 当前选定时长（标记菜单选中项）
        sleepTimer: null,    // 1419: 定时 1s 滴答（模块级，关页不停）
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
        if (!key) return false;
        for (var i = 0; i < srcSections.length; i++) if (srcSections[i].key === key) return true;
        // 1418：主页栏目由外部（playStationByEl）按 DOM key 写入，尚未进 srcSections 也认可
        try { if (document.querySelector('.recommend-section[data-section-key="' + key + '"]')) return true; } catch (e) {}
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
        if (state.open) {
            renderStation(); // 换源后封面按新源当前台刷新
            ensureSrcList();          // 1422：换栏目即确保该栏目全量数据
            state.seqSig = '';
            refreshSeqIfChanged();
        }
    }
    function sameSrcList(next) {
        if (!next || next.length !== srcSections.length) return false;
        for (var i = 0; i < next.length; i++) {
            if (next[i].key !== srcSections[i].key || next[i].fb !== srcSections[i].fb) return false;
        }
        return true;
    }
    function syncSrcUI(rebuild) {
        var domRebuild = false;
        if (rebuild) {
            var next = collectSrcSections();
            if (!sameSrcList(next)) { srcSections = next; domRebuild = true; } // 1414：栏目没变化不重绘
        }
        var s = getListSource();
        if (!validSrc(s)) s = (srcSections.length ? srcSections[0].key : SRC_DEFAULT);
        var btns = document.querySelectorAll('.pl-src-btn');
        if (domRebuild) {
            var host = $('plSrc');
            if (host) {
                var html = '';
                for (var k = 0; k < srcSections.length; k++) {
                    var sc = srcSections[k];
                    var lab = sc.i18n ? t(sc.i18n, sc.fb) : sc.fb;
                    html += '<button type="button" class="pl-src-btn" data-plsrc="' + sc.key + '" aria-pressed="false">' + lab + '</button>';
                }
                host.innerHTML = html;
                btns = document.querySelectorAll('.pl-src-btn');
            }
        }
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-plsrc') === s;
            btns[i].classList.toggle('pl-src-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }
    // ---------- 1422：栏目全量读取（口径=主页该栏目展示的全套电台，非后台全量榜） ----------
    function ensureSrcList() {
        if (typeof window._ensureRecommendSectionList === 'function') {
            try { window._ensureRecommendSectionList(getListSource()); } catch (e) {}
        }
    }
    function refreshSeqIfChanged() {
        var list = activeList();
        var sig = list.length + ':' + (list.length ? stationKey(list[0]) : '');
        if (sig === state.seqSig) return;
        state.seqSig = sig;
        // 序列变化：旋钮指针对齐当前台（重算位置角，instant）
        var cur = stationKey(currentStation());
        var pos = 0;
        for (var i = 0; i < list.length; i++) { if (stationKey(list[i]) === cur) { pos = i; break; } }
        state.knobAngle = pos * (360 / Math.max(list.length, 1));
        setKnobAngle(true);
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
    function _normUrl(st) {
        if (!st) return '';
        var u = String(st.url_resolved || st.url || '').trim().toLowerCase();
        if (u.indexOf('http://') === 0) u = u.slice(7);
        if (u.indexOf('https://') === 0) u = u.slice(8);
        while (u.charAt(u.length - 1) === '/') u = u.slice(0, -1);
        return u;
    }
    function stepStation(dir) { // dir: 1=下一台, -1=上一台
        var list = activeList();
        if (!list || !list.length) return;
        state.stepDir = dir; // 1386：记录换台方向，驱动粘性换台动画
        var cur = currentStation();
        var curKey = stationKey(cur);
        var idx = -1;
        for (var i = 0; i < list.length; i++) {
            if (stationKey(list[i]) === curKey) { idx = i; break; }
        }
        // 1428：key（uuid/id/name）对不上时用播放地址兜底匹配——直连台/收藏外部台无目录 id，
        // 匹配失败时「下一台」会固定落 0 位（若是当前台自身则永远不切台，只转旋钮）
        if (idx < 0) {
            var cu = _normUrl(cur);
            if (cu) {
                for (var j = 0; j < list.length; j++) {
                    if (_normUrl(list[j]) === cu) { idx = j; break; }
                }
            }
        }
        var n;
        if (idx < 0) {
            // 当前台不在本序列（跨栏目/直连）：下一台=序列里第一个「不同的台」，上一台=最后一个不同的台
            n = (dir === 1) ? 0 : list.length - 1;
            while (n < list.length && n >= 0 && (stationKey(list[n]) === curKey || (n === 0 && _normUrl(list[n]) === _normUrl(cur)))) {
                if (n === list.length - 1) break;
                n += dir;
            }
            if (dir === 1) {
                n = 0;
                for (var a = 0; a < list.length; a++) { if (stationKey(list[a]) !== curKey && _normUrl(list[a]) !== _normUrl(cur)) { n = a; break; } }
            } else {
                n = list.length - 1;
                for (var b = list.length - 1; b >= 0; b--) { if (stationKey(list[b]) !== curKey && _normUrl(list[b]) !== _normUrl(cur)) { n = b; break; } }
            }
        } else {
            n = (idx + dir + list.length) % list.length;
        }
        // 兜底：目标位还是当前台自身（整序列同 key 等极端情况）→ 跳过一位
        if (n === idx && list.length > 1) n = (n + 1) % list.length;
        playListStation(list[n]);
        // 1400：旋钮随换台转动（整圈=整份列表，一格一台；方向随换台方向）
        state.knobAngle += dir * (360 / Math.max(list.length, 1));
        setKnobAngle(false);
    }
    // 旋钮转角（instant=打开/重置时不做过渡）；CSS transition 440ms 与粘性换台动画同曲线
    function setKnobAngle(instant) {
        var k = el.knob;
        if (!k) return;
        if (instant) k.style.transition = 'none';
        k.style.transform = 'rotate(' + state.knobAngle + 'deg)';
        if (instant) { void k.getBoundingClientRect(); k.style.transition = ''; }
    }

    // ---------- 当前台 ----------
    function currentStation() {
        // 1391：优先取播放核心记录的当前台（__BR._currentPlayingStation），覆盖
        // playDirectUrl 直连的列表外电台（相似电台点击等），与推荐页 _isStationPlaying 同源；
        // 取不到再退回 currentStationIndex。
        var cur = null;
        try { cur = (window.__BR && window.__BR._currentPlayingStation) || null; } catch (e) {}
        if (cur) return cur;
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

    // 1391（插入①）：VIP 权益判定（AI 简介 / 相似电台推荐）
    function isVipNow() {
        try { return !!(window.Entitlement && typeof window.Entitlement.isVip === 'function' && window.Entitlement.isVip()); }
        catch (e) { return false; }
    }
    function showVipPrompt(feature) {
        try { if (window.Entitlement && typeof window.Entitlement.showVipPrompt === 'function') window.Entitlement.showVipPrompt(feature); } catch (e) {}
    }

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
        // 1400（表盘→旋钮，用户拍板方向③）：去 60 格刻度；旋钮 = 12 条滚花 + 12 点位粗指针，
        // 整组按「当前台在切台列表中的位置」旋转（整圈=整份列表），切台时 440ms 随转
        var knobKnurl = '';
        for (var di = 0; di < 12; di++) {
            knobKnurl += '<line class="pl-knob-knurl" x1="125" y1="13" x2="125" y2="20" transform="rotate(' + (di * 30) + ' 125 125)"/>';
        }
        var knobInner = '<line class="pl-knob-pointer" x1="125" y1="4" x2="125" y2="18"/>' + knobKnurl;
        root.innerHTML =
            '<div class="pl-bg" id="plBg" aria-hidden="true"></div>' +
            '<div class="pl-viewport" id="plViewport">' +
                '<div class="pl-track" id="plTrack">' +
                    '<section class="pl-panel pl-panel-cover">' +
                        '<div class="pl-hero" id="plHero">' +
                            '<div class="pl-dial">' +
                                '<svg class="pl-dial-svg" viewBox="0 0 250 250" aria-hidden="true"><circle class="pl-dial-ring" cx="125" cy="125" r="121" fill="none"></circle><g class="pl-knob" id="plKnob">' + knobInner + '</g></svg>' +
                                '<div class="pl-art-wrap" id="plArtWrap"><img class="pl-art" id="plArt" alt=""></div>' +
                            '</div>' +
                            '<div class="pl-name" id="plName"></div>' +
                            '<div class="pl-progs" id="plProgs" style="display:none"></div>' +
                        '</div>' +
                        '<div class="pl-src" id="plSrc">' + srcBtns + '</div>' +
                        '<div class="pl-ctrls">' +
                            '<div class="pl-ctrl-side">' +
                                '<button type="button" class="pl-ctl pl-prev" id="plPrevBtn" aria-label="' + t('purePrev', '上一台') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5l-10 7 10 7z"/></svg></button>' +
                                '<div class="pl-sleepwrap">' +
                                    '<button type="button" class="pl-sub-ctl pl-sleep" id="plSleepBtn" aria-label="' + t('pureSleep', '定时关闭') + '">' +
                                        '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13.5" r="7.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 9.5v4l2.8 2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M9.5 3h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>' +
                                        '<span class="pl-sub-lab" id="plSleepLab"></span>' +
                                    '</button>' +
                                    '<span class="pl-sleep-menu" id="plSleepMenu">' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="15"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="30"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="60"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="90"></button>' +
                                        '<button type="button" class="pl-sleep-opt pl-sleep-cancel" data-plsleep="0"></button>' +
                                    '</span>' +
                                '</div>' +
                            '</div>' +
                            '<button type="button" class="pl-play" id="plPlayBtn" aria-label="' + t('purePlayPause', '播放/暂停') + '">' +
                                '<svg class="pl-ico pl-ico-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>' +
                                '<svg class="pl-ico pl-ico-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>' +
                            '</button>' +
                            '<div class="pl-ctrl-side">' +
                                '<button type="button" class="pl-ctl pl-next" id="plNextBtn" aria-label="' + t('pureNext', '下一台') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5l10 7-10 7z"/></svg></button>' +
                                '<button type="button" class="pl-sub-ctl pl-star" id="plFavBtn" aria-label="' + t('pureFav', '收藏') + '">' +
                                    '<svg viewBox="0 0 24 24" aria-hidden="true"><polygon class="pl-star-shape" points="12 3.6 14.46 9.02 20.36 9.75 15.98 13.66 17.06 19.5 12 16.6 6.94 19.5 8.02 13.66 3.64 9.75 9.54 9.02"/></svg>' +
                                    '<span class="pl-sub-lab"></span>' +
                                '</button>' +
                            '</div>' +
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
                            '<div class="pl-info-ai" id="plInfoAIBox"><span class="pl-info-ai-lab" id="plInfoAILabel"></span><span class="pl-info-ai-text" id="plInfoAI"></span></div>' +
                        '</div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-similar">' +
                        '<div class="pl-panel-title" id="plSimTitle"></div>' +
                        '<div class="pl-sim-grid" id="plSimList"></div>' +
                        '<div class="pl-sim-reason" id="plSimReason"></div>' +
                    '</section>' +
                '</div>' +
                '<button type="button" class="pl-close" id="plCloseBtn" aria-label="' + t('pureExit', '退出') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5 5 6.4 11.6 13 5 19.6 6.4 21 13 14.4 19.6 21 21 19.6 14.4 13 21 6.4 19.6 5 13 11.6z"/></svg></button>' +
            '</div>';
        document.body.appendChild(root);

        el.bg = $('plBg'); el.art = $('plArt'); el.name = $('plName');
        el.hero = $('plHero'); el.progs = $('plProgs'); el.knob = $('plKnob');
        el.prev = $('plPrevBtn'); el.next = $('plNextBtn');
        el.favBtn = $('plFavBtn'); el.sleepBtn = $('plSleepBtn'); el.sleepLab = $('plSleepLab'); el.sleepMenu = $('plSleepMenu');
        el.playBtn = $('plPlayBtn'); el.dots = $('plDots'); el.hint = $('plHint');
        el.track = $('plTrack');
        el.infoName = $('plInfoName');
        el.infoAI = $('plInfoAI');
        el.infoAILabel = $('plInfoAILabel');
        el.simList = $('plSimList'); el.simReason = $('plSimReason');

        el.playBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            togglePlayOptimistic();
        });
        el.closeBtn = $('plCloseBtn');
        el.closeBtn.addEventListener('click', function (e) { e.stopPropagation(); close(); });
        // 🔴 无图标/图标加载失败 → 直接落 APP 图标（与 _stationIconResolve 终态一致）
        el.art.addEventListener('error', function () {
            if (el.art && el.art.getAttribute('src') !== 'app-icon.png') el.art.src = 'app-icon.png';
        });
        el.prev.addEventListener('click', function (e) { e.stopPropagation(); stepStation(-1); });
        el.next.addEventListener('click', function (e) { e.stopPropagation(); stepStation(1); });
        // 1419：收藏星（下一台下方）——点按 收藏/取消 当前台（复用收藏页同一套 入库/云同步/栏目刷新 通道）
        el.favBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var st = currentStation();
            if (!st) return;
            if (typeof window._toggleStationFavorite === 'function') window._toggleStationFavorite(st, '');
            refreshStar();
        });
        // 1419：定时关闭（上一台下方）——点按展开 15/30/60/90 分钟，到点自动暂停
        el.sleepBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            setSleepMenu(!el.sleepMenu.classList.contains('pl-open'));
        });
        Array.prototype.forEach.call(el.sleepMenu.querySelectorAll('.pl-sleep-opt'), function (ob) {
            ob.addEventListener('click', function (e) {
                e.stopPropagation();
                setSleepTimer(parseInt(ob.getAttribute('data-plsleep'), 10) || 0);
                closeSleepMenu();
            });
        });
        el.simList.addEventListener('click', function (e) {
            var tg = e.target;
            // 1391（插入①）：VIP 权益锁卡片 → 开通引导
            if (tg && tg.closest && tg.closest('.pl-sim-lock')) {
                e.stopPropagation();
                showVipPrompt('相似电台推荐');
                return;
            }
            var card = tg && tg.closest ? tg.closest('.pl-sim-card') : null;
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
            var inList = tg && tg.closest ? !!tg.closest('.pl-sim-grid') : false;
            var inInfo = tg && tg.closest ? !!tg.closest('.pl-info-card') : false; // 1405
            var topZone = e.touches[0].clientY < TOP_EXIT_ZONE; // 1406
            state.touch = {
                x0: e.touches[0].clientX, y0: e.touches[0].clientY, t0: Date.now(),
                axis: null, inList: inList, inInfo: inInfo, topZone: topZone, baseX: 0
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
                if (tc.axis === 'h') { var a0 = el.panels[state.pane]; if (a0) a0.style.transition = 'none'; }
            }
            if (tc.axis === 'h') {
                e.preventDefault();
                var act = el.panels[state.pane];
                if (act) {
                    // 1386：左滑=翻面（3D 倾角跟手）；右滑=退出（轻阻尼拉开）
                    if (dx < 0) {
                        act.style.transform = 'rotateY(' + Math.max(-24, dx * 24 / window.innerWidth) + 'deg)';
                    } else {
                        // 1405：右滑 = 回翻上一页（镜像翻面预览，替代原「拉开退出」阻尼）；1419：倾角 24° 卡片化
                        act.style.transform = 'rotateY(' + Math.min(24, -dx * 24 / window.innerWidth) + 'deg)';
                    }
                }
            } else if (tc.axis === 'v') {
                // 相似列表内 / 信息卡内：竖滑交给原生滚动（不切台、不抢手势）
                if (tc.inList || tc.inInfo) return;
                // 1406：顶区起手的下滑 = 退出预览（跟手拉出+淡出），优先于封面页换台
                if (tc.topZone && dy > 0) {
                    e.preventDefault();
                    var ey = dy * 0.55 / (1 + Math.abs(dy) / 420);
                    root.style.transition = 'none';
                    root.style.transform = 'translate3d(0,' + ey + 'px,0)';
                    root.style.opacity = String(Math.max(0.3, 1 - dy / 560));
                    return;
                }
                // 1405：上下滑换台仅封面页有效，信息/相似页竖滑不动
                if (state.pane !== 0) return;
                e.preventDefault();
                // 1399：跟手位移加软阻尼（长滑不顶出屏），松手由弹性回滑接管
                if (el.track) {
                    el.track.style.transition = 'none';
                    var vy = dy * 0.3 / (1 + Math.abs(dy) / 520);
                    el.track.style.transform = 'translate3d(0,' + vy + 'px,0)';
                }
            }
        }, opts);

        root.addEventListener('touchend', function (e) {
            var tc = state.touch;
            if (!tc) return;
            state.touch = null;
            if (!state.open) return;
            var dx = (e.changedTouches[0] ? e.changedTouches[0].clientX : tc.x0) - tc.x0;
            var dy = (e.changedTouches[0] ? e.changedTouches[0].clientY : tc.y0) - tc.y0;
            if (!tc.axis) {
                var ap = el.panels[state.pane];
                if (ap) { ap.style.transition = ''; ap.style.transform = ''; ap.style.opacity = ''; }
                // 1399：取消整页轻点播控——空白处点按不再播放/暂停，仅播放/暂停按钮响应点击
                return;
            }
            if (tc.axis === 'h') {
                if (dx > SWIPE_THRESHOLD) {
                    setPane(state.pane - 1); // 1405：右滑 = 回翻上一页（三页循环），退出改由右上角 × 承担
                } else if (dx < -SWIPE_THRESHOLD) {
                    setPane((state.pane + 1) % PANE_COUNT); // 左滑 = 翻下一页（封面→信息→相似，循环）
                } else {
                    setPane(state.pane); // 回弹
                }
            } else if (tc.axis === 'v' && !tc.inList) {
                // 1406：顶区下滑松手——过阈值退出（拉出+淡出后 close），未过则弹性回位
                if (tc.topZone) {
                    var doExit = dy >= EXIT_RELEASE;
                    if (doExit) {
                        root.style.transition = 'transform 200ms ease-in, opacity 200ms ease-in';
                        root.style.transform = 'translate3d(0,140px,0)';
                        root.style.opacity = '0';
                        setTimeout(function () {
                            close();
                            root.style.transition = 'none';
                            root.style.transform = '';
                            root.style.opacity = '';
                        }, 180);
                    } else {
                        root.style.transition = 'transform 260ms cubic-bezier(.2,.8,.3,1), opacity 260ms ease';
                        root.style.transform = '';
                        root.style.opacity = '';
                        setTimeout(function () { root.style.transition = ''; }, 280);
                    }
                    return;
                }
                // 1405：上下滑换台仅封面页（pane 0）有效；信息/相似页不切台、不回弹（track 未位移）
                if (state.pane === 0) {
                    if (Math.abs(dy) >= SWIPE_THRESHOLD) stepStation(dy < 0 ? -1 : 1); // 上滑=上一台，下滑=下一台
                    // 1399：松手弹性回滑（300ms 轻微过冲），替代原先瞬时归位；与 hero 粘性动画衔接更顺
                    if (el.track) {
                        el.track.style.transition = 'transform 420ms cubic-bezier(.16,.8,.3,1.08)';
                        clearTimeout(el.track._plT);
                        el.track._plT = setTimeout(function () { el.track.style.transition = ''; }, 440);
                    }
                    applyTrackTransform();
                }
            }
        }, opts);
        root.addEventListener('touchcancel', function () {
            state.touch = null;
            if (el.track) {
                el.track.style.transition = 'transform 320ms cubic-bezier(.2,.8,.3,1)';
                clearTimeout(el.track._plT);
                el.track._plT = setTimeout(function () { el.track.style.transition = ''; }, 340);
            }
            resetPanelsInline();
            applyTrackTransform();
        });
    }

    // ---------- 翻页（1386 方案A：三页左滑翻面循环、不回弹；面板叠放，.pl-pane-on 定位当前页） ----------
    function panelEls() {
        if (!el.panels) {
            var ps = el.track ? el.track.querySelectorAll('.pl-panel') : [];
            el.panels = [];
            for (var i = 0; i < ps.length; i++) el.panels.push(ps[i]);
        }
        return el.panels;
    }
    function resetPanelsInline() {
        var ps = panelEls();
        for (var i = 0; i < ps.length; i++) {
            ps[i].style.transition = '';
            ps[i].style.transform = '';
            ps[i].style.opacity = '';
        }
    }
    var FLIP_OFF = ['pl-flip-leave-l', 'pl-flip-leave-r', 'pl-flip-enter-l', 'pl-flip-enter-r'];
    function clearFlipClasses(node) {
        for (var i = 0; i < FLIP_OFF.length; i++) node.classList.remove(FLIP_OFF[i]);
    }
    function setPane(n, instant) {
        var from = state.pane;
        state.pane = ((n % PANE_COUNT) + PANE_COUNT) % PANE_COUNT;
        var ps = panelEls();
        var dots = el.dots ? el.dots.children : [];
        for (var k = 0; k < dots.length; k++) dots[k].classList.toggle('pl-dot-on', k === state.pane);
        if (instant || from === state.pane) {
            resetPanelsInline();
            for (var i = 0; i < ps.length; i++) {
                ps[i].style.transition = 'none';
                clearFlipClasses(ps[i]);
                ps[i].classList.toggle('pl-pane-on', i === state.pane);
            }
            if (el.track) { void el.track.offsetWidth; }
            for (var j = 0; j < ps.length; j++) ps[j].style.transition = '';
            return;
        }
        // 左滑(fwd)=翻向下一页：旧页向左翻出，新页从右翻入（回退方向镜像）
        var fwd = ((state.pane - from + PANE_COUNT) % PANE_COUNT) === 1;
        var outP = ps[from], inP = ps[state.pane];
        if (!outP || !inP) return;
        clearFlipClasses(outP);
        clearFlipClasses(inP);
        outP.style.transition = '';
        inP.style.transition = 'none';
        inP.style.transform = '';
        inP.style.opacity = '';
        outP.classList.remove('pl-pane-on');
        outP.classList.add(fwd ? 'pl-flip-leave-l' : 'pl-flip-leave-r');
        inP.classList.add('pl-pane-on', fwd ? 'pl-flip-enter-r' : 'pl-flip-enter-l');
        void inP.offsetWidth; // 回流：先把新页定格在入场起点，再交还过渡
        inP.style.transition = '';
        clearFlipClasses(inP);
        if (setPane._t) clearTimeout(setPane._t);
        setPane._t = setTimeout(function () {
            clearFlipClasses(outP);
            setPane._t = null;
        }, 580);
    }
    function applyTrackTransform() {
        // 1386：面板叠放后 track 不再水平位移（仅竖滑预览短暂用 translateY）
        if (el.track) el.track.style.transform = '';
    }

    // ---------- 渲染 ----------
    function renderStation() {
        var st = currentStation();
        if (!st) {
            el.name.textContent = t('pureNoStation', '还没有可播放的电台');
            el.art.style.display = 'none';
            el.bg.style.backgroundImage = '';
            if (el.progs) { el.progs.innerHTML = ''; el.progs.style.display = 'none'; }
            el.infoName.textContent = '';
            el.infoAI.textContent = '';
            return;
        }
        el.art.style.display = '';
        var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(st) : null;
        var src = (res && res.src) ? res.src : 'app-icon.png';
        el.art.src = src;
        // 1410：大图标打 bgkey，进入「页面卡片图标落定」同步链（_faviconLoadOk 首帧落定 + _favBgApplyToKey 后台升级）
        try {
            var artBk = window._favBgKeyOf ? window._favBgKeyOf(st) : '';
            if (artBk) el.art.setAttribute('data-fav-bgkey', artBk);
        } catch (e) {}
        el.name.textContent = stationName(st);
        if (res && res.kind !== 'app') el.bg.style.backgroundImage = 'url("' + src + '")';
        else el.bg.style.backgroundImage = '';
        el.infoName.textContent = stationName(st);
        // 1386：信息页补齐字段（省州/延迟/语速/内容类型/点击播放计数），节目名走 EPG 异步
        if (el.progs) { el.progs.innerHTML = ''; el.progs.style.display = 'none'; }
        state.progFrom = ''; stopIcyTimer(); // 1403：换台重置节目区数据源
        renderAIBlock(st); // 1409：数据表格已移除，信息页只留台名 + AI 简介
        loadProgs(st);
        loadSimilar(st);
    }

    // ---------- 节目单（EPG：当前 + 后续 3 条，60s 缓存，与 epg-now 同窗口；1399） ----------
    function loadProgs(st) {
        var uuid = stationKey(st);
        if (!uuid) return;
        var cached = state.progCache[uuid];
        if (cached && (Date.now() - cached.ts < 60000)) { showProgs(uuid, cached.data); return; }
        if (state.progFor === uuid) return;
        state.progFor = uuid;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 6000) : null;
        fetch(apiBase + '/station/' + encodeURIComponent(uuid) + '/epg-now',
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.progFor === uuid) state.progFor = '';
                if (!data || !data.has_epg) { loadSchedule(uuid); return; }
                var cur = (data.current && String(data.current.title || '').trim()) ? data.current : null;
                var ups = (Array.isArray(data.upcoming) ? data.upcoming : []).slice(0, 3)
                    .filter(function (u) { return u && String(u.title || '').trim(); });
                if (!cur && !ups.length) { loadSchedule(uuid); return; }
                state.progCache[uuid] = { ts: Date.now(), data: { current: cur, upcoming: ups } };
                state.progFrom = 'epg'; stopIcyTimer();
                showProgs(uuid, state.progCache[uuid].data);
                // 1402：只有当前节目、无后续（蜻蜓 FM 常见）→ /schedule 补全完整节目单；失败则保留当前条
                if (!ups.length) loadSchedule(uuid, true);
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                if (state.progFor === uuid) state.progFor = '';
            });
    }
    // EPG 时间展示：HH:MM 源串原样；ISO/unix 时间戳折算观者本地 HH:MM
    function fmtPlTime(item, which) {
        if (!item) return '';
        var raw = String((which === 'start' ? item.start : item.end) || '').trim();
        if (/^[0-9]{1,2}:[0-9]{2}/.test(raw) && raw.length <= 8) return raw.slice(0, 5); // HH:MM(:SS) → HH:MM
        var ts = which === 'start' ? item.start_ts : item.end_ts;
        if (ts) {
            var d = new Date(ts * 1000);
            return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        }
        return raw;
    }
    function showProgs(uuid, data) {
        // 仅当前台仍是该站时才上屏（切台竞态防护）
        if (stationKey(currentStation()) !== uuid) return;
        var cur = data && data.current;
        var ups = (data && data.upcoming) || [];
        if (!cur && !ups.length) { el.progs.style.display = 'none'; return; }
        var html = '<div class="pl-progs-label">' + t('pureProgs', '节目单') + '</div>';
        if (cur) {
            html += '<div class="pl-prog-row pl-prog-cur"><span class="pl-prog-time">' + t('pureProgNow', '现在') + '</span><span class="pl-prog-title">' + escapeHtml(cur.title) + '</span></div>';
        }
        for (var i = 0; i < ups.length; i++) {
            html += '<div class="pl-prog-row"><span class="pl-prog-time">' + escapeHtml(fmtPlTime(ups[i], 'start')) + '</span><span class="pl-prog-title">' + escapeHtml(ups[i].title) + '</span></div>';
        }
        el.progs.innerHTML = html;
        el.progs.style.display = '';
    }

    // 1401：epg-now 无数据时的兜底——/schedule（DB 缓存 → AzuraCast/SR 按需抓取 → 官网 AI 提取）
    function parsePlStart(raw) {
        var r = String(raw || '').trim();
        if (!r) return null;
        if (r.length <= 8 && r.indexOf(':') > 0) {
            // 源时区当天的 HH:MM(:SS)：按观者本地今天折算（跨时区展示误差可接受）
            var parts = r.split(':');
            var now = new Date();
            return new Date(now.getFullYear(), now.getMonth(), now.getDate(),
                parseInt(parts[0], 10) || 0, parseInt(parts[1], 10) || 0).getTime();
        }
        var d = new Date(r);
        return isNaN(d.getTime()) ? null : d.getTime();
    }
    function loadSchedule(uuid, enrich) {
        var cached = state.schedCache[uuid];
        if (cached && (Date.now() - cached.ts < 1800000)) { renderSchedule(uuid, cached.data); return; }
        if (state.schedFor === uuid) return;
        state.schedFor = uuid;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 30000) : null; // 按需抓取/首站 AI 提取较慢，给 30s
        fetch(apiBase + '/station/' + encodeURIComponent(uuid) + '/schedule',
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.schedFor === uuid) state.schedFor = '';
                if (data && Array.isArray(data.programs) && data.programs.length) {
                    state.schedCache[uuid] = { ts: Date.now(), data: data };
                    state.progFrom = 'schedule';
                    stopIcyTimer();
                }
                renderSchedule(uuid, data, enrich);
                if (!data || !Array.isArray(data.programs) || !data.programs.length) maybeIcy();
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                if (state.schedFor === uuid) state.schedFor = '';
            });
    }
    function renderSchedule(uuid, data, enrich) {
        if (stationKey(currentStation()) !== uuid) return;
        var progs = (data && Array.isArray(data.programs))
            ? data.programs.filter(function (p) { return p && String(p.title || '').trim(); })
            : [];
        if (!progs.length) {
            if (enrich && state.progCache[uuid]) { showProgs(uuid, state.progCache[uuid].data); return; } // 保留 epg-now 当前条
            el.progs.style.display = 'none';
            return;
        }
        progs.sort(function (a, b) {
            var ta = parsePlStart(a.start), tb = parsePlStart(b.start);
            if (ta == null && tb == null) return 0;
            if (ta == null) return 1;
            if (tb == null) return -1;
            return ta - tb;
        });
        // 找正在播的节目（开始 ≤ now < 结束）；没有则从首个未到点的节目起列
        var now = Date.now();
        var startIdx = 0, live = false;
        for (var i = 0; i < progs.length; i++) {
            var ts = parsePlStart(progs[i].start);
            if (ts == null) continue;
            var te = parsePlStart(progs[i].end);
            if (ts <= now && (te == null || te > now)) { startIdx = i; live = true; break; }
            if (ts > now) { startIdx = i; break; }
        }
        // 多日循环会被时间戳拍平（各天同一时刻重合）：按时刻去重，取 4 个不同时刻
        var picked = [], seenTs = {};
        for (var m = startIdx; m < progs.length && picked.length < 4; m++) {
            var mts = parsePlStart(progs[m].start);
            var k2 = (mts == null ? 'x' : mts) + '|' + String(progs[m].start || '');
            if (seenTs[k2]) continue;
            seenTs[k2] = 1;
            picked.push(progs[m]);
        }
        var rows = picked;
        var html = '<div class="pl-progs-label">' + t('pureProgs', '节目单') + '</div>';
        for (var k = 0; k < rows.length; k++) {
            var p = rows[k];
            var timeLabel = (k === 0 && live) ? t('pureProgNow', '现在') : escapeHtml(fmtPlTime(p, 'start'));
            html += '<div class="pl-prog-row' + (k === 0 && live ? ' pl-prog-cur' : '') + '">'
                + '<span class="pl-prog-time">' + timeLabel + '</span>'
                + '<span class="pl-prog-title">' + escapeHtml(p.title) + '</span></div>';
        }
        el.progs.innerHTML = html;
        el.progs.style.display = '';
    }

    // ---------- 1403：ICY 正在播放兜底（无 EPG/节目单数据的台，用流元数据显示「现在播放」） ----------
    function stopIcyTimer() {
        if (state.icyTimer) { clearInterval(state.icyTimer); state.icyTimer = null; }
    }
    function maybeIcy() {
        if (!state.open || state.progFrom === 'epg' || state.progFrom === 'schedule') return;
        loadIcyNow();
        if (!state.icyTimer) state.icyTimer = setInterval(loadIcyNow, 30000);
    }
    function loadIcyNow() {
        var st = currentStation();
        var uuid = stationKey(st);
        if (!uuid || state.icyFor === uuid) return;
        var stream = String((st && (st.url_resolved || st.url)) || '').trim();
        if (!stream) return;
        state.icyFor = uuid;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
        fetch(apiBase + '/stream-now?url=' + encodeURIComponent(stream) + '&station=' + encodeURIComponent(stationName(st)),
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.icyFor === uuid) state.icyFor = '';
                var title = data && String(data.title || '').trim();
                if (!title) return; // 流无元数据：保持隐藏，30s 后再试
                state.progFrom = 'icy';
                state.icyTitle = title;
                renderIcyProgs(uuid);
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                if (state.icyFor === uuid) state.icyFor = '';
            });
    }
    function renderIcyProgs(uuid) {
        if (stationKey(currentStation()) !== uuid || state.progFrom !== 'icy') return;
        el.progs.innerHTML = '<div class="pl-progs-label">' + t('pureNowPlaying', '现在播放') + '</div>'
            + '<div class="pl-prog-row pl-prog-cur"><span class="pl-prog-time">•</span><span class="pl-prog-title">' + escapeHtml(state.icyTitle) + '</span></div>';
        el.progs.style.display = '';
    }

    // ---------- AI 简介（1391 插入①：VIP 权益；每站每语言一次，拒绝服务端模板兜底文案） ----------
    function loadAI(st) {
        var uuid = stationKey(st);
        if (!uuid) return;
        var lang = 'zh';
        try {
            var ui = String(window.getLanguage ? window.getLanguage() : 'zh').toLowerCase();
            if (ui.indexOf('en') === 0) lang = 'en';
        } catch (e) {}
        if (!st._plAI) st._plAI = {};
        if (st._plAI[lang]) { applyAI(uuid, st._plAI[lang]); return; }
        if (state.aiFor === uuid + ':' + lang) return;
        state.aiFor = uuid + ':' + lang;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 30000) : null;
        fetch(apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + lang,
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.aiFor === uuid + ':' + lang) state.aiFor = '';
                var text = data ? (data.description || data.ai_description || data.text || '') : '';
                text = String(text || '').trim();
                if (!text) {
                    // 1410：直连台服务端无 AI 简介（404/空）——给出可见说明，不再空白
                    if (uuid.indexOf('direct-') === 0 && stationKey(currentStation()) === uuid) {
                        el.infoAILabel.textContent = t('pureInfoAI', 'AI 简介');
                        el.infoAI.textContent = t('pureAIDirect', '直连电台暂无 AI 简介');
                    }
                    return;
                }
                if (data && data.source === 'fallback') return; // 服务端拼的模板不算 AI 简介
                if (/，来自.+电台，标签:/.test(text)) return;
                if (/,\s*a\s.*\sradio station from .*\. Tags:/i.test(text)) return;
                if (lang === 'zh') {
                    var zh = (text.match(/[\u4e00-\u9fff]/g) || []).length;
                    if (zh / Math.max(text.length, 1) < 0.3) return;
                }
                st._plAI[lang] = text;
                try { st.ai_description = text; } catch (e) {}
                applyAI(uuid, text);
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                if (state.aiFor === uuid + ':' + lang) state.aiFor = '';
            });
    }
    function applyAI(uuid, text) {
        if (stationKey(currentStation()) !== uuid) return;
        el.infoAI.textContent = text;
    }
    // 信息页 AI 简介块：非 VIP 显示权益锁（点按弹开通引导），VIP 才发请求
    function renderAIBlock(st) {
        var box = $('plInfoAIBox');
        if (!box) return;
        if (!isVipNow()) {
            box.classList.add('pl-vip-lock');
            el.infoAILabel.textContent = t('pureInfoAI', 'AI 简介');
            el.infoAI.textContent = t('pureVipAI', 'AI 简介为 VIP 权益，开通后可用');
            box.onclick = function () { showVipPrompt('AI 简介'); };
            return;
        }
        box.classList.remove('pl-vip-lock');
        box.onclick = null;
        el.infoAILabel.textContent = t('pureInfoAI', 'AI 简介');
        el.infoAI.textContent = '';
        loadAI(st);
    }
    function renderPlayState(paused) {
        el.playBtn.classList.toggle('pl-paused', !!paused);
        el.playBtn.classList.toggle('pl-playing', !paused);
        el.playBtn.setAttribute('aria-label', paused ? t('purePlay', '播放') : t('purePause', '暂停'));
        // 1386：播放中台标持续旋转（CSS 动画，暂停停转）
        if (root) root.classList.toggle('pl-is-playing', !paused);
    }

    // ---------- 1419：收藏星（下一台下方） ----------
    function refreshStar() {
        if (!el.favBtn) return;
        var st = currentStation();
        var on = false;
        if (st && typeof window.isFavorite === 'function') { try { on = !!window.isFavorite(st); } catch (e) {} }
        el.favBtn.classList.toggle('pl-star-on', on);
        el.favBtn.setAttribute('aria-label', on ? t('pureUnfav', '取消收藏') : t('pureFav', '收藏'));
    }

    // ---------- 1419：定时关闭（上一台下方，15/30/60/90 分钟，到点自动暂停） ----------
    var SLEEP_KEY = 'brPureSleepEnd';
    function fmtSleep(sec) {
        sec = Math.max(0, Math.round(sec));
        var m = Math.floor(sec / 60), r = sec % 60;
        return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
    }
    function getSleepEnd() {
        if (state.sleepEnd && state.sleepEnd > Date.now()) return state.sleepEnd;
        try {
            var v = parseInt(localStorage.getItem(SLEEP_KEY) || '0', 10);
            if (v && v > Date.now()) { state.sleepEnd = v; return v; }
        } catch (e) {}
        return 0;
    }
    function closeSleepMenu() { if (el.sleepMenu) el.sleepMenu.classList.remove('pl-open'); }
    function setSleepMenu(openFlag) { if (el.sleepMenu) el.sleepMenu.classList.toggle('pl-open', !!openFlag); }
    function renderSleepBtn() {
        if (!el.sleepBtn) return;
        var end = getSleepEnd();
        var active = !!end;
        el.sleepBtn.classList.toggle('pl-on', active);
        if (el.sleepLab) el.sleepLab.textContent = active ? fmtSleep((end - Date.now()) / 1000) : '';
        var opts = el.sleepMenu ? el.sleepMenu.children : [];
        for (var i = 0; i < opts.length; i++) {
            var m = parseInt(opts[i].getAttribute('data-plsleep'), 10) || 0;
            opts[i].classList.toggle('pl-sleep-cur', active && m === state.sleepMins);
        }
    }
    function stopSleepTick() { if (state.sleepTimer) { clearInterval(state.sleepTimer); state.sleepTimer = null; } }
    function setSleepTimer(mins) {
        if (mins > 0) {
            state.sleepMins = mins;
            state.sleepEnd = Date.now() + mins * 60000;
            try { localStorage.setItem(SLEEP_KEY, String(state.sleepEnd)); } catch (e) {}
            if (!state.sleepTimer) {
                state.sleepTimer = setInterval(function () {
                    var end = getSleepEnd();
                    if (!end) { stopSleepTick(); renderSleepBtn(); return; }
                    if (Date.now() >= end) {
                        state.sleepEnd = 0; state.sleepMins = 0;
                        try { localStorage.removeItem(SLEEP_KEY); } catch (e2) {}
                        stopSleepTick();
                        renderSleepBtn();
                        // 到点自动暂停：仅当前在播才切（避免把已暂停的台误播）
                        if (currentPlayingNow() && typeof window.togglePlay === 'function') { try { window.togglePlay(); } catch (e3) {} }
                    } else {
                        renderSleepBtn();
                    }
                }, 1000);
            }
        } else {
            state.sleepMins = 0; state.sleepEnd = 0;
            try { localStorage.removeItem(SLEEP_KEY); } catch (e) {}
            stopSleepTick();
        }
        renderSleepBtn();
    }
    // 模块加载即恢复（WebView 后台/热更重启后定时仍有效；滴答在模块级运行，不随页面开关）
    (function () {
        try {
            var v = parseInt(localStorage.getItem(SLEEP_KEY) || '0', 10);
            if (v && v > Date.now()) { state.sleepEnd = v; state.sleepMins = Math.round((v - Date.now()) / 60000) || 15; }
        } catch (e) {}
        if (state.sleepEnd > Date.now()) {
            state.sleepTimer = setInterval(function () {
                var end = getSleepEnd();
                if (!end) { stopSleepTick(); renderSleepBtn(); return; }
                if (Date.now() >= end) {
                    state.sleepEnd = 0; state.sleepMins = 0;
                    try { localStorage.removeItem(SLEEP_KEY); } catch (e2) {}
                    stopSleepTick();
                    renderSleepBtn();
                    if (currentPlayingNow() && typeof window.togglePlay === 'function') { try { window.togglePlay(); } catch (e3) {} }
                } else { renderSleepBtn(); }
            }, 1000);
        }
    })();

    // ---------- 播放/暂停：点击乐观翻转 + 事件/轮询回正 ----------
    // 1407：播放态权威源——ExoPlayer（APK 原生播放）下 DOM #audioPlayer 并不在播，
    // 真实状态由 player-core 维护在隐藏元素 #playIcon 的 playing/paused 类上；
    // Web 播放路径才以 audio 元素为准。此前直接读 audio.paused，APK 内恒为暂停态
    // → 播放中按钮一直显示播放图标（用户多轮反馈「状态不对」的根因）。
    function currentPlayingNow() {
        var br = null;
        try { br = window.__BR; } catch (e) {}
        if (br && br.isUsingExoPlayer) {
            var pi = $('playIcon');
            if (pi) return pi.classList.contains('playing');
            return !!br.currentExoPlayerUrl;
        }
        var audio = $('audioPlayer');
        return audio ? !(audio.paused || audio.ended) : false;
    }
    function togglePlayOptimistic() {
        if (typeof window.togglePlay !== 'function') return;
        var wasPlaying = currentPlayingNow();
        window.togglePlay();
        state.lastPaused = wasPlaying; // 翻转后：原来在播 → 现为暂停
        renderPlayState(wasPlaying);
    }
    function bindAudioSync() {
        var audio = $('audioPlayer');
        if (!audio) return;
        var sync = function () {
            var paused = !currentPlayingNow();
            if (paused !== state.lastPaused) { state.lastPaused = paused; renderPlayState(paused); }
        };
        var evts = ['play', 'playing', 'pause', 'ended', 'error', 'waiting', 'canplay'];
        for (var i = 0; i < evts.length; i++) { try { audio.addEventListener(evts[i], sync); } catch (e) {} }
    }
    // ---------- 换台动画：表盘+台名粘性换台（方向随最近换台方向，~380ms 一次） ----------
    function animateHero() {
        if (!el.hero) return;
        var cls = state.stepDir === -1 ? 'pl-sticky-prev' : 'pl-sticky-next';
        el.hero.classList.remove('pl-sticky-next', 'pl-sticky-prev');
        void el.hero.offsetWidth; // 强制回流重启动画
        el.hero.classList.add(cls);
        if (animateHero._t) clearTimeout(animateHero._t);
        animateHero._t = setTimeout(function () { el.hero.classList.remove('pl-sticky-next', 'pl-sticky-prev'); }, 680);
    }

    function renderStaticLabels() {
        if (el.hint) el.hint.textContent = t('pureHint', '左右滑翻页 · 封面页上下滑换台 · 顶部下滑退出');
        var infoTitle = $('plInfoTitle');
        if (infoTitle) infoTitle.textContent = t('pureInfoTitle', '电台信息');
        var simTitle = $('plSimTitle');
        if (simTitle) simTitle.textContent = t('pureSimilarTitle', '相似电台');
        var cl = $('plInfoCountryLabel'), ll = $('plInfoLangLabel'), tl = $('plInfoTagsLabel');
        if (cl) cl.textContent = t('pureInfoCountry', '国家/地区');
        if (ll) ll.textContent = t('pureInfoLanguage', '语言');
        if (tl) tl.textContent = t('pureInfoTags', '标签');
        var sl = $('plInfoStateLabel'), dl = $('plInfoDelayLabel'), rl = $('plInfoRateLabel');
        var yl = $('plInfoTypeLabel'), kl = $('plInfoClicksLabel');
        if (sl) sl.textContent = t('pureInfoState', '省州');
        if (dl) dl.textContent = t('pureInfoDelay', '延迟');
        if (rl) rl.textContent = t('pureInfoRate', '语速');
        if (yl) yl.textContent = t('pureInfoType', '内容类型');
        if (kl) kl.textContent = t('pureInfoClicks', '点击播放');
        var srcBtns = document.querySelectorAll('.pl-src-btn');
        for (var i = 0; i < srcBtns.length; i++) {
            var k = srcBtns[i].getAttribute('data-plsrc');
            var meta = srcLabelOf(k);
            if (meta) srcBtns[i].textContent = t(meta.i18n, meta.fb);
        }
        // 1419：定时菜单文案 + 星/定时钮 aria
        var sopts = el.sleepMenu ? el.sleepMenu.querySelectorAll('.pl-sleep-opt') : [];
        for (var si2 = 0; si2 < sopts.length; si2++) {
            var mm = parseInt(sopts[si2].getAttribute('data-plsleep'), 10) || 0;
            sopts[si2].textContent = mm > 0 ? mm + ' ' + t('pureMin', '分钟') : t('pureSleepOff', '取消定时');
        }
        if (el.sleepBtn) el.sleepBtn.setAttribute('aria-label', t('pureSleep', '定时关闭'));
        refreshStar();
        renderSleepBtn();
    }

    // ---------- 相似电台 ----------
    function loadSimilar(st) {
        var uuid = st.station_uuid || st.id || '';
        state.similarDone = false;
        // 1391（插入①）：相似电台推荐为 VIP 权益——非 VIP 不发请求，直接出权益锁
        if (!isVipNow()) {
            state.similar = [];
            state.similarDone = true;
            renderSimilar();
            return;
        }
        if (state.similarFor === uuid && state.similar.length) { renderSimilar(); return; }
        state.similarFor = uuid;
        if (!uuid) { state.similarDone = true; renderSimilar(); return; }
        renderSimilar(); // 先出「加载中」
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
        fetch(apiBase + '/stations/similar?station_uuid=' + encodeURIComponent(uuid) + '&limit=12',
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (timer) clearTimeout(timer);
                if (state.similarFor !== uuid) return;
                state.similar = (data && Array.isArray(data.data)) ? data.data.slice(0, 12) : [];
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
        var html = '';
        if (!isVipNow()) {
            // 1391（插入①）：VIP 权益锁卡片（点按弹开通引导）
            html = '<div class="pl-sim-lock">' +
                '<span class="pl-sim-lock-ico" aria-hidden="true">VIP</span>' +
                '<span class="pl-sim-lock-text">' + t('pureVipSim', '相似电台推荐为 VIP 权益，开通后查看并点台收听') + '</span>' +
                '<button type="button" class="pl-sim-lock-btn">' + t('pureVipOpen', '开通 VIP') + '</button>' +
            '</div>';
            el.simList.innerHTML = html;
            el.simReason.textContent = '';
            return;
        }
        var loading = (st && state.similarFor === stationKey(st)) && !state.similarDone;
        if (loading) {
            html = '<div class="pl-sim-empty">' + t('pureSimilarLoading', '加载中…') + '</div>';
        } else if (!state.similar.length) {
            var directSt = st && String(stationKey(st)).indexOf('direct-') === 0;
            html = '<div class="pl-sim-empty">' + (directSt ? t('pureSimEmptyDirect', '直连电台暂无相似推荐，切到栏目里的台试试') : t('pureSimilarEmpty', '暂无相似电台')) + '</div>';
        } else {
            // 1411：近重复过滤（同名/词集包含的近似条目只留一条，避免并排出现两张几乎一样的卡片）
            var _seenExact = {}, _seenSets = [];
            var _filler = { fm: 1, am: 1, hd: 1, hd1: 1, hd2: 1, hd3: 1, live: 1, radio: 1, online: 1, stream: 1 };
            function _simToks(st0) {
                var n = String(stationName(st0) || '').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').trim();
                var out = [];
                var parts = n ? n.split(/\s+/) : [];
                for (var q = 0; q < parts.length; q++) { if (parts[q] && !_filler[parts[q]]) out.push(parts[q]); }
                return out;
            }
            for (var i = 0; i < state.similar.length; i++) {
                var s = state.similar[i];
                var _tk = _simToks(s);
                var _kk = _tk.join(' ');
                if (_kk && _seenExact[_kk]) continue;
                var _dup = false;
                if (_tk.length >= 3) {
                    for (var d = 0; d < _seenSets.length; d++) {
                        var set0 = _seenSets[d];
                        var small = _tk.length <= set0.length ? _tk : set0;
                        var big = small === _tk ? set0 : _tk;
                        var okAll = true;
                        for (var q2 = 0; q2 < small.length; q2++) { if (big.indexOf(small[q2]) < 0) { okAll = false; break; } }
                        if (okAll) { _dup = true; break; }
                    }
                }
                if (_dup) continue;
                if (_kk) { _seenExact[_kk] = 1; _seenSets.push(_tk); }
                var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(s) : null;
                var src = (res && res.src) ? res.src : 'app-icon.png';
                // 1422：卡片去掉国旗/国家名一行（用户记录），只留台名
                html += '<div class="pl-sim-card" data-sim-idx="' + i + '">' +
                    '<span class="pl-sim-box"><img class="pl-sim-art" src="' + src + '" alt="" loading="lazy" onerror="this.onerror=null;this.src=&quot;app-icon.png&quot;"></span>' +
                    '<span class="pl-sim-name">' + escapeHtml(stationName(s)) + '</span>' +
                '</div>';
            }
        }
        el.simList.innerHTML = html;
        // 1386：底部显示筛选理由（当前台与相似台的共同特征，首个命中优先）
        el.simReason.textContent = (state.similar.length && st)
            ? t('pureSimReason', '筛选理由') + '：' + simReasonText(st, state.similar)
            : '';
    }
    function simReasonText(cur, sims) {
        var out = [];
        var curLang = stationLang(cur).toLowerCase();
        var curCC = String(cur.countrycode || '').trim().toUpperCase();
        var curTags = {};
        String(cur.tags_enriched || cur.tags || '').split(/[,，|]/).forEach(function (x) {
            var k = x.trim().toLowerCase();
            if (k) curTags[k] = x.trim();
        });
        for (var i = 0; i < sims.length; i++) {
            var s = sims[i] || {};
            var sLang = String(s.language || s.languagecodes || '').trim().toLowerCase();
            if (out.length === 0 && curLang && sLang === curLang) {
                out.push(t('pureSimRLang', '语言相同') + '（' + stationLang(cur) + '）');
            }
            var sCC = String(s.countrycode || '').trim().toUpperCase();
            if (out.length < 2 && curCC && sCC === curCC) {
                out.push(t('pureSimRCC', '同国家') + '（' + curCC + '）');
            }
            if (out.length < 3) {
                var sTags = String(s.tags_enriched || s.tags || '').split(/[,，|]/);
                for (var j = 0; j < sTags.length; j++) {
                    var k2 = sTags[j].trim().toLowerCase();
                    if (k2 && curTags[k2]) { out.push(t('pureSimRTag', '相似标签') + '（' + curTags[k2] + '）'); break; }
                }
            }
        }
        if (!out.length) out.push(t('pureSimRAlgo', '综合特征算法匹配'));
        return out.join(' · ');
    }

    // 两位 ISO 国家码 → 旗帜 emoji（surrogate pair 手拼，兼容无 fromCodePoint 环境）
    function flagEmoji(cc) {
        var c = String(cc || '').trim().toUpperCase();
        if (c.length !== 2) return '';
        var a = c.charCodeAt(0), b = c.charCodeAt(1);
        if (a < 65 || a > 90 || b < 65 || b > 90) return '';
        return String.fromCharCode(0xD83C, 0xDDA6 + (a - 65)) + String.fromCharCode(0xD83C, 0xDDA6 + (b - 65));
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function playSimilar(i) {
        var st = state.similar[i];
        if (!st) return;
        // 1391（插入②）：点卡片 → 立即切回极简播放页（封面页）并播放该台
        state.stationKey = '';  // 作废基线：轮询（≤300ms）检测到换台后刷新封面内容
        setPane(0, true);      // 即时回到封面页
        playListStation(st);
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
                animateHero();    // 换台 → hero 区块交叉淡入 + 轻微位移（一次，~300ms）
                refreshStar();     // 1419：换台 → 收藏星随新台刷新
            }
            var paused = !currentPlayingNow();
            if (paused !== state.lastPaused) {
                state.lastPaused = paused;
                renderPlayState(paused);
            }
            // 1391（插入①）：VIP 状态变化（开通/到期）→ 即时刷新 AI 简介块与相似页门控
            var vip = isVipNow();
            if (state.lastVip !== null && vip !== state.lastVip) {
                var st2 = currentStation();
                if (st2) { renderAIBlock(st2); loadSimilar(st2); }
            }
            state.lastVip = vip;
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
        state.knobAngle = 0; setKnobAngle(true); // 1400：旋钮随开页归零（无过渡）
        state.lastPaused = null;
        state.lastVip = isVipNow();
        state.aiFor = '';
        state.progFor = '';
        setPane(0, true);
        root.classList.add('pl-active');
        try { document.body.classList.add('pl-open'); } catch (e) {}
        renderStation();
        renderStaticLabels();
        syncEntries();
        syncSrcUI(true); // 1391（插入③）：chips 按主页实际栏目重建
        startSrcRefresh(); // 1414：开页后持续跟进主页栏目加载
        state.stationKey = stationKey(currentStation()); // 基线：首帧不算换台，避免误触发切换动画
        ensureSrcList();           // 1422：当前栏目数据未齐则主动触发加载
        state.seqSig = '';         // 1422：开页重新对齐序列指纹
        refreshSeqIfChanged();
        startPolling();
        renderPlayState(!currentPlayingNow()); // 1407：权威源初值
        refreshStar();            // 1419：收藏星初值
        renderSleepBtn();         // 1419：定时钮初值（含模块级已运行滴答的接管重绘）
    }

    function stopSrcRefresh() {
        if (state.srcTimer) { clearInterval(state.srcTimer); state.srcTimer = null; }
    }
    function startSrcRefresh() {
        stopSrcRefresh();
        state.srcTimer = setInterval(function () {
            if (!state.open) { stopSrcRefresh(); return; }
            syncSrcUI(true); // 1414：主页栏目慢加载时实时补齐（无变化不重绘）
            ensureSrcList(); // 1422：栏目全量数据未齐时持续触发（内部节流）
            refreshSeqIfChanged(); // 1422：数据到货 → 序列/旋钮重对齐（无变化不动）
        }, 2000);
    }
    function close() {
        if (!state.open) return;
        state.open = false;
        root.classList.remove('pl-active');
        try { document.body.classList.remove('pl-open'); } catch (e) {}
        stopPolling();
        stopSrcRefresh();
        stopIcyTimer();
        closeSleepMenu();
        state.progFrom = '';
        state.icyFor = '';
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
