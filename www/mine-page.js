/**
 * 「我的」页 v2 —— 分组行列表的摘要值 + 账号头部 + 迷你播放栏定时按钮
 *
 * 设计要点：
 * - 每一行右侧显示"当前值"，收起状态也能看见状态，避免必须点开才知道自己选了什么。
 * - 折叠/展开仍由 station-categories-3.js 的 mine-card 手风琴逻辑负责，
 *   本文件只负责：组标题文案、摘要值刷新、账号头部、迷你栏定时按钮。
 * - 定时关闭从「我的」移到了迷你播放栏（它本质是播放控制，不是设置项）。
 */
(function () {
    'use strict';

    function t(k, fb) {
        try {
            var v = (typeof window.t === 'function') ? window.t(k) : null;
            if (v && v !== k) return v;
        } catch (e) {}
        return fb;
    }

    function $(id) { return document.getElementById(id); }
    function setText(id, txt) {
        var el = $(id);
        if (el && txt != null && el.textContent !== txt) el.textContent = txt;
    }

    // ---------- 摘要值 ----------
    var LANG_NAME = {};   // code -> 原语种名
    function _langName(code) {
        try {
            var lp = window.LanguagePrefs;
            if (lp && lp.LANGS) {
                for (var i = 0; i < lp.LANGS.length; i++) {
                    if (lp.LANGS[i].code === code) {
                        // EN 界面用 exonym（中文 → Chinese），其它界面原生名
                        return (lp.displayName ? lp.displayName(lp.LANGS[i]) : lp.LANGS[i].name);
                    }
                }
            }
        } catch (e) {}
        return code;
    }

    function refreshAudible() {
        var el = $('mineAudibleLangValue');
        if (!el) return;
        var codes = [];
        try {
            codes = (window.LanguagePrefs && window.LanguagePrefs.get) ? window.LanguagePrefs.get() : [];
        } catch (e) { codes = []; }
        if (!codes || !codes.length) {
            el.textContent = t('mineSummaryNoSel', '未选语种');
            return;
        }
        var names = [];
        for (var i = 0; i < codes.length; i++) names.push(_langName(codes[i]));
        // 分隔符跟随界面语言：英文界面用半角逗号，避免「中文、English」这种混排
        var _isEn = false;
        try { _isEn = (localStorage.getItem('radioLanguage') === 'en'); } catch (e) {}
        el.textContent = names.join(_isEn ? ', ' : '、');
    }

    function refreshUiLang() {
        var lang = 'zh';
        try {
            lang = localStorage.getItem('radioLanguage') || document.documentElement.lang || 'zh';
        } catch (e) {}
        lang = (lang === 'en') ? 'en' : 'zh';
        setText('mineLanguageValue', lang === 'en' ? 'English' : '中文');
    }

    function _modeLabel() {
        var m = 'system';
        try { m = localStorage.getItem('brDarkModePreference') || 'system'; } catch (e) {}
        if (m === 'dark') return t('mineSummaryThemeModeDark', '深色');
        if (m === 'light') return t('mineSummaryThemeModeLight', '浅色');
        return t('mineSummaryThemeModeSystem', '跟随系统');
    }

    function _themeLabel() {
        var theme = 'default';
        try { theme = (window.getColorTheme && window.getColorTheme()) || 'default'; } catch (e) {}
        var item = document.querySelector('.color-theme-item[data-theme="' + theme + '"] span');
        return item ? item.textContent.trim() : '';
    }

    function refreshTheme() {
        var el = $('mineThemeValue');
        if (!el) return;
        var sep = t('mineSummaryThemeSep', ' · ');
        var color = _themeLabel();
        el.textContent = color ? (_modeLabel() + sep + color) : _modeLabel();
    }

    function refreshFont() {
        var el = $('mineFontSizeValue');
        if (!el) return;
        var scale = 1;
        try { scale = (window.getFontSizeScale && window.getFontSizeScale()) || 1; } catch (e) {}
        el.textContent = Math.round(scale * 100) + '%';
    }

    // 紧凑视图（卡片缩一档）：刷新开关值；开关本身由 station-categories-3.js 的
    // _applyCompactView 负责，这里只同步摘要文字（与 refreshFont 同级）。
    function refreshCompact() {
        var el = $('mineCompactValue');
        if (!el) return;
        var on = false;
        try { on = (window.isCompactView && window.isCompactView()); } catch (e) {}
        el.textContent = on ? t('mineCompactOn', '开') : t('mineCompactOff', '关');
    }

    function refreshListenMode() {
        var m = 'standard';
        try { m = (window.PureListen && window.PureListen.getMode) ? window.PureListen.getMode() : 'standard'; } catch (e) {}
        setText('mineListenModeValue', m === 'pure' ? t('modePure', '极简') : t('modeStandard', '标准'));
        var btns = document.querySelectorAll('#mineListenModeBody [data-plmode]');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-plmode') === m;
            btns[i].classList.toggle('pl-mode-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }

    // 车机模式开关（第 1 层，2026-11-28）：左右双栏 + 放大触控 + 禁 3D，横屏大屏上车用。
    // 按钮点击由 pure-listen.js 事件委托（#mineCarModeBtn → setCarMode），这里只负责刷文案。
    function refreshCarMode() {
        var on = false;
        try { on = !!(window.PureListen && window.PureListen.isCarMode && window.PureListen.isCarMode()); } catch (e) {}
        var btn = document.getElementById('mineCarModeBtn');
        if (btn) {
            // 分隔符随语言切换：中文用全角「：」，英文用半角「: 」，否则英文下出现「Car mode：Off」混排。
            var sep = (window.getLanguage && window.getLanguage() === 'en') ? ': ' : '：';
            btn.textContent = (t('mineCarMode', '车机模式') + sep + (on ? t('on', '开') : t('off', '关')));
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.classList.toggle('pl-mode-active', on);
        }
        // 说明文字原先是 index.html 里的静态中文，英文界面下一直显示「左右双栏（列表 + 播放页）…」。
        // 改为按语言写入（键 mineCarModeDesc 中英齐全），与本卡其它文案口径一致。
        setText('mineCarModeDesc', t('mineCarModeDesc', '左右双栏（列表 + 播放页）、触控放大、禁 3D 翻面'));
    }

    // ---------- 1675 单台连续收听上限（封顶） ----------
    // 状态真源在原生 prefs（KEY_CAP_MIN）：计时/闹钟由 RadioService + widget 闹钟负责，
    // App 关闭也生效。网页端无原生桥时退回 localStorage（仅记录，不产生封顶行为）。
    var LISTEN_CAP_OPTIONS = [0, 60, 120, 240];
    var LISTEN_CAP_LS_KEY = 'brListenCapMin';

    function getListenCap() {
        var rp = window.RadioPlayer;
        if (rp && typeof rp.getListenCapMinutes === 'function') {
            try {
                var v = parseInt(rp.getListenCapMinutes(), 10);
                if (LISTEN_CAP_OPTIONS.indexOf(v) >= 0) return v;
            } catch (e) { /* 旧版 APK 无此接口 */ }
        }
        try {
            var ls = parseInt(localStorage.getItem(LISTEN_CAP_LS_KEY) || '', 10);
            if (LISTEN_CAP_OPTIONS.indexOf(ls) >= 0) return ls;
        } catch (e) {}
        return 120;   // 默认 2 小时
    }

    function setListenCap(min) {
        var v = LISTEN_CAP_OPTIONS.indexOf(min) >= 0 ? min : 120;
        try { localStorage.setItem(LISTEN_CAP_LS_KEY, String(v)); } catch (e) {}
        var rp = window.RadioPlayer;
        if (rp && typeof rp.setListenCapMinutes === 'function') {
            try { rp.setListenCapMinutes(v); } catch (e) {}
        }
    }

    function capLabel(min) {
        if (min === 0) return t('listenCapOff', '关闭');
        var h = min / 60;
        if (h === 1) return t('listenCapHour1', '1 小时');
        if (h === 2) return t('listenCapHour2', '2 小时');
        return t('listenCapHour4', '4 小时');
    }

    function refreshListenCap() {
        var row = $('mineListenCapTabs');
        if (!row) return;
        var cur = getListenCap();
        // 只在首次或被外部改动时重建 DOM，避免每次 refresh 丢焦点
        if (!row._built) {
            row._built = true;
            for (var i = 0; i < LISTEN_CAP_OPTIONS.length; i++) {
                (function (min) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'mine-lang-btn';
                    b.setAttribute('data-cap', String(min));
                    b.setAttribute('style', 'flex:1;');
                    b.addEventListener('click', function (e) {
                        e.stopPropagation();
                        // 先写原生再刷 UI：写失败（旧 APK）也保持本地回显一致
                        setListenCap(min);
                        refreshListenCap();
                    });
                    row.appendChild(b);
                })(LISTEN_CAP_OPTIONS[i]);
            }
        }
        var btns = row.querySelectorAll('[data-cap]');
        for (var j = 0; j < btns.length; j++) {
            var m = parseInt(btns[j].getAttribute('data-cap'), 10);
            btns[j].textContent = capLabel(m);
            var on = (m === cur);
            btns[j].classList.toggle('pl-mode-active', on);
            btns[j].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        var hint = $('mineListenCapHint');
        if (hint) {
            hint.textContent = cur === 0
                ? t('listenCapHintOff', '已关闭上限，连续收听不再自动暂停。')
                : t('listenCapHint', '同一电台连续播放到 {n} 后自动暂停，可点通知「继续播放」续听。切台重新计时。')
                    .replace('{n}', capLabel(cur));
        }
    }
    window.getListenCap = getListenCap;
    window.setListenCap = setListenCap;

    function refreshPlayGroup() {
        var el = $('mineGroupPlayValue');
        if (!el) return;
        var on = true;
        try {
            on = (typeof window.isAutoPlayEnabled === 'function')
                ? !!window.isAutoPlayEnabled()
                : (localStorage.getItem('radioAutoPlay') !== 'false');
        } catch (e) { on = true; }
        var sep = t('mineSummaryAutoSep', ' · ');
        el.textContent = t('mineAutoPlay', '自动播放').replace(/^[^\u4e00-\u9fa5A-Za-z]+/, '') + ' ' +
            (on ? t('mineSummaryAutoOn', '开') : t('mineSummaryAutoOff', '关'));
        // 音量稳定（VIP）状态
        try {
            var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
            if (isVip) {
                var vsOn = (typeof window.getSetting === 'function')
                    ? !!window.getSetting('radioVolumeStabilization', true) : true;
                el.textContent += sep + t('mineVolStabTitle', '音量稳定') + ' ' +
                    (vsOn ? t('mineSummaryAutoOn', '开') : t('mineSummaryAutoOff', '关'));
            }
        } catch (e) {}
    }

    function refreshDataGroup() {
        var el = $('mineGroupDataValue');
        if (!el) return;
        var loggedIn = false;
        try { loggedIn = !!(window.isLoggedIn && window.isLoggedIn()); } catch (e) {}
        var sep = t('mineSummaryThemeSep', ' · ');
        el.textContent = loggedIn
            ? (t('mineSummarySync', '同步') + sep + t('mineSummaryDl', '下载'))
            : t('mineAccountGuest', '未登录');
    }

    function refreshAboutGroup() {
        var el = $('mineGroupAboutValue');
        if (!el) return;
        var ver = window.CURRENT_APP_VER || '';
        el.textContent = ver ? ('v' + ver) : '';
        /* 1206 遗留：iOS 无热更桥，更新走 App Store——仅 iOS 端显示提示行 */
        var hint = $('mineIosUpdateHint');
        var hintText = $('mineIosUpdateHintText');
        if (hint && hintText) {
            var isIos = !!(window.Entitlement && window.Entitlement.platform && window.Entitlement.platform() === 'ios');
            hint.style.display = isIos ? '' : 'none';
            hintText.textContent = t('aboutIosUpdateHint', 'iOS 版本请在 App Store 中更新');
        }
    }

    // ---------- 账号头部 ----------
    function refreshAccountHead() {
        var nameEl = $('mineAccountTitle');
        var subEl = $('mineAccountSub');
        var avEl = $('mineAvatar');
        if (!nameEl || !subEl) return;

        var loggedIn = false, info = null;
        try {
            loggedIn = !!(window.isLoggedIn && window.isLoggedIn());
            info = (window.getUserInfo && window.getUserInfo()) || null;
        } catch (e) {}

        if (loggedIn) {
            var nm = (info && (info.name || info.nickname || info.email)) || t('mineAccountUser', '用户');
            nameEl.textContent = nm;
            var sub = (info && info.email) ? info.email : t('mineAccountFree', '普通用户');
            var vip = false, isTrial = false;
            try {
                vip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
                isTrial = !!(window.Entitlement && window.Entitlement.isTrial && window.Entitlement.isTrial());
            } catch (e) {}
            if (vip && isTrial) {
                var rem = (window.Entitlement.getVipRemainingDays ? window.Entitlement.getVipRemainingDays() : null);
                sub = t('mineAccountTrialBadge', 'VIP 体验中')
                    + (rem != null && rem > 0 ? t('mineAccountTrialLeft', '（剩 {0} 天）').replace('{0}', rem) : '')
                    + ' · ' + sub;
            } else if (vip) {
                sub = 'VIP · ' + sub;
            }
            subEl.textContent = sub;
            if (avEl) {
                avEl.textContent = String(nm).trim().charAt(0).toUpperCase() || '👤';
                avEl.style.background = '';
            }
        } else {
            nameEl.textContent = t('mineAccountGuest', '未登录');
            subEl.textContent = t('mineGuestHint', '点击登录');
            if (avEl) avEl.textContent = '👤';
        }
    }

    // ---------- 组标题（随语言切换） ----------
    function refreshLabels() {
        setText('mineGroupCommonTitle', t('mineGroupNameCommon', '常用'));
        setText('mineListenModeTitle', t('mineListenMode', '收听模式'));
        setText('mineListenModeDesc', t('mineListenModeDesc', '极简：全屏单台聆听，切换立即生效'));
        setText('minePlModeStandard', t('plModeStandard', '标准'));
        setText('minePlModeMinimal', t('plModeMinimal', '极简'));
        setText('mineGroupCommonSub', t('mineGroupCommonSub', '最常用电台/功能'));
        setText('mineGroupMoreTitle', t('mineGroupNameMore', '更多'));
        setText('mineGroupMoreSub', t('mineGroupMoreSub', '更多设置'));
        setText('mineGroupPlayTitle', t('mineGroupPlay', '播放设置'));
        setText('mineGroupPlaySub', t('mineGroupPlaySub', '自动播放/音量/字体'));
        setText('mineListenCapTitle', t('listenCapTitle', '单台连续收听上限'));
        setText('mineGroupDataTitle', t('mineGroupData', '收藏与下载'));
        setText('mineGroupDataSub', t('mineGroupDataSub', '云端同步/缓存'));
        setText('mineGroupAboutTitle', t('mineGroupAbout', '关于与支持'));
        setText('mineGroupAboutSub', t('mineGroupAboutSub', '版本/帮助/反馈'));
        setText('mineAddWidgetTitle', t('mineAddWidget', '添加桌面小组件'));
        // 小组件配色：标题 + 三个色板名
        setText('mineWidgetThemeLabel', t('mineWidgetTheme', '小组件配色'));
        var _themeNames = {
            silver: t('mineWidgetThemeSilver', '亮银'),
            orange: t('mineWidgetThemeOrange', '橙红'),
            dark: t('mineWidgetThemeDark', '深空灰')
        };
        var _themeBtns = document.querySelectorAll('.mine-widget-theme');
        for (var _ti = 0; _ti < _themeBtns.length; _ti++) {
            var _key = _themeBtns[_ti].getAttribute('data-widget-theme');
            var _lab = _themeBtns[_ti].querySelector('.mine-widget-theme-name');
            if (_lab && _themeNames[_key]) _lab.textContent = _themeNames[_key];
        }
        var btn = $('sppMiniTimerBtn');
        if (btn) btn.title = t('mineTimerTitle', '⏱ 定时关闭');
        // 下载管理页副标
        setText('recSub', t('recSub', '本地音频文件管理'));
        // 收听历史页副标
        setText('historySub', t('historySub', '过去 7 天的收听记录'));
    }

    var refreshAll = function () {
        try { refreshLabels(); } catch (e) {}
        try { refreshAccountHead(); } catch (e) {}
        try { refreshAudible(); } catch (e) {}
        try { refreshUiLang(); } catch (e) {}
        try { refreshTheme(); } catch (e) {}
        try { refreshFont(); } catch (e) {}
        try { refreshCompact(); } catch (e) {}
        try { refreshListenMode(); } catch (e) {}
        try { refreshCarMode(); } catch (e) {}
        try { refreshPlayGroup(); } catch (e) {}
        try { refreshListenCap(); } catch (e) {}
        try { refreshDataGroup(); } catch (e) {}
        try { refreshAboutGroup(); } catch (e) {}
    };
    window.refreshMineSummaries = refreshAll;

    // ---------- 迷你播放栏定时按钮 ----------
    function bindTimerButton() {
        var btn = $('sppMiniTimerBtn');
        if (!btn || btn.getAttribute('data-bound') === '1') return;
        btn.setAttribute('data-bound', '1');
        btn.addEventListener('click', function (e) {
            e.stopPropagation();          // 避免触发迷你栏的展开播放器
            // handleTimerBtnClick：倒计时中 → 取消；未倒计时 → 打开时长选择
            if (typeof window.handleTimerBtnClick === 'function') {
                window.handleTimerBtnClick();
                return;
            }
            if (typeof window.showTimerPicker === 'function') window.showTimerPicker();
        });
    }

    // ---------- 添加桌面小组件（仅 Android 原生 + 桥可用时显示） ----------
    function widgetToast(msg) {
        var el = $('brWidgetToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'brWidgetToast';
            el.style.cssText = 'position:fixed;left:50%;bottom:calc(30px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:16000;background:rgba(20,16,14,.92);color:#fff;padding:9px 16px;border-radius:9999px;font-size:13px;line-height:1.35;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;pointer-events:none;opacity:0;transition:opacity .18s ease;max-width:86vw;white-space:normal;text-align:center;';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.style.opacity = '1';
        clearTimeout(el._t);
        el._t = setTimeout(function () { el.style.opacity = '0'; }, 3200);
    }

    /**
     * 刷新「添加桌面小组件」卡片可见性。
     * 归属：仅 Android 原生（有 requestAddRadioWidget 桥）显示，iOS / 纯网页隐藏。
     * 返回 true 表示桥已就绪、卡片已显示。
     */
    function refreshWidgetCard() {
        var card = $('mineAddWidgetCard');
        if (!card) return false;
        var rp = window.RadioPlayer;
        var ok = !!(rp && typeof rp.requestAddRadioWidget === 'function');
        card.style.display = ok ? '' : 'none';
        if (ok) syncWidgetTheme();   // 卡片可见时才读原生主题，避免无谓桥调用
        return ok;
    }

    /**
     * 桥注入是异步的，且可能晚于本脚本 init（实测 Android 冷启动时
     * RadioPlayer 可能到 init 之后才注入）。此前只在 init / +600ms / +2000ms
     * 三个时刻探测，错过就永久隐藏卡片 —— 这就是「我的页看不到添加小组件卡片」的原因。
     *
     * 三重兜底：
     * ① 立即探一次（桥已就绪的情形，零延迟）
     * ② 挂 __brOnRadioPlayerReady 事件（原生注入完成后会主动回调）
     * ③ 有限轮询 12s（每 400ms），覆盖「原生未回调」的老版本 App
     * 任一命中即停，避免无谓的定时器与桥调用。
     */
    function watchWidgetBridge() {
        if (refreshWidgetCard()) return;

        // ② 原生注入完成回调：包装而非覆盖，保留 player-core 的既有逻辑
        var prev = window.__brOnRadioPlayerReady;
        window.__brOnRadioPlayerReady = function () {
            try { if (typeof prev === 'function') prev.apply(this, arguments); } catch (e) {}
            refreshWidgetCard();
        };

        // ③ 有限轮询兜底：命中或超时即清理
        var tries = 0;
        var timer = setInterval(function () {
            tries++;
            if (refreshWidgetCard() || tries >= 30) clearInterval(timer);
        }, 400);
    }

    window.mineAddWidget = function () {
        var rp = window.RadioPlayer;
        if (!rp || typeof rp.requestAddRadioWidget !== 'function') {
            widgetToast(t('mineAddWidgetFail', '请长按桌面空白处 → 小组件，手动添加「寰宇听风」'));
            return;
        }
        var code;
        try { code = rp.requestAddRadioWidget(); }
        catch (e) { code = -1; }
        if (code === 1) widgetToast(t('mineAddWidgetOk', '已发起添加请求，请在桌面确认放置'));
        else if (code === 2) widgetToast(t('mineAddWidgetExists', '桌面上已有小组件，无需重复添加'));
        else if (code === 0) widgetToast(t('mineAddWidgetOld', '需要 Android 8.0 及以上系统'));
        else widgetToast(t('mineAddWidgetFail', '当前桌面不支持，请长按桌面空白处 → 小组件，手动添加「寰宇听风」'));
    };

    // ---------- 小组件配色主题（仅原生；与「添加小组件」同卡片） ----------
    var WIDGET_THEMES = ['silver', 'orange', 'dark', 'white'];

    /** 高亮当前选中的色板：选中项加主题橙描边 + 淡底 */
    function markWidgetTheme(theme) {
        var cur = WIDGET_THEMES.indexOf(theme) >= 0 ? theme : 'silver';
        var btns = document.querySelectorAll('.mine-widget-theme');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-widget-theme') === cur;
            btns[i].style.borderColor = on ? '#c15f3c' : 'rgba(128,128,140,.28)';
            btns[i].style.borderWidth = on ? '2px' : '1.5px';
            btns[i].style.background = on ? 'rgba(193,95,60,.10)' : 'transparent';
        }
    }

    /** 从原生读当前主题，同步色板高亮（App 启动 / 卡片显示时调用） */
    function syncWidgetTheme() {
        var rp = window.RadioPlayer;
        if (!rp || typeof rp.getWidgetTheme !== 'function') return;
        var cur = '';
        try { cur = rp.getWidgetTheme(); } catch (e) { cur = ''; }
        markWidgetTheme(cur);
    }

    window.mineSetWidgetTheme = function (theme) {
        var rp = window.RadioPlayer;
        if (!rp || typeof rp.setWidgetTheme !== 'function') return;
        try {
            rp.setWidgetTheme(theme);
            markWidgetTheme(theme);
            widgetToast(t('mineWidgetThemeOk', '小组件配色已更新'));
        } catch (e) {
            widgetToast(t('mineWidgetThemeFail', '配色设置失败，请重试'));
        }
    };

    // ---------- 初始化 ----------
    function init() {
        refreshAll();
        bindTimerButton();
        // 桥注入时机不确定（详见 watchWidgetBridge 注释），用事件 + 有限轮询兜底，
        // 取代此前 0/600ms/2000ms 三次固定探测（错过即永久隐藏卡片）。
        watchWidgetBridge();

        // 语言切换 / 登录 / 会员 / 语种偏好变化后刷新摘要
        var evts = ['language-changed', 'br:auth-changed', 'br:entitlement-changed', 'br:audible-langs-changed', 'pl-mode-changed', 'br-car-mode-changed'];
        for (var i = 0; i < evts.length; i++) {
            (function (name) {
                window.addEventListener(name, function () { refreshAll(); });
                if (window.eventBus && typeof window.eventBus.on === 'function') {
                    try { window.eventBus.on(name, function () { refreshAll(); }); } catch (e) {}
                }
            })(evts[i]);
        }
        // 进入「我的」页时刷新（page-router 也会调 mineCollapseAll）
        document.addEventListener('click', function (e) {
            var el = e.target;
            while (el && el !== document.body) {
                if (el.id === 'navMine') { setTimeout(refreshAll, 30); return; }
                el = el.parentElement;
            }
        }, true);

        // 主题 / 字号改变后立刻刷新摘要（包一层，不改变原函数行为）
        var wrap = function (name, after) {
            var orig = window[name];
            if (typeof orig !== 'function' || orig.__wrappedSummary) return;
            var fn = function () {
                var r = orig.apply(this, arguments);
                try { after(); } catch (e) {}
                return r;
            };
            fn.__wrappedSummary = true;
            window[name] = fn;
        };
        wrap('setColorTheme', refreshTheme);
        wrap('setDarkModePreference', refreshTheme);
        wrap('setFontSizeScale', refreshFont);
        wrap('setUiLanguage', function () { setTimeout(refreshAll, 50); });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
