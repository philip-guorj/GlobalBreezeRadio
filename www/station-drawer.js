/**
 * station-drawer.js —— 电台详情抽屉（bottom sheet）
 *
 * 为什么要有它（P2）：
 *   卡片上的圆点只表达「延迟档位」，语速胶囊只表达「慢/中/快」，
 *   精确毫秒、上次实测时间、语速数值、语言、国家、热度这些数据本来就在手上，
 *   只是没地方展示。全部塞回卡片会把网格撑乱，所以收进一个按需展开的抽屉。
 *
 * 入口（只有这两个，长按卡片仍是收藏乒乓键，点卡片仍是播放，行为不变）：
 *   - 延迟圆点  .recommend-card-dot / .category-card-dot
 *   - 语速胶囊  .speech-rate-badge
 *
 * 数据来源：卡片上已有的 data-station（完整电台 JSON）＋ 圆点/胶囊的 class，
 *   档位一律读卡片圆点自己的 delay-* 类，保证抽屉与圆点永远同口径。
 *
 * AI 理由只在 station.ai_reason 存在时出现 —— 即「AI 大白话搜索」的结果；
 *   推荐页永远没有这个字段（收藏时还会被 station-favorites.js 剥离）。
 */
(function () {
    'use strict';

    var CARD_SEL = '.recommend-card, .category-card';
    var TAP_SEL = '.recommend-card-dot, .category-card-dot';
    var DOT_SEL = '.recommend-card-dot, .category-card-dot';
    var TIER_CLASSES = ['delay-good', 'delay-warn', 'delay-bad', 'delay-unknown'];

    var backdrop = null;
    var sheet = null;
    var elLogo, elName, elSub, elDescSec, elDescT, elAiSec, elReason, elQ, elKv, elPlay, elInfoSec;
    var currentCard = null;
    var currentStation = null;
    var lastFocus = null;
    var descCache = {};
    var DESC_MAX = 100; // 简介展示宽度上限：100 字符宽 ≈ 50 个汉字（CJK/全角记 2，ASCII 记 1）

    // ---------- 小工具 ----------
    function t(key, fallback) {
        try {
            if (typeof window.t === 'function') {
                var v = window.t(key);
                if (v && v !== key) return v;
            }
        } catch (e) {}
        return fallback;
    }

    /** 带占位符的翻译：t('drawerAgoMinutes', 3) → '3 分钟前' */
    function tn(key, fallback, n) {
        try {
            if (typeof window.t === 'function') {
                var v = window.t(key, n);
                if (v && v !== key) return v;
            }
        } catch (e) {}
        return String(fallback).replace('{0}', n);
    }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // ---------- 简介工具（清洗与语言校验和播放页同口径） ----------
    /** 单个字符的显示宽度：CJK/全角记 2，其它记 1 */
    function charW(ch) {
        return (ch.codePointAt(0) || 0) >= 0x2E80 ? 2 : 1;
    }

    /**
     * 按显示宽度截断：总宽不超 max 原样返回。
     * 超长时截到第一个句号（含句号，只展示第一句）；没有句号、或第一句本身就超宽时，
     * 再按宽度硬截并补省略号，保证总宽不超过 max。
     */
    function capDescText(s, max) {
        var str = String(s == null ? '' : s);
        var chars = Array.from(str);
        var total = 0, i;
        for (i = 0; i < chars.length; i++) total += charW(chars[i]);
        if (total <= max) return str;

        // 1) 超长：截到第一个句号（中文「。」或英文「.」），只展示第一句
        for (i = 0; i < chars.length; i++) {
            if (chars[i] !== '。' && chars[i] !== '.') continue;
            var fw = 0;
            for (var k = 0; k <= i; k++) fw += charW(chars[k]);
            if (fw <= max) return chars.slice(0, i + 1).join(''); // 第一句装得下
            break; // 第一句本身就超宽，落到下面的硬截
        }

        // 2) 兜底：按宽度硬截，给省略号预留 2 宽（「…」视觉上占一个全角宽）
        var limit = max - 2;
        var cut = chars.length, w = 0;
        for (i = 0; i < chars.length; i++) {
            var cw = charW(chars[i]);
            if (w + cw > limit) { cut = i; break; }
            w += cw;
        }
        return chars.slice(0, cut).join('').replace(/\s+$/, '') + '…';
    }

    /** 清理 AI 文本残留的 sep 分隔符变体（---sep--- 等），替换为换行 */
    function cleanSepNoise(text) {
        var s = String(text);
        s = s.replace(/[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}/gi, '\n');
        s = s.replace(/(^\s*sep\s*[-—–－]{1,5}\s*$)|(^\s*[-—–－]{1,5}\s*sep\s*$)/gim, '\n');
        return s;
    }

    /** 校验简介文本：拒绝服务端字段拼接的兜底文案 + 语言占比校验 */
    function acceptDescText(raw, lang) {
        var text = String(raw == null ? '' : raw).trim();
        if (!text) return '';
        if (/，来自.+电台，标签:/.test(text) || /, a .* radio station from .*\. Tags:/i.test(text)) return '';
        var zhChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
        var zhRatio = zhChars / (text.length || 1);
        if (lang === 'zh' && zhRatio < 0.3) return '';
        if (lang !== 'zh' && zhRatio >= 0.3) return '';
        return text;
    }

    /** 取第一行像话的内容压成单行，再按显示宽度截取 */
    function descSnippet(text, max) {
        var parts = cleanSepNoise(text).split(/\r?\n/);
        for (var i = 0; i < parts.length; i++) {
            var line = parts[i].replace(/\s+/g, ' ').trim();
            if (line) return capDescText(line, max);
        }
        return '';
    }

    function ccFlag(cc) {
        cc = String(cc || '').toUpperCase();
        if (cc.length !== 2 || !/^[A-Z]{2}$/.test(cc)) return '';
        return String.fromCodePoint(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
    }

    function tierLabel(cls) {
        if (cls === 'delay-good') return t('drawerTierGood', '流畅');
        if (cls === 'delay-warn') return t('drawerTierWarn', '一般');
        if (cls === 'delay-bad') return t('drawerTierBad', '偏慢');
        return t('drawerTierUnknown', '未测到');
    }

    function speedLabel(cls) {
        if (cls === 'slow') return t('speechRateSlow', '慢速');
        if (cls === 'medium') return t('speechRateMedium', '中速');
        if (cls === 'fast') return t('speechRateFast', '快速');
        return '';
    }

    /**
     * 解析 lastchecktime。
     * 服务端存的是「不带时区的北京时间」（例：2026-10-25T23:03:35.382799），
     * 按 UTC 解析会算到未来（被钳成「刚刚」），所以按 +08:00 解析。
     * 兜底：若这样算出来仍是未来，说明该字段其实是 UTC，退回 UTC 口径。
     */
    function parseCheckTime(iso) {
        if (!iso) return NaN;
        var s = String(iso).trim();
        var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
        var ts;
        if (m) {
            ts = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '+08:00');
            if (!isNaN(ts) && ts > Date.now() + 120000) {
                var utc = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + 'Z');
                if (!isNaN(utc) && utc <= Date.now() + 120000) ts = utc;
            }
        } else {
            ts = Date.parse(s);
        }
        return ts;
    }

    function agoText(iso) {
        var ts = parseCheckTime(iso);
        if (isNaN(ts)) return t('drawerNeverTested', '未测过');
        var ms = Date.now() - ts;
        if (ms < 0) ms = 0;
        var min = Math.floor(ms / 60000);
        if (min < 1) return t('drawerAgoJustNow', '刚刚');
        if (min < 60) return tn('drawerAgoMinutes', '{0} 分钟前', min);
        var hr = Math.floor(min / 60);
        if (hr < 24) return tn('drawerAgoHours', '{0} 小时前', hr);
        return tn('drawerAgoDays', '{0} 天前', Math.floor(hr / 24));
    }

    /** 累计收听：与列表页 formatClicks 同口径（1.2k / 3.4万） */
    function fmtClicks(n) {
        n = parseInt(n, 10) || 0;
        if (n <= 0) return '';
        if (n >= 10000) return (n / 10000).toFixed(1) + t('tenThousand', '万');
        if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
        return String(n);
    }

    /** 从卡片取完整电台对象：优先 data-station（与播放/收藏同源），最后才退到 data-* 属性 */
    function stationOf(card) {
        var st = null;
        try {
            if (typeof window._stationFromDataAttr === 'function') st = window._stationFromDataAttr(card);
        } catch (e) {}
        if (!st) {
            var raw = card.getAttribute('data-station');
            if (raw) {
                try {
                    var parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object' && (parsed.url || parsed.url_resolved)) st = parsed;
                } catch (e2) {}
            }
        }
        if (st) return st;
        var nameEl = card.querySelector('.recommend-card-name, .category-card-name');
        return {
            url: card.getAttribute('data-url') || '',
            name: nameEl ? nameEl.textContent.trim() : '',
            favicon: card.getAttribute('data-favicon') || '',
            delay_ms: parseInt(card.getAttribute('data-delay-ms'), 10) || 0,
            countrycode: card.getAttribute('data-countrycode') || ''
        };
    }

    function pickClass(el, list) {
        if (!el) return '';
        for (var i = 0; i < list.length; i++) {
            if (el.classList.contains(list[i])) return list[i];
        }
        return '';
    }

    // ---------- DOM ----------
    function ensureDom() {
        if (sheet) return;

        backdrop = document.createElement('div');
        backdrop.className = 'brd-backdrop';

        sheet = document.createElement('section');
        sheet.className = 'brd-sheet';
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.setAttribute('aria-labelledby', 'brdName');
        sheet.setAttribute('tabindex', '-1');
        sheet.innerHTML =
            '<div class="brd-grab" aria-hidden="true"><i></i></div>' +
            '<div class="brd-head">' +
                '<img class="brd-logo" alt="">' +
                '<div class="brd-hd">' +
                    '<div class="brd-name" id="brdName"></div>' +
                    '<div class="brd-sub"></div>' +
                '</div>' +
                '<button class="brd-x" type="button">✕</button>' +
            '</div>' +
            '<div class="brd-sec brd-desc-sec" hidden>' +
                '<div class="brd-sec-t">' + esc(t('drawerAbout', '简介')) + '</div>' +
                '<p class="brd-desc-t"></p>' +
            '</div>' +
            '<div class="brd-sec brd-ai" hidden>' +
                '<div class="brd-sec-t">✨ ' + esc(t('drawerAiReason', 'AI 推荐理由')) + '</div>' +
                '<p class="brd-reason"></p>' +
            '</div>' +
            '<div class="brd-sec">' +
                '<div class="brd-sec-t">' + esc(t('drawerQuality', '连接质量')) + '</div>' +
                '<div class="brd-q"></div>' +
            '</div>' +
            '<div class="brd-sec brd-info">' +
                '<div class="brd-sec-t">' + esc(t('drawerInfo', '电台信息')) + '</div>' +
                '<div class="brd-kv"></div>' +
            '</div>' +
            '<button class="brd-play" type="button"></button>';

        document.body.appendChild(backdrop);
        document.body.appendChild(sheet);

        elLogo = sheet.querySelector('.brd-logo');
        elName = sheet.querySelector('.brd-name');
        elSub = sheet.querySelector('.brd-sub');
        elDescSec = sheet.querySelector('.brd-desc-sec');
        elDescT = sheet.querySelector('.brd-desc-t');
        elAiSec = sheet.querySelector('.brd-ai');
        elReason = sheet.querySelector('.brd-reason');
        elQ = sheet.querySelector('.brd-q');
        elInfoSec = sheet.querySelector('.brd-info');
        elKv = sheet.querySelector('.brd-kv');
        elPlay = sheet.querySelector('.brd-play');
        var elX = sheet.querySelector('.brd-x');
        elX.setAttribute('aria-label', t('close', '关闭'));
        elPlay.textContent = '▶ ' + t('drawerPlay', '试听这台电台');

        elX.addEventListener('click', close);
        backdrop.addEventListener('click', close);
        elPlay.addEventListener('click', playCurrent);
        bindDrag();
        bindEdgeSwipe();
    }

    // ---------- 渲染 ----------
    function render(card) {
        var st = stationOf(card);
        currentStation = st;

        // 重置简介段：本台简介可用前保持隐藏
        elDescSec.hidden = true;
        elDescT.textContent = '';

        var dotEl = card.querySelector(DOT_SEL);
        var dotCls = pickClass(dotEl, TIER_CLASSES) || 'delay-unknown';
        var spdCls = (typeof window._speechRateTier === 'function') ? window._speechRateTier(st) : null;

        var cc = String(st.countrycode || card.getAttribute('data-countrycode') || '').toUpperCase();
        var flag = ccFlag(cc);
        var lang = st.language ? String(st.language) : '';
        var delayMs = parseInt(st.delay_ms, 10);
        if (!delayMs) delayMs = parseInt(card.getAttribute('data-delay-ms'), 10) || 0;
        var sr = parseFloat(st.audio_speech_rate);
        var clicks = parseInt(st.clickcount, 10) || 0;

        // 头部：台标 / 台名 / 国家代码 · 语言 · 语速档位
        var name = st.display_name || st.name || st.station_name || '';
        elName.textContent = name || t('unknownStation', '未知电台');
        var sub = [];
        if (flag) sub.push(flag + ' ' + cc);
        else if (cc) sub.push(cc);
        if (lang) sub.push(lang);
        if (spdCls) sub.push(t('drawerSpeechRate', '语速') + ' ' + speedLabel(spdCls));
        elSub.textContent = sub.join(' · ');
        elSub.hidden = sub.length === 0;

        var fav = st.favicon || card.getAttribute('data-favicon') || '';
        // P2-⑤：抽屉头部台标复用统一 favicon 链路（记忆直出/本地/代理/候选/单字 monogram），与卡片同源
        if (window._faviconBindImg) window._faviconBindImg(elLogo, fav, st);
        else { elLogo.onerror = function () { elLogo.onerror = null; elLogo.src = 'app-icon.png'; }; elLogo.src = fav || 'app-icon.png'; }

        // 连接质量：圆点（同卡片口径）+ 精确 ms + 档位 + 上次实测
        var glyph = dotEl && dotEl.textContent ? dotEl.textContent.trim() : '●';
        if (!glyph || glyph === '★') glyph = '●';
        elQ.innerHTML =
            '<span class="brd-dot ' + dotCls + '">' + esc(glyph) + '</span>' +
            '<span class="brd-q-main">' + esc(t('delay', '延迟')) + ' <b>' +
                (delayMs > 0 ? delayMs : '--') + '</b> ms · <b>' + esc(tierLabel(dotCls)) + '</b></span>' +
            '<small>' + esc(t('drawerLastTested', '上次实测')) + ' ' + esc(agoText(st.lastchecktime)) + '</small>';

        // 电台信息：只渲染真有数据的行
        var rows = [];
        if (sr > 0) {
            rows.push([t('drawerSpeechRate', '语速'),
                '<span class="brd-v">' + sr.toFixed(1) + ' ' + esc(t('drawerSyllables', '音节/分')) +
                (spdCls ? '<em>' + esc(speedLabel(spdCls)) + '</em>' : '') + '</span>']);
        }
        if (lang) {
            rows.push([t('language', '语言'), '<span class="brd-v">' + esc(lang) + '</span>']);
        }
        if (cc || st.country) {
            var countryName = st.country ? String(st.country) : '';
            var countryTxt = (flag ? flag + ' ' : '') + esc(countryName || cc);
            rows.push([t('drawerCountry', '国家/地区'), '<span class="brd-v">' + countryTxt + '</span>']);
        }
        var clicksTxt = fmtClicks(clicks);
        if (clicksTxt) {
            rows.push([t('drawerHeat', '热度'),
                '<span class="brd-v">' + esc(clicksTxt) + '<em>' + esc(t('drawerHeatUnit', '累计收听')) + '</em></span>']);
        }
        elInfoSec.hidden = rows.length === 0;
        elKv.innerHTML = rows.map(function (r) {
            return '<span class="brd-k">' + esc(r[0]) + '</span>' + r[1];
        }).join('');

        // AI 理由：只有 AI 搜索结果才有 ai_reason
        var reason = st.ai_reason ? String(st.ai_reason).trim() : '';
        elAiSec.hidden = !reason;
        elReason.textContent = reason;

        // 简介：先看手头有没有（卡片 JSON 自带的 ai_description），没有再后台拉 AI
        loadDesc(st);
    }

    // ---------- 简介 ----------
    function descLang() {
        try {
            if (typeof window.getLanguage === 'function') {
                var l = window.getLanguage();
                if (l) return String(l);
            }
        } catch (e) {}
        return 'zh';
    }

    function fillDesc(st, text) {
        // 抽屉已关闭或已切换电台：丢弃过期结果。
        // 注意不判 is-open：openFromCard 先 render() 后才加 is-open，缓存命中的同步路径会被误吞
        if (!sheet || currentStation !== st) return;
        var snip = descSnippet(text, DESC_MAX);
        elDescT.textContent = snip;
        elDescSec.hidden = !snip;
    }

    function loadDesc(st) {
        var lang = descLang();
        var uuid = st.station_uuid || st.stationuuid || st.id;
        var cacheKey = uuid ? (uuid + '|' + lang) : '';
        if (cacheKey && descCache[cacheKey]) {
            fillDesc(st, descCache[cacheKey]);
            return;
        }

        // 手头已有的 AI 简介（语言匹配、且不是服务端字段拼接文本）直接用
        var local = st.ai_description ? acceptDescText(String(st.ai_description), lang) : '';
        if (local) {
            if (cacheKey) descCache[cacheKey] = local;
            fillDesc(st, local);
            return;
        }

        // 无 uuid 无法请求 AI，到此为止
        if (!uuid) return;

        // 后台请求 AI 简介：只接受真正的 AI 结果，忽略服务端字段拼接的 fallback
        var fetchFn = (typeof window.fetchWithTimeout === 'function') ? window.fetchWithTimeout : window.fetch;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
        fetchFn(apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + encodeURIComponent(lang), 35000)
            .then(function (resp) { if (!resp.ok) throw new Error('http ' + resp.status); return resp.json(); })
            .then(function (data) {
                if (currentStation !== st) return;
                if (!data || data.source === 'fallback') return;
                var text = data.description || data.ai_description || data.text || '';
                var ok = acceptDescText(text, lang);
                if (!ok) return;
                if (cacheKey) descCache[cacheKey] = ok;
                st.ai_description = ok; // 回写电台对象，与播放页/分享链路共享
                fillDesc(st, ok); // 已关闭或换台时内部会丢弃，但缓存已留好
            })
            .catch(function () {});
    }

    // ---------- 开关 ----------
    function openFromCard(card) {
        if (!card) return;
        ensureDom();
        currentCard = card;
        render(card);
        lastFocus = document.activeElement;
        backdrop.classList.add('is-open');
        sheet.classList.add('is-open');
        sheet.scrollTop = 0;
        try { sheet.focus({ preventScroll: true }); } catch (e) { try { sheet.focus(); } catch (e2) {} }
    }

    function close() {
        if (!sheet || !sheet.classList.contains('is-open')) return;
        backdrop.classList.remove('is-open');
        sheet.classList.remove('is-open');
        sheet.style.transform = '';
        currentCard = null;
        currentStation = null;
        if (lastFocus && typeof lastFocus.focus === 'function') {
            try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
        }
        lastFocus = null;
    }

    function playCurrent() {
        var card = currentCard;
        var st = currentStation;
        close();
        if (card && card.isConnected && typeof window.playStationByEl === 'function') {
            window.playStationByEl(card);
            return;
        }
        if (st && typeof window.playStationByUrl === 'function') {
            var url = st.url_resolved || st.url || '';
            if (!url) return;
            window.playStationByUrl(url, st.name || st.station_name || '', st.favicon || '',
                st.id || st.station_uuid || st.station_id || '',
                { delay_ms: st.delay_ms || 0, countrycode: st.countrycode || '' });
        }
    }

    // ---------- 下滑关闭 ----------
    function bindDrag() {
        var grab = sheet.querySelector('.brd-grab');
        var startY = null;
        grab.addEventListener('pointerdown', function (e) {
            startY = e.clientY;
            sheet.style.transition = 'none';
            if (grab.setPointerCapture) {
                try { grab.setPointerCapture(e.pointerId); } catch (e2) {}
            }
        });
        grab.addEventListener('pointermove', function (e) {
            if (startY === null) return;
            var dy = Math.max(0, e.clientY - startY);
            sheet.style.transform = 'translateY(' + dy + 'px)';
        });
        function end(e) {
            if (startY === null) return;
            var dy = Math.max(0, (e && typeof e.clientY === 'number' ? e.clientY : 0) - startY);
            sheet.style.transition = '';
            startY = null;
            if (dy > 70) close();
            else sheet.style.transform = '';
        }
        grab.addEventListener('pointerup', end);
        grab.addEventListener('pointercancel', end);
    }

    /**
     * 左右边缘滑动关闭抽屉。
     * 跟「我的」页的 设置/帮助/关于/用户信息 面板（help-overlay 家族）口径一致：
     *   - 起点在屏幕左/右 50px 内
     *   - 横向位移 > 50px 且 > 纵向 * 1.5
     *   → 关抽屉
     * 不复用 gesture-handler.js 的全局关闭器，因为那套依赖 help-overlay 类，
     * 而抽屉（brd-sheet）走的是自己闭包里的 close()。
     * 与现有顶部下滑（bindDrag）并存，互不冲突。
     */
    function bindEdgeSwipe() {
        var startX = 0, startY = 0, active = false;
        sheet.addEventListener('touchstart', function (e) {
            if (e.touches.length !== 1) return;
            var x = e.touches[0].clientX, y = e.touches[0].clientY;
            var w = window.innerWidth;
            if (x < 50 || x > w - 50) {
                startX = x; startY = y; active = true;
            } else {
                active = false;
            }
        }, { passive: true });
        sheet.addEventListener('touchend', function (e) {
            if (!active || e.changedTouches.length !== 1) { active = false; return; }
            var dx = e.changedTouches[0].clientX - startX;
            var dy = e.changedTouches[0].clientY - startY;
            active = false;
            if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                close();
            }
        }, { passive: true });
    }

    // ---------- 入口：圆点 / 语速胶囊 ----------
    // 用 window 捕获阶段：必须比卡片自己的 click（播放）和 station-categories-3.js 的
    // 长按兜底（document 捕获）都早，才能在长按收藏后不再误开抽屉。
    window.addEventListener('click', function (e) {
        if (window._lpSkipClick) return;              // 刚长按完（收藏乒乓），本次点击作废
        var target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        var tap = target.closest(TAP_SEL);
        if (!tap) return;
        var card = tap.closest(CARD_SEL);
        if (!card) return;
        // 已收藏卡片的「圆点」位置显示的是 ★（收藏态），点它仍然走播放，不开抽屉
        if (tap.classList.contains('recommend-card-dot') || tap.classList.contains('category-card-dot')) {
            if (card.classList.contains('favorited')) return;
        }
        e.preventDefault();
        e.stopPropagation();
        openFromCard(card);
    }, true);

    document.addEventListener('keydown', function (e) {
        if (!sheet || !sheet.classList.contains('is-open')) return;
        if (e.key === 'Escape' || e.keyCode === 27) {
            close();
            return;
        }
        // 焦点圈在抽屉内（Tab / Shift+Tab）
        if (e.key !== 'Tab') return;
        var f = sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        var first = f[0];
        var last = f[f.length - 1];
        var active = document.activeElement;
        if (e.shiftKey && (active === first || active === sheet)) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
        }
    });

    // 供其它模块/调试直接打开
    window.openStationDrawer = openFromCard;
    window.closeStationDrawer = close;
})();
