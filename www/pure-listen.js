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

    // 左右分栏是否生效。必须定义在 IIFE 顶层（不能放进 buildDOM 内），
    // 供 setPane() 与手势链共用。
    //
    // 1537：改为**只看 html.pl-fold-vsplit 是否被挂上**，不再叠加 orientation 判断。
    // 原因：分栏方向现在可由用户设置（我的 → 外观 → 分栏方向），
    //   若用户选「总是左右」，竖屏下 class 也会挂上；此时若仍用
    //   matchMedia('(orientation: landscape)') 二次筛选，会出现
    //   「CSS 按分栏渲染、JS 却按单页处理」的错位。
    // class 是唯一真源：applyFoldMode() 已经保证只在需要时才挂。
    function vsplitOn() {
        return document.documentElement.classList.contains('pl-fold-vsplit');
    }

    // 1570：主界面折叠双栏（左栏主界面 + 右栏内嵌极简页）。
    // 真源是 html.br-main-split；控制器只挂/摘这一类，各处行为统一读它。
    function mainSplitOn() {
        return document.documentElement.classList.contains('br-main-split');
    }
    // 双栏判定阈值（1573 下调：原 840 把折叠机内屏整个排除在外）。
    // 依据：折叠机展开内屏的 CSS 视口宽度实测多在 690~780（Find N5 / Z Fold 系列
    // 内屏约 700~760，Duo 951），840 的旧门槛导致「内屏永远进不了双栏」——
    // 用户的观感就是「左半是封面、右半是电台信息」，即全屏极简页自带的
    // pl-fold-vsplit 在生效，而双栏从没被启用过。
    // 新口径（与极简页 pl-fold 同源，不再各自一套）：
    //   宽 ≥ 620（半屏 310，左列表/右封面都能放下）+ 短边 ≥ 560（否决 844×390、
    //   932×430 这类横放手机）+ 横向（axis=auto 时）。
    var MAIN_SPLIT_MIN_W = 620;
    var MAIN_SPLIT_MIN_SHORT = 560;

    // ── 车机模式（第 1 层，2026-11-28）──────────────────────────────────
    // 车机不是「手机拉大」：驾驶安全优先、横屏大屏、远处阅读。
    // 第 1 层（纯前端、可热更、不碰车机原生）：把现成 App 切成「车机壳」——
    //   ① 强制左右双栏（左=电台列表/搜索，右=极简播放页），复用 1570 br-main-split；
    //   ② 触控目标放大、字号放大、禁 3D 翻面（车机 WebView 对 preserve-3d 兼容差）；
    //   ③ 大屏 PWA 也能用（放宽 splitGeometryOk 的环境门槛，车机装了 PWA 直接进壳）。
    // 进入：URL ?car=1、localStorage brCarMode=1、或 PureListen.setCarMode(true)。
    // 车机原生壳（https://localhost）本就 _isBundle=true；纯 PWA 走 ?car=1 显式开。
    var CAR_KEY = 'brCarMode';
    var _carOn = (function () {
        try {
            var q = new URLSearchParams(location.search).get('car');
            if (q === '1' || q === 'on') return true;
            if (q === '0' || q === 'off') return false;
            return localStorage.getItem(CAR_KEY) === '1';
        } catch (e) { return false; }
    })();
    function carModeOn() { return _carOn; }
    // ── 1572（用户口径修正）：双栏改为「按需触发」，不再自动开 ─────────────
    // 用户原话：「内屏展开、可以左右分栏的状态下，初始显示宽屏的单栏，点击迷你
    // 播放栏右端的箭头后，右栏显示极简播放页，左栏显示竖屏的页面（主页/探索/我的）」。
    // 因此拆成两层：
    //   canMainSplit()    = 纯能力判定（环境/尺寸/登录态/方向），任何时刻可问；
    //   _mainSplitActive  = 用户意图（仅内存，本次运行有效），由
    //                       enterMainSplit()（点箭头）/ exitMainSplit()（点右栏 ×）改写。
    // 初始 false → 宽屏单栏；关掉 App 再开也回到单栏（不落 localStorage，避免
    // 「某次点过就永久双栏」这种不可见的粘滞状态）。
    var _mainSplitActive = false;
    // 1573：几何可分栏（不看登录态）。单独抽出，是因为 foldEnvDefault() 也要用它
    // 做「形态互斥」——登录态在页面加载早期会抖动（user-auth 异步回填），
    // 若把它掺进互斥判定，会出现「先挂 pl-fold-vsplit、登录后又不摘」的残留。
    // 1573 去掉「必须横向」：点箭头是显式意图，不再用 auto 档宽高比单独拦几何。
    // 1574 起方向改由 splitDirection() 统一决定（见下），本函数只管「几何放不放得下」。
    function splitGeometryOk() {
        if (_foldDisabled) return false;
        // 1611：用户选「单屏」→ 一律不分栏（主界面双栏与极简页上下/左右分栏都关）
        if (foldAxis() === 'none') return false;
        // 与极简页分栏实验同口径：仅原生壳 / 沙箱启用，生产 PWA 不劈。
        // 车机模式例外（2026-11-28）：纯 PWA 车机也要能进左右双栏壳，故车机开着时
        // 不再要求 _isBundle/_isSandbox（登录态仍由 splitIntentOk 单独把关）。
        if (!(_isBundle || _isSandbox || _carOn)) return false;
        if (window.innerWidth < MAIN_SPLIT_MIN_W) return false;
        if (Math.min(window.innerWidth, window.innerHeight) < MAIN_SPLIT_MIN_SHORT) return false;
        return true;
    }
    // ── 1574（用户口径）：「左右分屏限定在一个屏幕方向，另外一个上下分屏」──────
    // 单一真源：按「分栏方向」设置 + 当前视口方向，返回本次该用哪种形态。
    //   h = 左右方向 → 主界面左右双栏（左=主页/搜索/我的，右=极简页三页）
    //   v = 上下方向 → 不进主界面双栏；点箭头打开全屏极简页的上下分栏
    //                  （pl-fold-split，上半屏身份 + 下半屏主体，三页循环）
    // auto：横屏→h，竖屏→v；swap：互换；h/v：用户强制，不随转屏变。
    // 用它一处决定所有行为，避免「主界面双栏」与「极简页自带分栏」各判一次方向、
    // 转屏时两套结论打架（1573 之前正是这种不一致造成「左封面右信息」的困惑）。
    function splitDirection() {
        // 车机模式（2026-11-28）：恒为左右双栏，不随转屏/用户 axis 设置变——
        // 车机大屏横屏就是左右（左列表右播放），竖过来也维持左右，避免车机被转屏切走。
        if (_carOn) return 'h';
        var axis = foldAxis();
        if (axis === 'h') return 'h';
        if (axis === 'v') return 'v';
        var landscape = window.innerWidth > window.innerHeight;
        if (axis === 'swap') landscape = !landscape;
        return landscape ? 'h' : 'v';
    }
    function canMainSplit() {
        if (!splitGeometryOk()) return false;
        // 1574：只有「左右方向」才提供主界面左右双栏；上下方向让箭头退回全屏极简页。
        if (splitDirection() !== 'h') return false;
        // 未登录时不劈：styles.css 对 `body:not(.br-authenticated) .app-container /
        // .bottom-nav` 是 display:none !important，左栏本身不存在，只会在登录卡旁边
        // 留一块孤立播放栏。登录后 user-auth.js 会派发 br:auth-changed 触发重算。
        try {
            if (!document.body || !document.body.classList.contains('br-authenticated')) return false;
        } catch (e) { return false; }
        return true;
    }
    // ── 1575（用户口径）：「随着屏幕旋转，左右分屏和上下分屏直接切换，不经过满屏状态」──
    // 旧实现把「用户意图」和「方向」绑死：_mainSplitActive 只有 canMainSplit()
    // （内含 splitDirection()==='h'）认账才算数。于是旋转到 v 方向时
    // applyMainSplit() 先清意图 → 走 else 分支 closeEmbed() → 整个播放页被关掉、
    // 露出满屏主界面，用户还得重新点箭头才能进上下分栏。这就是「经过满屏」的根因。
    // 现拆两层：
    //   splitIntentOk()  = 意图仍在 ∧ 几何仍放得下 ∧ 仍登录（**不看方向**）
    //   splitDirection() = 决定这一刻渲染哪种形态（h=左右双栏 / v=上下分栏）
    // 方向变化只做形态迁移，不 close()、不重置 pane / 当前台 / 播放状态。
    function splitIntentOk() {
        if (!_mainSplitActive) return false;
        if (!splitGeometryOk()) return false;
        try {
            if (!document.body || !document.body.classList.contains('br-authenticated')) return false;
        } catch (e) { return false; }
        return true;
    }
    // 实际是否要渲染「主界面左右双栏」= 分栏意图 ∧ 当前是左右方向
    function mainSplitWanted() {
        return splitIntentOk() && splitDirection() === 'h';
    }
    // 当前是否以「右栏内嵌」形态呈现（由控制器挂 .pl-embed）。
    var _embed = false;

    // applyFoldMode 定义在 buildDOM() 内部；「我的 → 分栏方向」在 IIFE 顶层
    // 需要触发重算，用这个引用桥接（buildDOM 执行后才有值）。
    var _applyFoldMode = null;
    // 主界面双栏控制器重算入口（文件末尾定义后回填），供 open() 之前对齐状态。
    var _applyMainSplit = null;

    // ── 1537：分栏方向（用户可设）─────────────────────────────────────
    // 背景：近方形折叠屏（OPPO Find N5 内屏 2248×2480，宽高仅差约 10%）
    //   「横拿」时用户主观觉得是横屏，但宽高比可能仍判为竖，导致分栏方向
    //   与直觉相反；不同机型长宽比差异大（Pixel Fold 2208×1840、Z Fold5
    //   2176×1812），无法用单一阈值覆盖所有设备，故开放给用户自选。
    // 持久化：localStorage(brFoldAxis)
    //   auto  自动：宽>高 → 左右；高>宽 → 上下（历史口径，Duo 上验证过）
    //   swap  互换：宽>高 → 上下；高>宽 → 左右
    //   h     总是左右分栏（不区分横竖）
    //   v     总是上下分栏（不区分横竖）
    // 必须定义在 IIFE 顶层：foldEnvDefault()（buildDOM 内）要用，
    //   window.PureListen.setFoldAxis()（顶层导出）也要用。
    var FOLD_AXIS_KEY = 'brFoldAxis';
    function foldAxis() {
        var v = 'auto';
        try { v = localStorage.getItem(FOLD_AXIS_KEY) || 'auto'; } catch (e) {}
        return (v === 'swap' || v === 'h' || v === 'v' || v === 'none') ? v : 'auto';
    }

    // ── 环境与尺寸护栏（1570：从 buildDOM 内部上移到 IIFE 顶层）──────────────
    // 原为 buildDOM 的局部变量，只有极简页建过 DOM 之后才存在；1570 的
    // 「主界面折叠双栏」控制器必须在**页面加载时**就判定（不能等用户点开极简页），
    // 故上移。判定口径一字未改：环境（原生壳 / 沙箱域）+ 显式开关 + 短边否决。
    var DEV_FOLD_MIN_SHORT = 600;
    // 1549：大屏无物理折痕设备（iPad / 平板）短边阈值。>= 此值一律用左右分栏
    // （左屏极简播放常驻 + 右屏电台信息/相似切换）；折叠机内屏 691/763、
    // iPhone Duo 669、普通手机均 < 900，行为不变。依据：pl-fold-split 是给半开
    // 折叠屏「中间有折痕」设计的（上半屏身份、下半屏主体、留 50dvh 缓冲带），
    // 连续屏上那半屏留白会把三页内容挤没，实测 iPad 竖屏 1032x1376 中间约
    // 1000px 全空。CSS 已去掉 orientation 外壳（1540），竖屏挂 vsplit 可正常生效。
    var LARGE_SCREEN_MIN_SHORT = 900;
    var _foldDisabled = false;
    var _isBundle = false, _isSandbox = false, _minShort = DEV_FOLD_MIN_SHORT;
    try {
        var _qs = new URLSearchParams(location.search);
        var _df = _qs.get('pldevfold');
        if (_df === null) { try { _df = localStorage.getItem('pldevfold'); } catch (e) {} }
        if (_df === 'off' || _df === '0') {
            _foldDisabled = true;
            try { localStorage.setItem('pldevfold', 'off'); } catch (e) {}
        } else {
            if (_df === 'on' || _df === '1') { try { localStorage.removeItem('pldevfold'); } catch (e) {} }
            var _p = location.protocol;
            _isBundle = (_p === 'capacitor:' || _p === 'capacitor-file:' || _p === 'file:');
            // 1537：安卓原生壳的 origin 不是 capacitor:// —— Capacitor 的
            // androidScheme 默认是 "https"、hostname 默认 "localhost"
            // （Bridge.CAPACITOR_HTTPS_SCHEME / CapConfig 默认值），即 https://localhost。
            // 只按协议嗅探会让安卓折叠屏永远走不到分栏默认值。这里改用 Capacitor
            // 官方能力判定：原生壳（iOS+Android）一律视作 bundle，不会把本地 http
            // 调试误判成原生。
            try {
                if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function'
                    && window.Capacitor.isNativePlatform()) {
                    _isBundle = true;
                }
            } catch (e) {}
            _isSandbox = /(^|\.)dev\.breezeradio\.com\.cn$/i.test(location.hostname);
            var _fm = _qs.get('plfoldmin');
            if (_fm !== null) {
                var _fmn = parseFloat(_fm);
                if (!isNaN(_fmn) && _fmn >= 0) _minShort = _fmn;
            }
        }
    } catch (e) {}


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
        var hasFav = false;
        try { hasFav = !!(window._favOrderedList && window._favOrderedList().length); } catch (e) {}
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
            if (sc2.key === 'recommend-favorites' && !hasFav) continue;
            if (!seen[sc2.key]) { seen[sc2.key] = true; out.push({ key: sc2.key, i18n: sc2.i18n, fb: sc2.fb }); }
        }
        // 默认切台源=我的收藏：把它放在第一位，避免当前 chip 落在最末。
        out.sort(function (a, b) {
            var rank = { 'recommend-favorites': 0, 'recommend-personal': 1, 'recommend-local-hot': 2, 'recommend-global-hot': 3, 'recommend-playlist': 4, 'recommend-nearby-station': 5 };
            return (rank[a.key] == null ? 99 : rank[a.key]) - (rank[b.key] == null ? 99 : rank[b.key]);
        });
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
        similarError: false, // 1580：请求失败/超时 → 渲染可重试入口，而非「暂无相似电台」
        stepDir: 1,          // 1386: 最近换台方向（1=下一台/-1=上一台，驱动粘性换台动画）
        knobAngle: 0,      // 1400: 旋钮累积角（不取模，保证换台时按方向短弧旋转）
        aiFor: '',           // 1386: AI 简介在途请求守卫
        progFrom: '',        // 1403: 节目区数据源（'epg'/'schedule'/'icy'）
        srcTimer: null,      // 1414: chips 重收集计时器
        icyFor: '',          // 1403: /stream-now 在途守卫
        icyTimer: null,      // 1403: ICY 30s 刷新计时器
        tzTimer: null,       // 2026-11-24: 表盘「电台时区亮线」定时器
        tzZone: '',          // 当前台的 IANA 时区（解析不到为空 → 不显示亮线）
        icyTitle: '',
        seqSig: '',          // 1422: 切台序列指纹（栏目全量数据到货后重对齐旋钮/序列）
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
        try {
            if (localStorage.getItem(MODE_KEY) !== 'pure') return 'standard';
            // 1433：极简模式为 VIP 权益（体验期 trial 同样享有）→ 非 VIP 读取即降级，
            // 本地偏好值保留：会员续费/重新登录后自动恢复，不需要用户再点一次。
            return canUsePure() ? 'pure' : 'standard';
        } catch (e) { return 'standard'; }
    }
    function setMode(mode) {
        var m = (mode === 'pure') ? 'pure' : 'standard';
        // 1433：极简为 VIP 权益，非会员选「极简」→ 弹开通引导并保持原模式
        if (m === 'pure' && !canUsePure()) {
            showVipPrompt(t('vipFeatPureListen', '极简播放页'));
            syncEntries();
            return;
        }
        try { localStorage.setItem(MODE_KEY, m); } catch (e) {}
        syncEntries();
        dispatchMode(m);
        if (m === 'pure') open();
        else if (state.open) requestClose();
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

    // ── 1537：分栏方向入口（我的 → 外观 → 分栏方向）同步 ────────────────
    // 文案与行摘要随当前值更新；四个按钮的高亮态与 localStorage 保持一致。
    var FOLD_AXIS_LABELS = {
        auto: ['自动', 'auto', '按屏幕比例：宽>高 左右 · 高>宽 上下'],
        swap: ['互换', 'swap', '与自动相反：宽>高 上下 · 高>宽 左右'],
        h:    ['总是左右', 'left/right', '不分横竖，一律左播放页 + 右信息页'],
        v:    ['总是上下', 'top/bottom', '不分横竖，一律上播放页 + 下信息页'],
        none: ['单屏', 'single', '不分栏：始终单屏显示']
    };
    function syncFoldAxisEntry() {
        var cur = foldAxis();
        var btns = document.querySelectorAll('[data-foldaxis]');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-foldaxis') === cur;
            btns[i].classList.toggle('pl-mode-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        var lab = FOLD_AXIS_LABELS[cur] || FOLD_AXIS_LABELS.auto;
        var valEl = document.getElementById('mineFoldAxisValue');
        if (valEl) valEl.textContent = window.t ? window.t('foldAxisVal_' + cur, lab[0]) : lab[0];
        var descEl = document.getElementById('mineFoldAxisDesc');
        if (descEl) descEl.textContent = window.t ? window.t('foldAxisDesc_' + cur, lab[2]) : lab[2];
        // 标题与四个按钮文案（首次进入时补；切语言时也靠这里刷新）
        var titleEl = document.getElementById('mineFoldAxisTitle');
        if (titleEl && window.t) titleEl.textContent = window.t('foldAxisTitle', '分栏方向');
        var btnIds = { auto: 'foldAxisAuto', swap: 'foldAxisSwap', h: 'foldAxisH', v: 'foldAxisV', none: 'foldAxisNone' };
        for (var k in btnIds) {
            var b = document.querySelector('[data-foldaxis="' + k + '"]');
            if (b && window.t) b.textContent = window.t(btnIds[k], (FOLD_AXIS_LABELS[k] || [''])[0]);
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
        if (validSrc(k)) return k;
        return srcSections.length ? srcSections[0].key : SRC_DEFAULT;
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
        syncWidgetSources(); // 桌面 widget：切源后把各源列表写入原生存储
    }

    // ====== 桌面 widget 多源切台：JS → 原生 同步 ======
    // widget 的切源行点击后，要在 App 未打开时也能换整套列表，故需把所有源的
    // 精简列表预写进 SharedPreferences。字段与 player-core saveWidgetPlaylist 一致：
    // {uuid,name,url,icon,id,delay,codec,auth}。url 需带 direct:// / tencent:// 前缀时
    // 保留原样（widget 侧 routeUrl 会还原）；这里从卡片对象取 url_resolved || url。
    function _widgetStation(st) {
        if (!st) return null;
        var raw = String(st.url_resolved || st.url || '').trim();
        if (!raw) raw = (typeof window.getAudioUrl === 'function') ? window.getAudioUrl(st) : '';
        if (!raw) return null;
        var hls = /\.m3u8(\?|$)/i.test(raw) || String(st.stream_type || '').toLowerCase() === 'hls';
        var icon = (st.favicon && st.favicon !== 'null') ? st.favicon : (st.icon || '');
        // 收敛（2026-11-20）：小部件切台走原生 RadioService，不经页面渲染。存**本地库 URL**
        // （faviconLocalUrl 同步纯 hash 计算，零网络）而非外网源 st.favicon——原生拿到即命中
        // /icons/<hash>.png 本地库（缓存命中毫秒级、未命中走 /proxy/icon 代理 1s），避免小部件
        // 切台时原生按外网源现下载导致的图标滞后。faviconLocalUrl 算不出（空/非 http/svg）时
        // 回退原始 icon 字段（原生侧仍会走 1643 的"外网优先代理"兜底）。
        try {
            if (icon && window.faviconLocalUrl) {
                var localIcon = window.faviconLocalUrl(icon);
                if (localIcon) icon = localIcon;
            }
        } catch (e) { /* ignore */ }
        return {
            uuid: st.station_uuid || st.id || '',
            name: st.name || '',
            url: raw,
            icon: icon,
            id: String(st.id || st.station_uuid || ''),
            delay: st.delay_ms || -1,
            codec: hls ? 'HLS' : (st.codec || st.stream_type || ''),
            auth: (window.getAuthToken ? window.getAuthToken() : '')
        };
    }

    function syncWidgetSources() {
        try {
            var rp = window.RadioPlayer;
            if (!rp || typeof rp.saveWidgetSources !== 'function') return;
            var out = [];
            var active = getListSource();
            var activeIdx = 0;
            for (var i = 0; i < srcSections.length; i++) {
                var sc = srcSections[i];
                var list = (typeof window._recommendSectionList === 'function')
                    ? window._recommendSectionList(sc.key) : [];
                if (!Array.isArray(list) || !list.length) continue; // 无数据的源不写，避免 widget 切到空源
                var wList = [];
                for (var j = 0; j < list.length; j++) {
                    var ws = _widgetStation(list[j]);
                    if (ws) wList.push(ws);
                }
                if (!wList.length) continue;
                if (sc.key === active) activeIdx = out.length;
                out.push({ key: sc.key, label: t(sc.i18n, sc.fb), list: wList });
            }
            if (!out.length) return;
            rp.saveWidgetSources(JSON.stringify(out), activeIdx);
        } catch (e) {
            console.warn('[pure-listen] syncWidgetSources 失败:', e && e.message);
        }
    }

    // App 启动时消费 widget 上最后一次切的源 key，反向同步极简页列表源。
    // 一次性（原生读完即清），避免每次启动都覆盖用户在 App 内的选择。
    function consumeWidgetSourceOnce() {
        try {
            var rp = window.RadioPlayer;
            if (!rp || typeof rp.consumeWidgetSourceKey !== 'function') return;
            var key = rp.consumeWidgetSourceKey();
            if (!key) return;
            if (validSrc(key)) {
                try { localStorage.setItem(LIST_KEY, key); } catch (e) {}
                syncSrcUI();
            }
        } catch (e) {}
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
                    html += '<button type="button" class="pl-src-btn" data-plsrc="' + sc.key + '" aria-pressed="false"><span class="pl-src-lab">' + lab + '</span></button>';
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
        // 栏目里但不在主 stations 索引的台：必须把完整对象一并交给播放核心，
        // 否则 codec/bitrate 等字段会在 playStationByUrl 入口被截断，圆环音质标随之消失。
        if (typeof window.playStationByUrl === 'function') {
            var url = st.url_resolved || st.url || '';
            if (url) window.playStationByUrl(url, stationName(st), st.favicon || '', st.station_uuid || st.id || '', st);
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
            // 当前台不在本序列（跨栏目/直连台）：下一台=序列里第一个「不同的台」，上一台=最后一个不同的台
            var cu2 = _normUrl(cur);
            if (dir === 1) {
                n = -1;
                for (var a = 0; a < list.length; a++) { if (stationKey(list[a]) !== curKey && _normUrl(list[a]) !== cu2) { n = a; break; } }
            } else {
                n = -1;
                for (var b = list.length - 1; b >= 0; b--) { if (stationKey(list[b]) !== curKey && _normUrl(list[b]) !== cu2) { n = b; break; } }
            }
            if (n < 0) n = 0; // 序列与当前台完全重叠（或无地址可比）→ 停在首位兜底
        } else {
            n = (idx + dir + list.length) % list.length;
            // 邻位是同一台的重复条目 → 跳过一位（连续重复则每次按跳过一位）
            if (list.length > 1 && stationKey(list[n]) === curKey && _normUrl(list[n]) === _normUrl(cur)) n = (n + 1) % list.length;
        }
        playListStation(list[n]);
        // 1400：旋钮随换台转动（整圈=整份列表，一格一台；方向随换台方向）
        state.knobAngle += dir * (360 / Math.max(list.length, 1));
        setKnobAngle(false);
        // 2026-11-28（D 档切台零等待）：切台后把目标台 + 两侧邻台的台标预热进缓存，
        // 下一档左右滑/上下滑切台时图标已在 _BRFavMem/本地盘 → 首帧直出，无「先默认图后跳台标」
        _prefetchNeighbors(list, n);
    }

    /**
     * D 档：切台后预热 ±1 邻台的台标（window._prefetchStationIcons 双通道：
     * 服务端就地生成 + 域根猜测探测）。探测幂等+限并发；列表短（<3）跳过避免探到自身。
     * @param {Array} list  当前序列（activeList()）
     * @param {number} idx  目标台在序列里的下标
     */
    function _prefetchNeighbors(list, idx) {
        // 统一交给 station-renderer 的 _prefetchAdjacentIcons（含目标台自身 + ±1 邻台）
        if (typeof window._prefetchAdjacentIcons === 'function') {
            window._prefetchAdjacentIcons(list, idx);
            return;
        }
        if (!list || list.length < 3 || typeof window._prefetchStationIcons !== 'function') return;
        var n = list.length;
        try { window._prefetchStationIcons(list[idx]); } catch (e) {}
        for (var d = 1; d <= 1; d++) {
            var k1 = (idx + d) % n, k2 = (idx - d + n) % n;
            if (k1 === idx || k2 === idx) continue;   // 列表过短时邻位=自身，跳过
            try { window._prefetchStationIcons(list[k1]); } catch (e) {}
            try { window._prefetchStationIcons(list[k2]); } catch (e) {}
        }
    }
    /**
     * 旋钮转角。
     *
     * ★ 2026-11-24 改为**固定 0°**（不随换台旋转）：
     *   表盘语义已从「台在列表中的位置」改为「电台所在地的时间」，
     *   若刻度带还跟着换台转，12 点方向就不是"0 点"了，时间线失去参照
     *   （用户反馈：「表盘还是随着换台旋转」）。
     *   现在整圈刻度是静态的 24 小时参照，唯一会动的只有琥珀色时间线。
     *   state.knobAngle 仍保留（换台动画其它地方可能用到），只是不再应用到视觉。
     */
    function setKnobAngle(instant) {
        var k = el.knob;
        if (!k) return;
        if (instant) k.style.transition = 'none';
        k.style.transform = 'rotate(0deg)';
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

    // 1449：信息页音质行——「编码 · 码率 · 档位」，诚实口径：
    // 档位词只在「无损编码」或「hq」时出现；320k MP3 这类（码率达 320 但编码有损）不写"无损"。
    function qualityLine(st) {
        if (!st) return '';
        var q = (typeof window.qualityLabel === 'function') ? window.qualityLabel(st) : null;
        if (!q) return '';
        var parts = [];
        var br = parseInt(st.bitrate, 10);
        if (q.lossless) parts.push(q.text);          // FLAC / WAV / ALAC
        else {
            var codecOnly = String(q.text).replace(/\s*\d+$/, '');
            if (codecOnly && codecOnly !== String(br)) parts.push(codecOnly);
        }
        if (br > 0) parts.push(br + ' kbps');
        var tier = (typeof window.qualityTier === 'function') ? window.qualityTier(st) : '';
        if (q.lossless) parts.push(t('pureQualityLossless', '无损'));
        else if (tier === 'hq') parts.push(t('pureQualityHq', '高品质'));
        return parts.join(' · ');
    }

    // 播放对象可能来自旧收藏/直连会话，缺 codec/bitrate；按 UUID/URL 回查完整行后再判档。
    function qualitySourceFor(st) {
        if (!st) return st;
        var qb = (typeof window.qualityBadge === 'function') ? window.qualityBadge(st) : null;
        if (qb) return st;
        var sid = String(st.station_uuid || st.id || st.station_id || '');
        var surl = String(st.url_resolved || st.url || '');
        if (!sid && !surl) return st;
        var pools = [];
        try { pools.push(activeList()); } catch (e) {}
        pools.push(window.stations, window.favorites, window.TOP_DURATION_STATIONS, window.NEARBY_STATIONS);
        for (var pi = 0; pi < pools.length; pi++) {
            var list = pools[pi];
            if (!Array.isArray(list)) continue;
            for (var i = 0; i < list.length; i++) {
                var c = list[i];
                if (!c) continue;
                var cid = String(c.station_uuid || c.id || c.station_id || '');
                var curl = String(c.url_resolved || c.url || '');
                var hit = (sid && cid === sid) || (surl && curl === surl);
                if (hit && typeof window.qualityBadge === 'function' && window.qualityBadge(c)) return c;
            }
        }
        return st;
    }

    // 1459：封面圆环 6 点位的音质结论标（HQ / LL），无档位时整枚消失
    function renderDialQuality(st) {
        if (!el.dialQ) return;
        var src = qualitySourceFor(st);
        var b = (typeof window.qualityBadge === 'function') ? window.qualityBadge(src) : null;
        el.dialQ.textContent = b ? b.text : '';
        el.dialQ.className = 'pl-dial-q' + (b ? ' ' + b.cls : '');
    }

    // 1450：直连台（direct-*）不在 stations 表里 → 额外带上 URL/台名/标签等，
    // 服务端据此「按 URL 反查库内电台」或「用元数据现场构造特征」，让直连台也有 AI 简介与相似推荐。
    function directApiParams(st, uuid) {
        // 2026-12-12：库外内置台（如凤凰卫视资讯台）带真实 station_uuid，
        // 但 stations 表里没有记录。旧版按 'direct-' 前缀过滤，导致这些台请求
        // /stations/similar 时只带 uuid → 服务端无特征可回退 → 恒返回空列表。
        // 统一附带元数据：命中库内台时服务端仍优先用库内特征，多余参数被忽略。
        if (!st) return '';
        var p = '';
        var url = String(st.url_resolved || st.url || '').trim();
        if (url) p += '&station_url=' + encodeURIComponent(url);
        var nm = stationName(st);
        if (nm) p += '&name=' + encodeURIComponent(nm);
        var c = stationCountry(st);
        if (c) p += '&country=' + encodeURIComponent(c);
        var l = stationLang(st);
        if (l) p += '&language=' + encodeURIComponent(l);
        var tg = stationTags(st);
        if (tg) p += '&tags=' + encodeURIComponent(tg);
        return p;
    }

    // 1433：极简模式 = VIP 权益（体验期 trial 也算 VIP 待遇）
    function canUsePure() { return isVipNow(); }

    // 1391（插入①）：VIP 权益判定（AI 简介 / 相似电台推荐）
    function isVipNow() {
        try { return !!(window.Entitlement && typeof window.Entitlement.isVip === 'function' && window.Entitlement.isVip()); }
        catch (e) { return false; }
    }
    var _returnFocus = null;
    function setBackgroundInert(on) {
        var sels = ['#stickyHeader', '.app-container', '#bottomNav', '#bottomPlayerBar'];
        for (var i = 0; i < sels.length; i++) {
            var node = document.querySelector(sels[i]);
            if (!node) continue;
            try { node.inert = !!on; } catch (e) {}
            if (on) node.setAttribute('aria-hidden', 'true');
            else node.removeAttribute('aria-hidden');
        }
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
            srcBtns += '<button type="button" class="pl-src-btn" data-plsrc="' + sc.key + '" aria-pressed="false"><span class="pl-src-lab">' + t(sc.i18n, sc.fb) + '</span></button>';
        }
        root = document.createElement('div');
        root.id = 'pureListenView';
        root.className = 'pl-view';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'plName');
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
                                '<svg class="pl-dial-svg" viewBox="0 0 250 250" aria-hidden="true">'
                                    + '<circle class="pl-dial-ring" cx="125" cy="125" r="121" fill="none"></circle>'
                                    // 2026-11-24：表盘「电台所在地时间」亮线。
                                    // 形态刻意做成**和 12 点指针一样的一根线**（用户要求：
                                    // 不要时针分针、不要表盘感），只是更亮，并按时间转到对应角度。
                                    // 2026-11-28（用户报「中国电台时间不对」）：改 12 小时制一整圈、
                                    // 12 点朝上顺时针 —— 与表盘 12 点刻度/普通钟面同一读法，
                                    // 上午/下午由 12 点内侧的 AM/PM 标区分（24 小时制时 7:24 的
                                    // 亮线落在「4 点」位置，看着就是时间错了）。
                                    // 半径 87~103：落在台标(70)与旋钮(105+)之间的空隙，紧贴刻度环内侧。
                                    + '<g class="pl-tz" id="plTz" hidden>'
                                        // 位置对齐「12 点那根线」所在的刻度带：半径 100~121（viewBox 单位），
                                        // 与 12 点指针(107~121)同一圈，但更长（往内多伸 7 单位）以便一眼找到。
                                        // 刻度带已冻结不转，所以这条亮线不会和换台动作混淆。
                                        + '<line class="pl-tz-halo" x1="125" y1="25" x2="125" y2="4"></line>'
                                        + '<line class="pl-tz-line" x1="125" y1="25" x2="125" y2="4"></line>'
                                    + '</g>'
                                    + '<g class="pl-knob" id="plKnob">' + knobInner + '</g></svg>' +
                                '<div class="pl-art-wrap" id="plArtWrap"><img class="pl-art" id="plArt" alt=""></div>' +
                                // 1459：圆环右上角的音质结论标（HQ / LL；无档位不显示）
                                '<span class="pl-dial-q" id="plDialQ"></span>' +
                                // 2026-11-28：表盘 12 点刻度内侧的 AM/PM（电台所在地当地时间的
                                // 上/下午，与亮线同源同刻刷新；无时区信息时整枚消失）
                                '<span class="pl-dial-ampm" id="plDialAmpm" aria-hidden="true"></span>' +
                            '</div>' +
                            '<div class="pl-name" id="plName"></div>' +
                            // 字幕（VIP 会员权益）：台名下方一行 CC 开关 + 字幕正文；
                            // 只对英语台显示，非会员点击引导开通 VIP。
                            '<div class="pl-subbox" id="plSubbox" hidden>' +
                                '<button type="button" class="pl-cc" id="plCcBtn" aria-pressed="false" aria-label="' + t('subtitle', '字幕') + '">CC</button>' +
                                '<div class="pl-subtext" id="plSubtext" aria-live="polite">' +
                                    // 原文在上、译文在下（2026-11-24 用户指定）；各限 1 行 → 合计 2 行
                                    '<div class="pl-sub-orig" id="plSubOrig"></div>' +
                                    '<div class="pl-sub-trans" id="plSubTrans"></div>' +
                                '</div>' +
                            '</div>' +
                            // 1465：节目/曲目信息移出封面页（用户指定这不是封面该承担的信息）——见信息页 #plInfoQ 之后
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
                                        // 1592：与「我的 → 定时关闭」统一为 15/30/45/60（原 30/60/90）。
                                        // 两处档位不一致会让同一功能在不同入口给出不同选择，用户来回切换会困惑。
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="15"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="30"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="45"></button>' +
                                        '<button type="button" class="pl-sleep-opt" data-plsleep="60"></button>' +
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
                                '</button>' +
                            '</div>' +
                        '</div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-info">' +
                        '<div class="pl-panel-title" id="plInfoTitle"></div>' +
                        '<div class="pl-info-card">' +
                            '<div class="pl-info-name" id="plInfoName"></div>' +
                            // 1449：台名下方一行音质小字（编码 · 码率 · 档位；无数据整行不显示）
                            '<div class="pl-info-q" id="plInfoQ"></div>' +
                            // 1465：封面页搬来的「现在播放 / 当前曲目」
                            '<div class="pl-progs" id="plProgs" style="display:none"></div>' +
                            '<div class="pl-info-ai" id="plInfoAIBox"><span class="pl-info-ai-lab" id="plInfoAILabel"></span><span class="pl-info-ai-text" id="plInfoAI"></span></div>' +
                            // 1449：信息页分享按钮（复刻原浮动播放页 spp-action：图标在上、文字在下）——放在 AI 简介文字正下方
                            '<div class="pl-info-share">' +
                                '<button type="button" class="pl-share" id="plShareBtn">' +
                                    '<svg class="pl-share-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>' +
                                    '<span class="pl-share-lab" id="plShareLab"></span>' +
                                '</button>' +
                            '</div>' +
                        '</div>' +
                    '</section>' +
                    '<section class="pl-panel pl-panel-similar">' +
                        '<div class="pl-panel-title" id="plSimTitle"></div>' +
                        '<div class="pl-sim-grid" id="plSimList"></div>' +
                        '<div class="pl-sim-reason" id="plSimReason"></div>' +
                    '</section>' +
                '</div>' +
                // 1467：翻页点常驻三页，落在页脚（提示语上方）这一更次要的位置
                // 1498：三个点左右两端各一枚箭头，鼠标/触屏点箭头即可换页（三页循环，与滑动一致）
                '<div class="pl-dots" id="plDots">' +
                    '<button type="button" class="pl-dot-arrow" id="plDotPrev" aria-label="' + t('purePrevPage', '上一页') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
                    '<span class="pl-dot pl-dot-on"></span><span class="pl-dot"></span><span class="pl-dot"></span>' +
                    '<button type="button" class="pl-dot-arrow" id="plDotNext" aria-label="' + t('pureNextPage', '下一页') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
                '</div>' +
                '<button type="button" class="pl-close" id="plCloseBtn" aria-label="' + t('pureBack', '返回') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>' + t('pureBack', '返回') + '</span></button>' +
            '</div>';
        document.body.appendChild(root);

        // ── 开发期/沙箱默认开关（G3 实验辅助 · 不是设备识别）──────────────────
        // 环境：Capacitor 本地 bundle（capacitor:// / capacitor-file:// / file://）
        //       或沙箱 dev.breezeradio.com.cn → 默认开启两套实验分栏；
        //       生产 PWA、本地 http 探针 → 默认关闭。
        // 否决条件：视口短边 < DEV_FOLD_MIN_SHORT 时不默认打开，避免把明显放不下
        //       两半内容的小视口劈开。这不是「大屏 / 折叠屏识别」：iOS WKWebView 无
        //       posture / viewport-segments API，P1 真机探针未执行，阈值来自 Playwright
        //       探针假设视口（390×844 普通手机对照 vs 720/780×844 双屏假设），属估算，
        //       待 P1 校准。视口够大 ≠ 该分栏（180° 全展开是大屏态，按口径不该分栏），
        //       默认打开仍只由环境决定，尺寸仅是必要非充分条件。
        // 优先级：显式 URL 参数 > localStorage > 环境默认；默认值不写 localStorage，
        //       避免把实验状态持久污染到其它环境。
        // ?pldevfold=off（或 localStorage.pldevfold=off）持久关闭；?pldevfold=on 恢复。
        // ?plfoldmin=<px> 覆盖否决阈值，0 = 不设门槛（横屏矮屏默认打开时用得上）。
        // ── 开发期/沙箱分栏默认开关（G3 实验辅助 · 不是设备识别）────────────────
        // 口径（2026-11-13 用户拍板）：横屏展开 → 左右分两屏；竖屏半开 → 上下分两屏。
        //   · 横屏 landscape → 默认启用 1510 左右分栏 pl-fold-vsplit；
        //   · 竖屏 portrait  → 默认启用 1509 上下分栏 pl-fold-split；
        //   · 外屏（短边 < 600，如 466×678）→ 一律单栏；
        //   · 两个 class 互斥，同一时刻只挂一个；显式参数仍可覆盖。
        // 环境：Capacitor 原生壳（iOS + Android）或沙箱 dev.breezeradio.com.cn
        //       才可能默认开启；生产 PWA、本地 http 探针默认关闭。
        // 尺寸护栏只作否决条件：短边 < DEV_FOLD_MIN_SHORT 时不默认打开；视口够大
        //       不认定为折叠屏（180° 全展开是大屏态，按口径不该分栏）。真机阈值
        //       待探针校准。
        // 优先级：显式 URL 参数 > localStorage > 环境默认；环境默认不写 localStorage。
        // ?pldevfold=off（或 localStorage.pldevfold=off）持久关闭；?pldevfold=on 恢复。
        // ?plfoldmin=<px> 覆盖否决阈值，0 = 不设门槛。
        // 方向重算：折叠/展开时 App 窗口会在不同视口间切换（Duo 实测 951×669 ↔ 466×678）；
        //       只在启动时算一次会残留错误状态，故 resize / orientationchange 防抖重算。
        // 1570：DEV_FOLD_MIN_SHORT / LARGE_SCREEN_MIN_SHORT / _foldDisabled /
        // _isBundle / _isSandbox / _minShort 已上移到 IIFE 顶层（见 vsplitOn 之后），
        // 供「主界面折叠双栏」控制器在页面加载时判定环境与尺寸。此处直接用闭包变量。

        // 显式参数：URL > localStorage；返回 null 表示未显式指定。
        function foldExplicit(name) {
            var v = null;
            try { v = new URLSearchParams(location.search).get(name); } catch (e) {}
            if (v === null || v === '') { try { v = localStorage.getItem(name); } catch (e) {} }
            return (v === null || v === '') ? null : String(v);
        }
        function foldIsLandscape() {
            // 1537：改用视口宽高比，不再用 matchMedia('(orientation: …)')。
            // 折叠屏（尤其近方形内屏）上，orientation 媒体查询可能滞后于
            // 视口尺寸更新，且个别 WebView 实现按传感器方向而非视口比例回报，
            // 与用户肉眼判断不一致。宽高比直接取自 innerWidth/innerHeight，
            // 永远与当前实际排版一致。
            return window.innerWidth > window.innerHeight;
        }

        // ── 1537：分栏方向（用户可设）─────────────────────────────────
        // 定义已上移到 IIFE 顶层（见 vsplitOn 之后），此处只保留调用。
        //   auto  自动：宽>高 → 左右；高>宽 → 上下（历史口径）
        //   swap  互换：宽>高 → 上下；高>宽 → 左右
        //   h     总是左右分栏（不区分横竖）
        //   v     总是上下分栏（不区分横竖）

        // 环境默认按方向二选一（2026-11-13 用户拍板）：
        //   横屏 landscape → 左右分栏 plvfold（pl-fold-vsplit）；
        //   竖屏 portrait  → 上下分栏 plfold（pl-fold-split）。
        // 两个 class 互斥，同一时刻只挂一个。
        // 1537：用户设置（foldAxis）优先于此处的方向规则。
        function foldEnvDefault(name) {
            if (_foldDisabled) return null;
            if (foldAxis() === 'none') return null;   // 单屏档：任何环境默认都不分栏
            // 1574：可分栏几何下，形态由 splitDirection() 一处决定，两套分栏严格互斥：
            //   h（左右方向）→ 极简页不自带分栏：点箭头进主界面左右双栏；不点箭头
            //     时是全屏单页三页循环。这样既不会「左半封面+右半信息」（1573 的
            //     困惑来源），也不会与主界面双栏叠成三层。
            //   v（上下方向）→ 主界面双栏不启用，极简页挂 pl-fold-split（上下分栏：
            //     上半屏身份 + 下半屏主体）。这就是用户要的「另一个方向上下分屏」。
            // 注：可分栏几何下 applyFoldMode 会按方向统一裁决（含显式 ?plfold /
            //   ?plvfold 调试参数），本函数只负责给出「环境默认」的返回值。
            //   真机折痕校准改用 --br-split-hinge（左右）与 --pl-hinge（上下）。
            if (splitGeometryOk()) {
                if (mainSplitOn() || splitDirection() === 'h') return null;
                // 上下分栏对全体用户开放（1569 的「分栏仅 VIP」只适用于左右分栏：
                // 那套的右半屏是信息/相似，非 VIP 会空半屏；上下分栏的下半屏是
                // 封面页控制区，本来就有内容）。VIP 差异仍由 setPane 内容层门控，
                // 非 VIP 停在封面页，信息/相似两页不可达。
                return name === 'plfold' ? '0.5' : null;
            }
            // 几何不够分栏（窄屏手机 / 矮横屏）：保留 1549 以来的历史规则、一字不动。
            // 1569（用户口径）：分栏形态只服务 VIP——非 VIP 的极简页固定在单屏封面，
            // 信息/相似两页不可达，右/下半屏没有内容，挂 pl-fold-* 只会得到空半屏。
            if (!isVipNow()) return null;
            if (!(_isBundle || _isSandbox)) return null;
            var axis = foldAxis();
            if (axis === 'h') return name === 'plvfold' ? '0.5' : null;  // 总是左右
            if (axis === 'v') return name === 'plfold' ? '0.5' : null;   // 总是上下
            // 1549：auto 档下，大屏无折痕设备不分横竖一律左右分栏；
            // swap 档是用户显式「互换」语义，保持原方向规则，不被这里覆盖。
            if (axis === 'auto'
                && Math.min(window.innerWidth, window.innerHeight) >= LARGE_SCREEN_MIN_SHORT) {
                return name === 'plvfold' ? '0.5' : null;
            }
            var landscape = foldIsLandscape();
            if (axis === 'swap') landscape = !landscape;                 // 互换
            if (name === 'plvfold' && !landscape) return null;   // 左右分栏只在横屏
            if (name === 'plfold' && landscape) return null;    // 上下分栏只在竖屏
            if (Math.min(window.innerWidth, window.innerHeight) < _minShort) return null;
            return '0.5';
        }
        function applyFoldMode() {
            var html = document.documentElement;
            // 1611：单屏档——先把两套分栏类清掉再返回
            if (foldAxis() === 'none') {
                html.classList.remove('pl-fold-split', 'pl-fold-vsplit');
                html.style.removeProperty('--pl-fold-y');
                html.style.removeProperty('--pl-fold-x');
                return;
            }
            // 1570：主界面双栏下，极简页只占右栏、内部是单页三页循环；
            // 若再挂 pl-fold-*，右栏会被二次劈成「左半封面 + 右半信息」——错位。
            // 1574：把互斥扩到「整个 h 方向」——用户要「左右分屏限定在一个屏幕
            // 方向」，所以横屏下极简页一律不自带分栏（含显式 ?plvfold 实验参数），
            // 要么是全屏单页三页循环，要么是主界面左右双栏的右栏。
            // 两套布局互斥：直接把分栏类与折痕变量清空后返回。
            if (mainSplitOn() || (splitGeometryOk() && splitDirection() === 'h')) {
                html.classList.remove('pl-fold-split', 'pl-fold-vsplit');
                html.style.removeProperty('--pl-fold-y');
                html.style.removeProperty('--pl-fold-x');
                return;
            }
            var defs = [
                { name: 'plfold',  cls: 'pl-fold-split',  cssVar: '--pl-fold-y' },
                { name: 'plvfold', cls: 'pl-fold-vsplit', cssVar: '--pl-fold-x' }
            ];
            var axisNow = foldAxis();
            var landNow = foldIsLandscape();
            for (var i = 0; i < defs.length; i++) {
                var d = defs[i];
                var explicit = foldExplicit(d.name);
                // 1537：显式实验参数（?plvfold= / ?plfold= / localStorage 同名键）保持
                // **历史语义——只在对应方向生效**。
                // 为什么必须单独拦：本次把 CSS 的 @media (orientation: …) 外壳去掉了
                // （改由 JS 全权决定挂哪个类），若这里不校验方向，竖屏下传
                // ?plvfold=0.5 就会真的左右分栏 —— 那是对实验参数行为的意外改变。
                // 用户想要的「不分横竖强制方向」走 brFoldAxis（h/v 档），
                // 与实验参数是两条独立通道，互不混用。
                // 注：方向判定用原始宽高比，不套 swap 反转 —— swap 是「用户设置」的
                // 概念，不该影响显式参数的语义。
                if (explicit !== null) {
                    var dirOk = (d.name === 'plvfold') ? landNow : !landNow;
                    if (!dirOk && explicit !== 'off' && explicit !== '0') {
                        html.classList.remove(d.cls);
                        html.style.removeProperty(d.cssVar);
                        continue;
                    }
                }
                var val = (explicit === null) ? foldEnvDefault(d.name) : explicit;
                var isDefault = (explicit === null);
                var off = (val === null || val === 'off' || val === '0' || parseFloat(val) === 0);
                if (off) {
                    html.classList.remove(d.cls);
                    html.style.removeProperty(d.cssVar);
                    if (explicit !== null) { try { localStorage.removeItem(d.name); } catch (e) {} }
                } else {
                    var f = parseFloat(val);
                    if (!isNaN(f) && f > 0 && f < 1) {
                        html.classList.add(d.cls);
                        html.style.setProperty(d.cssVar, String(f));
                        if (!isDefault) { try { localStorage.setItem(d.name, String(f)); } catch (e) {} }
                    }
                }
            }
            // 两类必须互斥（axis 切档/方向变化时可能同时被判定为满足）
            if (html.classList.contains('pl-fold-split') && html.classList.contains('pl-fold-vsplit')) {
                if (axisNow === 'h') html.classList.remove('pl-fold-split');
                else html.classList.remove('pl-fold-vsplit');
            }
        }
        applyFoldMode();
        _applyFoldMode = applyFoldMode;   // 供顶层 setFoldAxis 触发重算
        // 方向 / 视口变化时重算（WKWebView 转屏会连发 resize，防抖 120ms）
        var _foldRecalcTimer = null;
        // 上一次的分栏状态：在 applyFoldMode() 之后立即取初值（不能留 null 懒初始化，
        // 否则「首次 resize 正好是转屏」时会被当成首次而跳过干预，右屏就空白了）。
        var _wasVsplit = vsplitOn();
        function scheduleFoldRecalc() {
            if (_foldRecalcTimer) clearTimeout(_foldRecalcTimer);
            _foldRecalcTimer = setTimeout(function () {
                _foldRecalcTimer = null;
                applyFoldMode();
                // 1532：分栏状态跃变时必须**重跑一次 setPane**，且进入/退出都要做。
                // 原因：分栏下 setPane 会给封面页额外挂 pl-pane-on
                //   （`i === state.pane || (vs && i === 0)`，左屏常驻）；
                //   退出分栏（横屏分栏 → 展开竖屏 / 外屏横屏）时若不重跑，
                //   封面那份 pl-pane-on 不会被摘掉，于是「封面 + 当前页」两页同时
                //   opacity:1 → 整屏内容重叠（实测重叠面积 = 整个视口）。
                // 重跑是安全的：vs=true 时 pane=0 会被归一到 1（与打开口径一致）、
                //   pane=1/2 保持；vs=false 时 state.pane 原样保留、只挂那一页。
                var nowV = vsplitOn();
                if (nowV !== _wasVsplit) {
                    _wasVsplit = nowV;
                    try {
                        setPane(state.pane, true);
                        renderStaticLabels();
                    } catch (e) { /* 面板尚未建好时安全跳过 */ }
                }
            }, 120);
        }
        window.addEventListener('resize', scheduleFoldRecalc, { passive: true });
        window.addEventListener('orientationchange', scheduleFoldRecalc, { passive: true });

        root.setAttribute('aria-hidden', 'true');
        try { root.inert = true; } catch (e) {}

        el.bg = $('plBg'); el.art = $('plArt'); el.name = $('plName');
        el.dialQ = $('plDialQ');
        el.ampm = $('plDialAmpm');   // 2026-11-28: 表盘 12 点内侧的 AM/PM
        el.hero = $('plHero'); el.progs = $('plProgs'); el.knob = $('plKnob');
        el.tz = $('plTz');   // 2026-11-24: 表盘时区亮线
        el.prev = $('plPrevBtn'); el.next = $('plNextBtn');
        el.favBtn = $('plFavBtn'); el.sleepBtn = $('plSleepBtn'); el.sleepLab = $('plSleepLab'); el.sleepMenu = $('plSleepMenu');
        el.playBtn = $('plPlayBtn'); el.dots = $('plDots');
        el.track = $('plTrack');
        el.infoName = $('plInfoName');
        el.infoAI = $('plInfoAI');
        el.infoAILabel = $('plInfoAILabel');
        el.infoBox = $('plInfoAIBox');
        el.shareBtn = $('plShareBtn');
        el.infoQ = $('plInfoQ');
        el.simList = $('plSimList'); el.simReason = $('plSimReason');

        el.playBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            togglePlayOptimistic();
        });
        el.closeBtn = $('plCloseBtn');
        el.closeBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            // 1571：右栏内嵌态的 × = 关闭双栏、恢复单栏。
            // 1575：上下分栏（旋转迁移后的全屏 modal）同样是「分栏」，
            // 由 requestClose() 统一清意图 + 关页，避免残留意图在下次转屏复活。
            requestClose();
        });
        // 🔴 无图标/图标加载失败 → 直接落 APP 图标（与 _stationIconResolve 终态一致）
        // 2026-11-28：data: monogram 加载失败不再回 APP 图标（monogram 是本地生成的 SVG，
        // 失败意味着 WebView 不支持 SVG dataURL，此时整站 monogram 都不可用，交给各入口自行回落）
        el.art.addEventListener('error', function () {
            if (el.art && el.art.getAttribute('src') && !/^data:/.test(el.art.getAttribute('src')) && el.art.getAttribute('src') !== 'app-icon.png') el.art.src = 'app-icon.png';
        });
        el.prev.addEventListener('click', function (e) { e.stopPropagation(); stepStation(-1); });
        el.next.addEventListener('click', function (e) { e.stopPropagation(); stepStation(1); });
        // 1498：页脚指示点左右箭头——鼠标友好换页（封面→信息→相似 三页循环）
        el.dotPrev = $('plDotPrev'); el.dotNext = $('plDotNext');
        if (el.dotPrev) el.dotPrev.addEventListener('click', function (e) { e.stopPropagation(); setPane(state.pane - 1); });
        if (el.dotNext) el.dotNext.addEventListener('click', function (e) { e.stopPropagation(); setPane(state.pane + 1); });
        // 1448：信息页分享（复用 station-share.js 的分享链：短链 + AI 简介 + 复制到剪贴板）
        if (el.shareBtn) el.shareBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (typeof window.shareCurrentStation === 'function') window.shareCurrentStation(currentStation());
        });
        // 1419：收藏星（下一台下方）——点按 收藏/取消 当前台（复用收藏页同一套 入库/云同步/栏目刷新 通道）
        el.favBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var st = currentStation();
            if (!st) return;
            if (typeof window._toggleStationFavorite === 'function') window._toggleStationFavorite(st, '');
            refreshStar();
        });
        // 定时关闭（上一台下方）——点按展开时长菜单，档位与标准模式一致（15/30/45/60）
        el.sleepBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            setSleepMenu(!el.sleepMenu.classList.contains('pl-open'));
        });
        Array.prototype.forEach.call(el.sleepMenu.querySelectorAll('.pl-sleep-opt'), function (ob) {
            ob.addEventListener('click', function (e) {
                e.stopPropagation();
                applySleepChoice(parseInt(ob.getAttribute('data-plsleep'), 10) || 0);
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
            if (e.key === 'Escape') requestClose();
            else if (e.key === 'Tab') {
                var focusable = Array.prototype.slice.call(root.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(function (node) {
                    if (!node || node.closest('[inert]')) return false;
                    var r = node.getBoundingClientRect();
                    return r.width > 1 && r.height > 1;
                });
                if (!focusable.length) return;
                var first = focusable[0], last = focusable[focusable.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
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
            // 1570/1571：极简页的手势必须自成一体，不能漏给 document 级 gesture-handler。
            // 后者（gesture-handler.js:401-403，绑在 document 冒泡阶段）会把任何左右滑
            // 解释成「主页/探索/我的 切页」、把下拉解释成「下拉刷新」。全屏模态时被
            // .pl-open 挡住不易察觉，但主界面双栏下右栏是常驻内嵌区——右栏翻一页会连带
            // 左栏跳一页，必须隔离。stopPropagation 只影响冒泡，不影响本页 preventDefault。
            try { e.stopPropagation(); } catch (e0) {}
            var tg = e.target;
            var inList = tg && tg.closest ? !!tg.closest('.pl-sim-grid') : false;
            var inInfo = tg && tg.closest ? !!tg.closest('.pl-info-card') : false; // 1405
            var topZone = e.touches[0].clientY < TOP_EXIT_ZONE; // 1406
            // 1775：起手落在左右边缘 50px（与原生排除区 MainActivity.excludeSystemGestureEdges 同宽）→
            // 系统回退手势被交还给 WebView，向内滑动 = 回退语义
            var w = window.innerWidth;
            var edgeBack = e.touches[0].clientX < 50 || e.touches[0].clientX > w - 50;
            state.touch = {
                x0: e.touches[0].clientX, y0: e.touches[0].clientY, t0: Date.now(),
                axis: null, inList: inList, inInfo: inInfo, topZone: topZone, baseX: 0, edgeBack: edgeBack
            };
        }, opts);

        root.addEventListener('touchmove', function (e) {
            var tc = state.touch;
            if (!tc || !state.open) return;
            try { e.stopPropagation(); } catch (e0) {}   // 见 touchstart 处的说明
            var dx = e.touches[0].clientX - tc.x0;
            var dy = e.touches[0].clientY - tc.y0;
            if (!tc.axis) {
                if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return;
                tc.axis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
                if (tc.axis === 'h') { var a0 = el.panels[state.pane]; if (a0) a0.style.transition = 'none'; }
            }
            if (tc.axis === 'h') {
                e.preventDefault();
                // 1510：竖屏左右分栏下半屏面板不做 3D 跟手倾角，避免右屏整块翻转错位
                var act = vsplitOn() ? null : el.panels[state.pane];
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
                // 1571：内嵌右栏没有「退出」语义（要退出请点右上角 ×），此手势整段跳过，
                // 否则会拉出淡出再被 close() 的 embed guard 拦回，闪一下又弹回原样。
                if (tc.topZone && dy > 0 && !_embed) {
                    e.preventDefault();
                    var ey = dy * 0.55 / (1 + Math.abs(dy) / 420);
                    root.style.transition = 'none';
                    root.style.transform = 'translate3d(0,' + ey + 'px,0)';
                    root.style.opacity = String(Math.max(0.3, 1 - dy / 560));
                    return;
                }
                // 1405：上下滑换台仅封面页有效，信息/相似页竖滑不动
                // 1510：竖屏左右分栏下左屏恒为封面，左屏起手的竖滑仍应换台
                if (state.pane !== 0 && !vsplitOn()) return;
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
            try { e.stopPropagation(); } catch (e0) {}   // 见 touchstart 处的说明
            var dx = (e.changedTouches[0] ? e.changedTouches[0].clientX : tc.x0) - tc.x0;
            var dy = (e.changedTouches[0] ? e.changedTouches[0].clientY : tc.y0) - tc.y0;
            if (!tc.axis) {
                var ap = el.panels[state.pane];
                if (ap) { ap.style.transition = ''; ap.style.transform = ''; ap.style.opacity = ''; }
                // 1399：取消整页轻点播控——空白处点按不再播放/暂停，仅播放/暂停按钮响应点击
                return;
            }
            if (tc.axis === 'h') {
                // 1775：边缘起手 + 向内横向滑动 = 系统回退手势（原生把两侧 50px 排除区交给
                // WebView；但部分 ROM 同时还会把这次手势当系统返回处理 → 见 edgeBackToHome
                // 里的时间戳，handleBackButton 会吞掉同一次手势的重复返回，避免退出 App）。
                // 语义 = 回主页。从中部起的左右滑翻页不变。
                var inward = (tc.x0 < 50 && dx > 0) || (tc.x0 > window.innerWidth - 50 && dx < 0);
                if (tc.edgeBack && inward && Math.abs(dx) >= SWIPE_THRESHOLD) {
                    edgeBackToHome();
                    resetPanelsInline();
                    state.touch = null;
                    return;
                }
                if (dx > SWIPE_THRESHOLD) {
                    setPane(state.pane - 1); // 1405：右滑 = 回翻上一页（三页循环），退出改由右上角 × 承担
                } else if (dx < -SWIPE_THRESHOLD) {
                    setPane((state.pane + 1) % PANE_COUNT); // 左滑 = 翻下一页（封面→信息→相似，循环）
                } else {
                    setPane(state.pane); // 回弹
                }
            } else if (tc.axis === 'v' && !tc.inList && !(vsplitOn() && tc.inInfo)) {
                // 1406：顶区下滑松手——过阈值退出（拉出+淡出后 close），未过则弹性回位
                // 1571：内嵌右栏不响应此手势（退出统一走右上角 ×）。
                if (tc.topZone && !_embed) {
                    var doExit = dy >= EXIT_RELEASE;
                    if (doExit) {
                        root.style.transition = 'transform 200ms ease-in, opacity 200ms ease-in';
                        root.style.transform = 'translate3d(0,140px,0)';
                        root.style.opacity = '0';
                        setTimeout(function () {
                            requestClose();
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
                // 1510：竖屏左右分栏下左屏恒为封面（可换台）；右屏内部滚动由 inList/inInfo 提前排除
                if (state.pane === 0 || vsplitOn()) {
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
        root.addEventListener('touchcancel', function (e) {
            try { e.stopPropagation(); } catch (e0) {}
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
        // 1569（用户口径）：非 VIP 只能停留在封面页（pane 0）——「电台信息(1)/相似电台(2)」为 VIP 内容页。
        // 拦截放在这里而不是各手势/圆点入口：左右滑、箭头、圆点全部经此，一处生效。
        if (!isVipNow()) {
            var _want = ((n % PANE_COUNT) + PANE_COUNT) % PANE_COUNT;
            if (_want !== 0) {
                // 跟手翻面在 touchmove 里写的内联 transform 必须清掉，否则会卡在倾斜态
                resetPanelsInline();
                showVipPrompt(t('vipFeatPurePages', '电台信息与相似电台'));
                return;
            }
        }
        var from = state.pane;
        var vs = vsplitOn();
        if (vs) {
            // 左右分栏：左屏恒为封面(0)，右屏只在 1(简介)/2(相似) 间循环。
            // 手势与箭头仍按三页取模调用，这里把落到 0 的结果并回右屏两页循环，
            // 因此无需改动任何手势代码；setPane(0,true)（打开/换台重置）也安全。
            var _t;
            if (instant) _t = (n === 2) ? 2 : 1;      // 重置一律回「电台简介」
            else if (n === from) _t = from;            // 未过阈值 → 回弹
            else _t = (from === 1) ? 2 : 1;           // 两页循环：任一方向切到另一页
            _t = ((_t % PANE_COUNT) + PANE_COUNT) % PANE_COUNT;
            state.pane = (_t === 0) ? 1 : _t;
            instant = true;                            // 半屏面板禁用 3D 翻面（会错位）
        } else {
            state.pane = ((n % PANE_COUNT) + PANE_COUNT) % PANE_COUNT;
        }
        // 1533：以下两种视口禁用 3D 翻页，改为瞬时切页（任何时刻只有一页可见）。
        // 用户要求（2026-11-13）：「外屏横放，不用分屏，也不要有页面重叠。」
        //  ① 矮横屏（外屏横放 678×466 / 常规手机横屏 844×390）：视口只有 466/390px 高，
        //     翻页动画期间「旧页翻出 + 新页翻入」两页同时可见，且带
        //     rotateY(±24deg)/translateX(±15%)/scale —— 实测新页右沿一度到 x=707
        //     （视口宽 678），观感就是「页面内容重叠」。
        //  ② 上下分栏（pl-fold-split，展开竖屏）：两页整屏 rect 在动画中相交
        //     （实测 +150ms 时 page0 与 page1 都是满屏矩形且 op 0.32/0.68），
        //     且分栏下每页本身就分上下半屏承载内容，翻页叠影会让「上半屏/下半屏」
        //     的对应关系瞬间错乱。左右分栏（pl-fold-vsplit）原本就已强制 instant。
        var shortLandscape = false;
        try {
            shortLandscape = window.matchMedia
                ? window.matchMedia('(orientation: landscape) and (max-height: 500px)').matches
                : (window.innerWidth > window.innerHeight && window.innerHeight <= 500);
        } catch (e2) {
            shortLandscape = window.innerWidth > window.innerHeight && window.innerHeight <= 500;
        }
        // vsplit 分支内已把 instant 置 true；这里补齐 split 与矮横屏两种情况。
        if (shortLandscape || document.documentElement.classList.contains('pl-fold-split')) {
            instant = true;
        }
        // 车机模式（2026-11-28）：车机 WebView 对 3D 翻面兼容差 + 远处阅读，一律瞬时切页
        if (carModeOn()) instant = true;
        var ps = panelEls();
        var syncA11y = function () {
            for (var ai = 0; ai < ps.length; ai++) {
                var on = ai === state.pane || (vs && ai === 0); // 左屏常驻且必须可交互
                ps[ai].setAttribute('aria-hidden', on ? 'false' : 'true');
                if (on) ps[ai].removeAttribute('inert'); else ps[ai].setAttribute('inert', '');
            }
        };
        var dots = el.dots ? el.dots.querySelectorAll('.pl-dot') : [];
        for (var k = 0; k < dots.length; k++) dots[k].classList.toggle('pl-dot-on', k === state.pane);
        if (instant || from === state.pane) {
            resetPanelsInline();
            for (var i = 0; i < ps.length; i++) {
                ps[i].style.transition = 'none';
                clearFlipClasses(ps[i]);
                ps[i].classList.toggle('pl-pane-on', i === state.pane || (vs && i === 0));
            }
            if (el.track) { void el.track.offsetWidth; }
            for (var j = 0; j < ps.length; j++) ps[j].style.transition = '';
            syncA11y();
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
        syncA11y();
        setPane._t = setTimeout(function () {
            // 1533：必须清理**全部**面板的翻页类，不能只清 outP。
            // 快速连滑时上一次的定时器会被 clearTimeout 取消，上一次的 outP
            // 就永远留着 pl-flip-leave-*（实测连滑 3 次后 panel1 残留 leave-l）。
            // 虽然 leave-* 自带 opacity:0 不至于显形，但样式表里 flip 类排在
            // .pl-pane-on 之后（同权重、后到者胜），残留类会让该页日后被
            // 重新激活时仍算 opacity:0 —— 表现为「切到某页是空白」。
            for (var _ci = 0; _ci < ps.length; _ci++) clearFlipClasses(ps[_ci]);
            setPane._t = null;
        }, 500);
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
            if (el.infoQ) el.infoQ.textContent = '';
            if (el.dialQ) { el.dialQ.textContent = ''; el.dialQ.className = 'pl-dial-q'; }
            stopTzTimer(); state.tzZone = '';   // 无台：亮线一并隐藏
            if (el.tz) el.tz.setAttribute('hidden', '');
            if (el.ampm) el.ampm.textContent = '';
            if (el.shareBtn) el.shareBtn.style.display = 'none';
            return;
        }
        el.art.style.display = '';
        if (el.shareBtn) el.shareBtn.style.display = '';
        var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(st) : null;
        var src = (res && res.src) ? res.src : 'app-icon.png';
        el.art.src = src;
        // 1410：大图标打 bgkey，进入「页面卡片图标落定」同步链（_faviconLoadOk 首帧落定 + _favBgApplyToKey 后台升级）
        try {
            var artBk = window._favBgKeyOf ? window._favBgKeyOf(st) : '';
            if (artBk) el.art.setAttribute('data-fav-bgkey', artBk);
        } catch (e) {}
        // 2026-11-28（B 档出图率）：monogram 台打 data-fav-mono（台名），图标全败时
        // _faviconLoadError → _favFinalFallback 优先出 monogram 而非直接 APP 图标
        try {
            var artMn = stationName(st);
            if (res && res.kind === 'mono') el.art.setAttribute('data-fav-mono', artMn);
        } catch (e) {}
        el.name.textContent = stationName(st);
        // 2026-11-28：monogram（首字+渐变 SVG dataURL）同样可当背景图——无图台不再是纯黑底
        // （dataURL 进 CSS url() 合法；WebView 不支持 data: SVG 时 art 的 error 兜底会处理）
        if (res && res.kind !== 'app') el.bg.style.backgroundImage = 'url("' + src + '")';
        else el.bg.style.backgroundImage = '';
        el.infoName.textContent = stationName(st);
        renderDialQuality(st); // 1459：圆环右上角 HQ / LL
        startTzClock(st);      // 2026-11-24：表盘亮线指向该台所在地的当前时刻
        if (el.infoQ) el.infoQ.textContent = qualityLine(st); // 1449：编码 · 码率 · 档位
        // 1386：信息页补齐字段（省州/延迟/语速/内容类型/点击播放计数），节目名走 EPG 异步
        if (el.progs) { el.progs.innerHTML = ''; el.progs.style.display = 'none'; }
        state.progFrom = ''; stopIcyTimer(); // 1403：换台重置节目区数据源
        renderAIBlock(st); // 1409：数据表格已移除，信息页只留台名 + AI 简介
        loadProgs(st);
        loadSimilar(st);
    }

    // ---------- 2026-11-24：表盘「电台所在地时间」亮线 ----------
    /**
     * 单时区国家 → IANA 时区。多时区国家（US/CA/AU/BR/MX/RU）另走 TZ_BY_STATE。
     * 中国(CN)、印度(IN) 虽幅员广但全国统一时区，直接单映射。
     */
    var TZ_BY_CC = {
        FR:'Europe/Paris', DE:'Europe/Berlin', IT:'Europe/Rome', GB:'Europe/London',
        IE:'Europe/Dublin', BE:'Europe/Brussels', NL:'Europe/Amsterdam', LU:'Europe/Luxembourg',
        CH:'Europe/Zurich', AT:'Europe/Vienna', ES:'Europe/Madrid', PT:'Europe/Lisbon',
        SE:'Europe/Stockholm', NO:'Europe/Oslo', DK:'Europe/Copenhagen', FI:'Europe/Helsinki',
        IS:'Atlantic/Reykjavik', PL:'Europe/Warsaw', CZ:'Europe/Prague', SK:'Europe/Bratislava',
        HU:'Europe/Budapest', RO:'Europe/Bucharest', BG:'Europe/Sofia', GR:'Europe/Athens',
        HR:'Europe/Zagreb', RS:'Europe/Belgrade', SI:'Europe/Ljubljana', EE:'Europe/Tallinn',
        LV:'Europe/Riga', LT:'Europe/Vilnius', UA:'Europe/Kyiv', BY:'Europe/Minsk',
        RU:'Europe/Moscow', TR:'Europe/Istanbul', CY:'Asia/Nicosia', MT:'Europe/Malta',
        CN:'Asia/Shanghai', HK:'Asia/Hong_Kong', MO:'Asia/Macau', TW:'Asia/Taipei',
        JP:'Asia/Tokyo', KR:'Asia/Seoul', KP:'Asia/Pyongyang', MN:'Asia/Ulaanbaatar',
        IN:'Asia/Kolkata', PK:'Asia/Karachi', BD:'Asia/Dhaka', LK:'Asia/Colombo',
        NP:'Asia/Kathmandu', TH:'Asia/Bangkok', VN:'Asia/Ho_Chi_Minh', LA:'Asia/Vientiane',
        KH:'Asia/Phnom_Penh', MM:'Asia/Yangon', MY:'Asia/Kuala_Lumpur', SG:'Asia/Singapore',
        ID:'Asia/Jakarta', PH:'Asia/Manila', BN:'Asia/Brunei', AE:'Asia/Dubai',
        SA:'Asia/Riyadh', QA:'Asia/Qatar', KW:'Asia/Kuwait', BH:'Asia/Bahrain',
        OM:'Asia/Muscat', JO:'Asia/Amman', LB:'Asia/Beirut', IL:'Asia/Jerusalem',
        IQ:'Asia/Baghdad', IR:'Asia/Tehran', AF:'Asia/Kabul', KZ:'Asia/Almaty',
        UZ:'Asia/Tashkent', AZ:'Asia/Baku', GE:'Asia/Tbilisi', AM:'Asia/Yerevan',
        EG:'Africa/Cairo', ZA:'Africa/Johannesburg', NG:'Africa/Lagos', KE:'Africa/Nairobi',
        AL:'Europe/Tirane', SY:'Asia/Damascus', YE:'Asia/Aden', TJ:'Asia/Dushanbe',
        RE:'Indian/Reunion',
        ET:'Africa/Addis_Ababa', GH:'Africa/Accra', TZ:'Africa/Dar_es_Salaam',
        UG:'Africa/Kampala', MA:'Africa/Casablanca', TN:'Africa/Tunis', DZ:'Africa/Algiers',
        SN:'Africa/Dakar', CI:'Africa/Abidjan', CM:'Africa/Douala', ZW:'Africa/Harare',
        MZ:'Africa/Maputo', AO:'Africa/Luanda', MU:'Indian/Mauritius',
        US:'America/New_York', CA:'America/Toronto', MX:'America/Mexico_City',
        BR:'America/Sao_Paulo', AR:'America/Argentina/Buenos_Aires', CL:'America/Santiago',
        CO:'America/Bogota', PE:'America/Lima', VE:'America/Caracas', EC:'America/Guayaquil',
        UY:'America/Montevideo', BO:'America/La_Paz', PY:'America/Asuncion',
        CU:'America/Havana', DO:'America/Santo_Domingo', GT:'America/Guatemala',
        CR:'America/Costa_Rica', PA:'America/Panama', AU:'Australia/Sydney',
        NZ:'Pacific/Auckland', FJ:'Pacific/Fiji'
    };

    /**
     * 多时区国家：按 state 里的州/省/城市关键字细化。
     * 命中不了就用该国的「默认时区」（= 人口最多那个），比不显示更有用。
     */
    var TZ_BY_STATE = {
        US: [
            [/los angeles|california|san francisco|san diego|seattle|washington|portland|oregon|las vegas|nevada|phoenix|arizona/i, 'America/Los_Angeles'],
            [/denver|colorado|salt lake|utah|albuquerque|new mexico/i, 'America/Denver'],
            [/chicago|illinois|texas|houston|dallas|austin|minneapolis|minnesota|kansas|missouri|nashville|tennessee|alabama|louisiana|new orleans|oklahoma|wisconsin|iowa/i, 'America/Chicago'],
            [/anchorage|alaska/i, 'America/Anchorage'],
            [/honolulu|hawaii/i, 'Pacific/Honolulu']
        ],
        CA: [
            [/british columbia|vancouver|victoria|alberta|calgary|edmonton/i, 'America/Edmonton'],
            [/ontario|toronto|ottawa|quebec|montreal/i, 'America/Toronto'],
            [/manitoba|winnipeg|saskatchewan|regina/i, 'America/Winnipeg'],
            [/nova scotia|halifax|new brunswick/i, 'America/Halifax']
        ],
        AU: [
            [/queensland|brisbane|gold coast/i, 'Australia/Brisbane'],
            [/western australia|perth|wa$/i, 'Australia/Perth'],
            [/south australia|adelaide/i, 'Australia/Adelaide'],
            [/northern territory|darwin/i, 'Australia/Darwin'],
            [/tasmania|hobart/i, 'Australia/Hobart']
        ],
        BR: [
            [/amazonas|manaus/i, 'America/Manaus'],
            [/bahia|salvador|recife|fortaleza|nordeste/i, 'America/Bahia']
        ],
        MX: [
            [/tijuana|baja california norte|mexicali/i, 'America/Tijuana'],
            [/sonora|hermosillo/i, 'America/Hermosillo'],
            [/chihuahua|juarez/i, 'America/Chihuahua']
        ],
        RU: [
            [/yekaterinburg|novosibirsk|krasnoyarsk|irkutsk|vladivostok/i, 'Asia/Novosibirsk']
        ]
    };

    /** 解析电台时区：countrycode + state 关键字 → IANA 时区；解析不到返回 '' */
    function tzOfStation(st) {
        if (!st) return '';
        var cc = String(st.countrycode || '').toUpperCase().trim();
        var region = String(st.state || '');
        var rules = TZ_BY_STATE[cc];
        if (rules) {
            for (var i = 0; i < rules.length; i++) {
                if (rules[i][0].test(region)) return rules[i][1];
            }
        }
        return TZ_BY_CC[cc] || '';
    }

    /** 取目标时区的当前「时:分」；时区非法返回 null（不抛错） */
    function tzClock(tz) {
        try {
            var parts = new Intl.DateTimeFormat('en-GB', {
                timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false
            }).formatToParts(new Date());
            var h = 0, m = 0;
            for (var i = 0; i < parts.length; i++) {
                if (parts[i].type === 'hour') h = parseInt(parts[i].value, 10) || 0;
                if (parts[i].type === 'minute') m = parseInt(parts[i].value, 10) || 0;
            }
            h = h % 24;
            return { h: h, m: m, text: (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m };
        } catch (e) {
            return null;
        }
    }

    /**
     * 画亮线：12 小时整圈、12 点朝上、顺时针（2026-11-28 从 24 小时制改回）。
     * 角度 = ((小时 % 12) + 分钟/60) / 12 × 360 —— 与普通钟面同一读法：
     * 7:24 的线指向「7 点」位置，而不是 24 小时制的「4 点」位置。
     * 上午/下午由 12 点内侧的 AM/PM 标区分（表盘没有数字，光靠角度分不出）。
     */
    function renderTzHand() {
        if (!el.tz) return;
        var tz = state.tzZone;
        var now = tz ? tzClock(tz) : null;
        if (!now) {
            el.tz.setAttribute('hidden', '');
            if (el.ampm) el.ampm.textContent = '';
            return;
        }
        var h12 = now.h % 12;
        var deg = ((h12 + now.m / 60) / 12) * 360;
        el.tz.removeAttribute('hidden');
        el.tz.setAttribute('transform', 'rotate(' + deg.toFixed(2) + ' 125 125)');
        el.tz.setAttribute('data-clock', now.text);
        // 2026-11-28：12 小时表盘 + AM/PM = 一眼读出「电台那边几点、上午还是下午」
        if (el.ampm) el.ampm.textContent = now.h < 12 ? 'AM' : 'PM';
    }

    function stopTzTimer() {
        if (state.tzTimer) { clearInterval(state.tzTimer); state.tzTimer = null; }
    }

    /** 换台/开页时重算时区并起定时器（30 秒一步，足够准且几乎不耗电） */
    function startTzClock(st) {
        stopTzTimer();
        state.tzZone = tzOfStation(st);
        renderTzHand();
        if (!state.tzZone) return;
        state.tzTimer = setInterval(renderTzHand, 30000);
    }

    // ---------- 1434：节目单（EPG 节目列表 + /schedule 兜底链）已按用户要求移除，节目区只保留「现在播放」（ICY 流元数据，30s 刷新） ----------
    function loadProgs(st) {
        maybeIcy();
    }
    // ---------- 1434（原 1403）：「现在播放」——ICY 流元数据，极简页节目区唯一数据源 ----------
    function stopIcyTimer() {
        if (state.icyTimer) { clearInterval(state.icyTimer); state.icyTimer = null; }
    }
    function maybeIcy() {
        if (!state.open) return;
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
        // 1580：缓存未命中时先出「加载中…」，避免信息页空白
        if (stationKey(currentStation()) === uuid) {
            el.infoAILabel.textContent = t('pureInfoAI', 'AI 简介');
            el.infoAI.textContent = t('pureInfoAILoading', '加载中…');
        }
        state.aiFor = uuid + ':' + lang;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 30000) : null;
        fetch(apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + lang + directApiParams(st, uuid),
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
                // 1580：接受服务端 fallback 兜底文案（不再静默丢弃），但不缓存到 _plAI
                // （fallback 是模板拼装、质量不如真实 AI 生成，显示总比空白好）
                if (/，来自.+电台，标签:/.test(text)) {
                    if (stationKey(currentStation()) === uuid) applyAI(uuid, text);
                    return;
                }
                if (/,\s*a\s.*\sradio station from .*\. Tags:/i.test(text)) {
                    if (stationKey(currentStation()) === uuid) applyAI(uuid, text);
                    return;
                }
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
                // 1580：加载失败时清除「加载中…」提示，给出兜底说明
                if (stationKey(currentStation()) === uuid) {
                    el.infoAILabel.textContent = t('pureInfoAI', 'AI 简介');
                    el.infoAI.textContent = t('pureAIError', '简介加载失败');
                }
            });
    }
    function applyAI(uuid, text) {
        if (stationKey(currentStation()) !== uuid) return;
        el.infoAI.textContent = text;
        if (el.infoBox) el.infoBox.classList.remove('pl-ai-open');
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
        // 1582：原 1576 的 html.br-hinge-playing（铰链播放微光镜像）已随铰链变色
        //      设计一并移除——分栏死区改为与页面同色，不再有微光层需要驱动。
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

    // ---------- 定时关闭（1592：状态统一托管在 sleep-timer.js） ----------
    // 本文件不再自持 sleepEnd / sleepMins / 定时器：只负责渲染按钮与菜单，
    // 以及把点击转成 SleepTimer 的调用。这样标准模式与极简模式共享同一份状态，
    // 且都享受原生兜底（熄屏后由常驻音频服务真正停播）。
    function fmtSleep(sec) {
        sec = Math.max(0, Math.round(sec));
        var m = Math.floor(sec / 60), r = sec % 60;
        return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
    }
    function closeSleepMenu() { if (el.sleepMenu) el.sleepMenu.classList.remove('pl-open'); }
    function setSleepMenu(openFlag) { if (el.sleepMenu) el.sleepMenu.classList.toggle('pl-open', !!openFlag); }
    function renderSleepBtn() {
        if (!el.sleepBtn) return;
        var st = window.SleepTimer;
        var left = st ? st.remainingMs() : 0;
        var active = left > 0;
        el.sleepBtn.classList.toggle('pl-on', active);
        // 1468：定时/收藏不再常显文字说明；这里只留「倒计时」这一状态数字
        if (el.sleepLab) el.sleepLab.textContent = active ? fmtSleep(left / 1000) : '';
        // 回显当前所选档位（总时长 ÷ 60000）
        var curMins = active && st && st.totalMs() ? Math.round(st.totalMs() / 60000) : 0;
        var opts = el.sleepMenu ? el.sleepMenu.children : [];
        for (var i = 0; i < opts.length; i++) {
            var m = parseInt(opts[i].getAttribute('data-plsleep'), 10) || 0;
            opts[i].classList.toggle('pl-sleep-cur', active && m > 0 && m === curMins);
        }
    }
    function applySleepChoice(mins) {
        var st = window.SleepTimer;
        if (!st) return;
        if (mins > 0) st.setMinutes(mins);
        else st.cancel();
        renderSleepBtn();
    }
    // 订阅统一状态：每秒刷新按钮（页面关闭时订阅仍在，靠 renderSleepBtn 内部判空容错）
    if (window.SleepTimer) window.SleepTimer.onChange(function () { try { renderSleepBtn(); } catch (e) {} });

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
        // 1680：ExoPlayer（APK 原生播放）路径下 #audioPlayer 根本不发事件，
        // 播放态权威源是隐藏 #playIcon 的 class（1407 注释）。之前只有 300ms
        // 轮询 + 开页初值两处对齐 pl-is-playing，「播放中图标不旋转」靠轮询回正
        // 最多 300ms，且页面已开时的形态迁移（setSplitShape/applyMainSplit）
        // 完全绕过了初值写入——用户观感即「有一定概率不转」。
        // 直接挂 MutationObserver 到 playIcon 的 class：状态翻转即同帧对齐，
        // 不依赖轮询节拍；与 Web 路径的 audio 事件监听并行，互不干扰（幂等）。
        var _plIcon = $('playIcon');
        if (_plIcon && window.MutationObserver && !_plIcon._plObserver) {
            _plIcon._plObserver = new MutationObserver(function () { sync(); });
            _plIcon._plObserver.observe(_plIcon, { attributes: true, attributeFilter: ['class'] });
        }
    }
    // ---------- 换台动画：表盘+台名粘性换台（方向随最近换台方向，~380ms 一次） ----------
    function animateHero() {
        if (!el.hero) return;
        // 1441：动画方向与滑动手感对齐（自然滚动感）：上滑（上一台）新台从下方升起、下滑（下一台）新台从顶部落下
        var cls = state.stepDir === -1 ? 'pl-sticky-next' : 'pl-sticky-prev';
        el.hero.classList.remove('pl-sticky-next', 'pl-sticky-prev');
        void el.hero.offsetWidth; // 强制回流重启动画
        el.hero.classList.add(cls);
        if (animateHero._t) clearTimeout(animateHero._t);
        animateHero._t = setTimeout(function () { el.hero.classList.remove('pl-sticky-next', 'pl-sticky-prev'); }, 700);
    }

    function renderStaticLabels() {
        // 1587：操作提示语整块移除（用户口径「去掉操作提示文字」）。
        // 原此处按 _embed / vsplit / 普通三态写入 #plHint，节点与 el.hint 已一并删除。
        // 手势均有等价控件兜住：翻页=左右箭头+三点，换台=上一台/下一台，退出=左上「返回」。
        var infoTitle = $('plInfoTitle');
        if (infoTitle) infoTitle.textContent = t('pureInfoTitle', '电台信息');
        var shareLab = $('plShareLab');
        if (shareLab) shareLab.textContent = t('sppShare', '分享');
        if (el.shareBtn) el.shareBtn.setAttribute('aria-label', t('sppShare', '分享'));
        if (el.infoQ) el.infoQ.textContent = qualityLine(currentStation()); // 1449：切语言时档位词跟随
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
            if (meta) {
                var srcLab = srcBtns[i].querySelector('.pl-src-lab');
                if (srcLab) srcLab.textContent = t(meta.i18n, meta.fb);
                else srcBtns[i].textContent = t(meta.i18n, meta.fb);
            }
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
        // 1580：修复「关闭再打开后相似页永久停在加载中」。
        // 旧写法在函数开头无条件 state.similarDone = false，而缓存命中分支直接
        // renderSimilar(); return —— 既没把 similarDone 恢复为 true，也不再发请求，
        // 渲染器的 loading 判定便永远为真（实测连续三轮：首轮 12 张卡，之后 0 张卡
        // +「Loading…」，similar 请求累计始终 1）。
        // 口径：非 VIP / 无 uuid / 缓存命中 = 已有结论，一律 similarDone=true；
        // 只有真正要发请求时才置 false 进 loading。
        // 1391（插入①）：相似电台推荐为 VIP 权益——非 VIP 不发请求，直接出权益锁
        if (!isVipNow()) {
            state.similar = [];
            state.similarDone = true;
            state.similarError = false;
            renderSimilar();
            return;
        }
        if (state.similarFor === uuid && state.similar.length) {
            state.similarDone = true;
            state.similarError = false;
            renderSimilar();
            return;
        }
        state.similarDone = false;
        state.similarError = false;
        state.similarFor = uuid;
        if (!uuid) { state.similarDone = true; renderSimilar(); return; }
        renderSimilar(); // 先出「加载中」
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
        fetch(apiBase + '/stations/similar?station_uuid=' + encodeURIComponent(uuid) + '&limit=12' + directApiParams(st, uuid),
            { mode: 'cors', signal: ctl ? ctl.signal : undefined })
            .then(function (r) {
                if (timer) clearTimeout(timer);
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (data) {
                if (state.similarFor !== uuid) return;
                // 1478：恢复 12 个上限（用户口径：相似电台固定 12，不做展开）
                state.similar = (data && Array.isArray(data.data)) ? data.data.slice(0, 12) : [];
                state.similarDone = true;
                state.similarError = false;
                renderSimilar();
            })
            .catch(function () {
                if (timer) clearTimeout(timer);
                // 1580：失败/8s 超时不再伪装成「暂无相似电台」，给可重试入口
                if (state.similarFor === uuid) {
                    state.similarDone = true;
                    state.similarError = true;
                    renderSimilar();
                }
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
        } else if (state.similarError && !state.similar.length) {
            // 1580：请求失败/超时 → 给可重试入口，而非伪装成「暂无相似电台」
            html = '<div class="pl-sim-empty pl-sim-retry">' +
                '<span>' + t('pureSimilarRetry', '加载失败，点击重试') + '</span>' +
            '</div>';
        } else if (!state.similar.length) {
            var directSt = st && String(stationKey(st)).indexOf('direct-') === 0;
            html = '<div class="pl-sim-empty">' + (directSt ? t('pureSimEmptyDirect', '直连电台暂无相似推荐，切到栏目里的台试试') : t('pureSimilarEmpty', '暂无相似电台')) + '</div>';
        } else {
            // 1411：近重复过滤（同名/词集包含的近似条目只留一条，避免并排出现两张几乎一样的卡片）
            var _seenExact = {}, _seenSets = [];
            var _total = 0;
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
                _total++;
                var res = (typeof window._stationIconResolve === 'function') ? window._stationIconResolve(s) : null;
                var src = (res && res.src) ? res.src : 'app-icon.png';
                // 1422：卡片去掉国旗/国家名一行（用户记录），只留台名
                // 1559：内容层对齐主页方卡 —— 补 meta（延迟圆点 + 音质签），
                //   但**不加国旗/国家名**（1422 明确要求去掉）。
                //   圆点钉左下、音质签钉右下，与主页 .recommend-card 同一套做法。
                var _dms = s.delay_ms || 0;
                var _dcls = (typeof window.delayClass === 'function') ? window.delayClass(_dms) : 'delay-unknown';
                var _qtag = (typeof window.qualityTagHtml === 'function') ? window.qualityTagHtml(s) : '';
                // 2026-12-08：相似电台卡补播放热度。统一走 brHeat（生成列 heat），
                // 与首页方卡同口径：只出格式化数字，火焰档位保留在列表页。
                var _hv = (typeof window.brHeat === 'function') ? window.brHeat(s) : (parseInt(s.clickcount, 10) || 0);
                var _heatHtml = '';
                if (_hv > 0 && typeof formatClicks === 'function') {
                    var _hn = formatClicks(_hv);
                    if (_hn) {
                        var _ht = (window.t ? window.t('clicks') : '点击量') + ': ' + _hv;
                        _heatHtml = '<span class="pl-sim-heat" title="' + escapeHtml(_ht) + '">' + escapeHtml(_hn) + '</span>';
                    }
                }
                html += '<div class="pl-sim-card" data-sim-idx="' + i + '">' +
                    '<span class="pl-sim-box"><img class="pl-sim-art" src="' + src + '" alt="" loading="lazy" onerror="this.onerror=null;this.src=&quot;app-icon.png&quot;"></span>' +
                    '<span class="pl-sim-name">' + escapeHtml(stationName(s)) + '</span>' +
                    '<span class="pl-sim-meta">' +
                        _heatHtml +
                        '<span class="pl-sim-dot ' + _dcls + '" title="' + (window.t ? window.t('delayLabel', '延迟') : '延迟') + ': ' + (_dms > 0 ? _dms + 'ms' : '--') + '">●</span>' +
                        _qtag +
                    '</span>' +
                '</div>';
            }
        }
        el.simList.innerHTML = html;
        // 1580：重试入口点击 → 强制清缓存重新加载
        var retryEl = el.simList.querySelector('.pl-sim-retry');
        if (retryEl) {
            retryEl.style.cursor = 'pointer';
            retryEl.onclick = function () {
                state.similarFor = '';
                state.similar = [];
                state.similarDone = false;
                state.similarError = false;
                loadSimilar(currentStation());
            };
        }
        // 1386：底部显示筛选理由（当前台与相似台的共同特征，首个命中优先）
        el.simReason.textContent = (state.similar.length && st)
            ? t('pureSimReason', '筛选理由') + '：' + simReasonText(st, state.similar)
            : '';
    }
    function simReasonText(cur, sims) {
        var out = [];
        var langNames = { chinese: '中文', english: 'English', japanese: '日本語', korean: '한국어', french: 'Français', german: 'Deutsch', spanish: 'Español', portuguese: 'Português', italian: 'Italiano', russian: 'Русский' };
        var countryNames = {};
        try { countryNames = (typeof window.t === 'function' && window.t('countryNames')) || {}; } catch (e) {}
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
                out.push(t('pureSimRLang', '语言相同') + '：' + (langNames[curLang] || stationLang(cur)));
            }
            var sCC = String(s.countrycode || '').trim().toUpperCase();
            if (out.length < 2 && curCC && sCC === curCC) {
                out.push(t('pureSimRCC', '同国家') + '：' + (countryNames[curCC] || curCC));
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
            // 1391（插入①）：VIP 状态变化（开通/到期）→ 即时刷新 AI 简介块与相似门控
            var vip = isVipNow();
            if (state.lastVip !== null && vip !== state.lastVip) {
                // 1433：VIP 到期/退出登录 → 极简页静默回落到标准界面（不提示、不打断播放）
                if (!vip) {
                    if (_embed) {
                        // 1570：内嵌右栏不能关（它就是主界面的一半）→ 改为归一到封面页，
                        // 并清掉已加载的 VIP 内容，避免「到期后仍停在信息/相似页」。
                        try { setPane(0, true); } catch (e) {}
                        state.aiFor = '';
                        state.similar = [];
                        try { renderStation(); } catch (e) {}
                        try { syncEntries(); } catch (e) {}
                    } else {
                        try { requestClose(); } catch (e) {}
                        try { syncEntries(); } catch (e) {}
                    }
                }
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
    // 1570：embed=true = 「主界面折叠双栏」右栏内嵌形态。与全屏 modal 的差别只有四点：
    //   ① 不 inert 背景（左栏主界面必须可交互）；
    //   ② 不锁 body 滚动（左栏列表要能滚）；
    //   ③ 不抢焦点（否则用户一点左栏就被拽回右栏播放键）；
    //   ④ aria-modal 去掉、role 改 region（不是弹窗，是常驻栏）。
    // 其余初始化（面板、切台源、轮询、收藏星、定时钮）完全共用，避免两套状态。
    // 1575：× 的语义在「分栏意图」下恒为「关闭分栏」，不管是内嵌右栏（h 方向）
    // 还是全屏上下分栏（v 方向）；只有普通全屏极简页才读作「退出」。
    function syncSplitCloseLabel() {
        try {
            if (el.closeBtn) {
                var label = _mainSplitActive ? t('pureExitSplit', '关闭双栏') : t('pureBack', '返回');
                el.closeBtn.setAttribute('aria-label', label);
                var span = el.closeBtn.querySelector('span');
                if (span) span.textContent = _mainSplitActive ? t('pureExitSplit', '关闭双栏') : t('pureBack', '返回');
            }
        } catch (e) {}
    }
    function applyEmbedMode(on) {
        _embed = !!on;
        if (!root) return;
        if (on) {
            root.classList.add('pl-embed');
            root.removeAttribute('aria-modal');
            root.setAttribute('role', 'region');
            root.setAttribute('aria-label', t('pureTitle', '极简播放'));
            // 1571：内嵌态的 × 语义是「关掉右栏、恢复单栏」（不是退出页面），
            // 文案与无障碍标签都要跟着改，否则读屏会播「退出」。
            try { syncSplitCloseLabel(); } catch (e) {}
            try { document.body.classList.add('pl-embed-open'); } catch (e) {}
        } else {
            root.classList.remove('pl-embed');
            root.setAttribute('role', 'dialog');
            root.setAttribute('aria-modal', 'true');
            root.removeAttribute('aria-label');
            try { syncSplitCloseLabel(); } catch (e) {}
            try { document.body.classList.remove('pl-embed-open'); } catch (e) {}
        }
        try { renderStaticLabels(); } catch (e) {}   // 提示语随形态切换
    }

    function openCore(embed) {
        if (state.open) {
            if (!!embed !== _embed) applyEmbedMode(embed);
            // 1680：页面已开（含分栏迁移 setSplitShape 复用分支、openCore(true) 走
            // applyEmbedMode 的分支）时按当前播放态重对齐一次 pl-is-playing。
            // 该类的唯一初始写入在首次开页的 2085 行；分栏迁移/形态切换都跳过了它，
            // 若期间播放态翻转（如 1675 迷你栏点台标起播只同步 mini 条、playIcon 类
            // 未变），root 上的 stale 类会让旋转动画「有时不转」。幂等：class
            // toggle 到相同值无副作用。
            try { renderPlayState(!currentPlayingNow()); } catch (e) {}
            return;
        }
        // 1569（用户口径）：呼出不再设 VIP 闸门——非 VIP 也能打开极简播放页看封面；
        // 「电台信息 / 相似电台」两页由 setPane 的内容层门控拦截（showVipPrompt）。
        ensureDom();
        // 1569：每次开页重算分栏类——VIP 状态可能已在后台变化（到期/开通）。
        // 1570：内嵌形态下 applyFoldMode 会因 br-main-split 清空 pl-fold-*，
        // 保证右栏内部是单页三页循环、不会被再劈成两半。
        try { if (_applyFoldMode) _applyFoldMode(); } catch (e) {}
        if (embed) applyEmbedMode(true);
        bindAudioSync();
        state.open = true;
        if (!embed) {
            try { _returnFocus = document.activeElement; } catch (e) {}
            setBackgroundInert(true);
            try { document.body.classList.add('pl-open'); } catch (e) {}
        }
        root.removeAttribute('aria-hidden');
        try { root.inert = false; } catch (e) {}
        state.pane = 0;
        state.knobAngle = 0; setKnobAngle(true); // 1400：旋钮随开页归零（无过渡）
        state.lastPaused = null;
        state.lastVip = isVipNow();
        state.aiFor = '';
        setPane(0, true);
        root.classList.add('pl-active');
        renderStation();
        renderStaticLabels();
        syncEntries();
        try { syncFoldAxisEntry(); } catch (e) {}   // 1537：分栏方向入口高亮/文案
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
        if (!embed) setTimeout(function () { try { el.playBtn.focus({ preventScroll: true }); } catch (e) {} }, 30);
    }
    function open() {
        // 1575：分栏意图存续期间，任何「打开极简页」的入口（登录页模式选择 /
        // 极简模式点台自动弹页 / API 调用）都维持当前分栏形态，不能用普通
        // 全屏 openCore(false) 把刚迁移好的形态覆盖掉。
        if (_mainSplitActive) { try { applyMainSplit(); } catch (e) {} return; }
        openCore(false);
    }

    // ── 1575：形态迁移（旋转直接切换，不经过满屏）──────────────────────
    // 把**已经打开**的播放页在「内嵌右栏」(h) 与「全屏 modal」(v) 之间互换，
    // 全程不调 close()：state.open / state.pane / 当前台 / 播放钮 / 轮询 / 收藏星
    // 全部原样保留，用户不会看到主界面闪一下再重新开页。
    // openCore(embed) 在 state.open 时只做 applyEmbedMode()，会漏掉 modal 的
    // inert / body.pl-open / 焦点副作用，这里补齐；反向则解除，否则左栏被 inert
    // 锁死、body 滚动也被锁住。
    function setSplitShape(embed) {
        if (!state.open) { openCore(!!embed); syncSplitCloseLabel(); return; }
        if (!!embed === _embed) { syncSplitCloseLabel(); return; }
        // 顶部下滑退出动画可能留下 transform/opacity，迁移前清干净
        try {
            if (root) {
                root.style.transition = 'none';
                root.style.transform = '';
                root.style.opacity = '';
            }
        } catch (e) {}
        if (embed) {
            setBackgroundInert(false);
            try { document.body.classList.remove('pl-open'); } catch (e) {}
            applyEmbedMode(true);
        } else {
            applyEmbedMode(false);
            try { _returnFocus = document.activeElement; } catch (e) {}
            setBackgroundInert(true);
            try { document.body.classList.add('pl-open'); } catch (e) {}
        }
        syncSplitCloseLabel();
        try { renderStaticLabels(); } catch (e) {}
    }
    // 1575：所有「关闭」入口都走这里。分栏意图下必须先清意图再关页，
    // 否则用户点过 × 之后转个屏，残留意图又会把分栏自动拉起来。
    // 1775：边缘回退 = 回主页（用户 2026-11-28 指定：左右两缘向内滑都回主页，
    // 而不是关闭极简页停在别的 tab，更不是触发系统退出 App）。
    // 分栏形态没有「退出」语义（1571），边缘回退按 × 的语义处理 = 关闭分栏。
    function edgeBackToHome() {
        // 1775b：部分 ROM（OPPO/ColorOS 实测）即使设了 setSystemGestureExclusionRects，
        // 同一次边缘手势仍会被系统当「返回」再走一遍 onBackPressed → handleBackButton。
        // 这里打时间戳，gesture-handler 的 handleBackButton 见到 1s 内的返回直接忽略，
        // 既不会把主页再按一次「双击退出」，也不会真退出 App。
        try { window.__brLastEdgeBack = Date.now(); } catch (e) {}
        if (_mainSplitActive || _embed) { exitMainSplit(); return; }
        var curPage = (typeof window.getCurrentPage === 'function') ? window.getCurrentPage() : 'home';
        close();   // 关极简页 → 露出底下的主页
        if (curPage !== 'home') {
            if (typeof window.switchPage === 'function') {
                try { window.switchPage('home'); } catch (e) {}
            }
        } else if (typeof window.getCurrentCategory === 'function' &&
                   typeof window.switchCategory === 'function' &&
                   window.getCurrentCategory() && window.getCurrentCategory() !== 'recommend') {
            try { window.switchCategory('recommend'); } catch (e) {}   // 主页子视图（收藏/历史）→ 回推荐
        }
    }

    function requestClose() {
        if (_mainSplitActive || _embed) { exitMainSplit(); return; }
        close();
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
        // 1570：内嵌态（主界面右栏）不是弹窗，任何「关闭」入口（× / 左滑 / 顶部下滑 /
        // Esc / 权益变化）都不应把右栏收掉——收起由控制器 applyMainSplit() 统一负责。
        if (_embed) return;
        if (!state.open) return;
        state.open = false;
        root.classList.remove('pl-active');
        root.setAttribute('aria-hidden', 'true');
        try { root.inert = true; } catch (e) {}
        setBackgroundInert(false);
        try { document.body.classList.remove('pl-open'); } catch (e) {}
        stopPolling();
        stopSrcRefresh();
        stopIcyTimer();
        stopTzTimer();   // 2026-11-24：关页不再走秒，省电
        closeSleepMenu();
        state.progFrom = '';
        state.icyFor = '';
        try {
            if (_returnFocus && _returnFocus.focus && document.contains(_returnFocus)) _returnFocus.focus({ preventScroll: true });
        } catch (e) {}
        _returnFocus = null;
    }
    // 1570：内嵌形态专用收起——先摘 .pl-embed（解除 close() 的 guard）再走标准关闭，
    // 并把左栏的 aria-hidden / inert 一并复原（内嵌态本来就没设，保险起见清一次）。
    function closeEmbed() {
        if (!_embed && !state.open) return;
        applyEmbedMode(false);
        if (state.open) close();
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
        if (modeBtn) { setMode(modeBtn.getAttribute('data-plmode') === 'pure' ? 'pure' : 'standard'); return; }
        // 车机模式开关（我的 → 收听模式 卡片，2026-11-28）。toggleCarMode/refreshCarMode 在
        // mine-page.js 闭包里，pure-listen 够不着；这里只调本闭包的 setCarMode，
        // 它派发 br-car-mode-changed 让「我的」页刷新按钮文案。
        var carBtn = tg.closest('#mineCarModeBtn');
        if (carBtn) { setCarMode(!_carOn); return; }
        // 1537：分栏方向切换（我的 → 外观）。放在此处与其它入口统一委托，
        // 因为「我的」页卡片可能被重新渲染。
        var axisBtn = tg.closest('[data-foldaxis]');
        if (axisBtn) {
            if (window.PureListen && typeof window.PureListen.setFoldAxis === 'function') {
                window.PureListen.setFoldAxis(axisBtn.getAttribute('data-foldaxis'));
            }
            syncFoldAxisEntry();
        }
    }, true);

    // 1433：权益变化（登录/开通/到期/退出）→ 同步入口高亮；打开态失效则静默回落
    window.addEventListener('br:entitlement-changed', function (e) {
        var vip = !!(e && e.detail && e.detail.vip);
        if (!vip && state.open) { try { requestClose(); } catch (err) {} }
        try { syncEntries(); } catch (err2) {}
    });

    // 语言切换后重刷纯收听页文案
    function onLangChanged() {
        if (!state.open) { try { syncFoldAxisEntry(); } catch (e) {} return; }
        renderStaticLabels();
        renderStation();
        try { syncFoldAxisEntry(); } catch (e) {}   // 1537：分栏方向文案跟随语言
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
        isOpen: function () { return state.open; },
        // ── 1570/1572：主界面折叠双栏（左栏主界面 + 右栏极简页）──────────────
        // 1572 起改为按需触发：初始单栏，点迷你播放栏右端箭头才进双栏。
        isMainSplit: function () { return mainSplitOn(); },
        canMainSplit: function () { return canMainSplit(); },
        // 1574：'h'=左右方向（主界面双栏）/ 'v'=上下方向（极简页上下分栏）
        getSplitDirection: function () { return splitDirection(); },
        // enterMainSplit(): 点箭头调用。成功进双栏返回 true；当前不具备分栏条件返回 false
        //   （调用方据此决定是否退回「打开全屏极简页」的老行为）。
        enterMainSplit: function () { return enterMainSplit(); },
        // exitMainSplit(): 等同点右栏 ×，回到宽屏单栏。
        exitMainSplit: function () { exitMainSplit(); return mainSplitOn(); },
        refreshMainSplit: function () { applyMainSplit(); return mainSplitOn(); },
        // setMainSplit(true/false)：调试/程序化入口，语义同 enter/exit
        setMainSplit: function (on) { return on ? enterMainSplit() : (exitMainSplit(), false); },
        // 车机模式（第 1 层，2026-11-28）：开/关车机壳（左右双栏 + 放大触控/字号 + 禁 3D）
        setCarMode: function (on) { return setCarMode(on); },
        isCarMode: function () { return _carOn; },
        // ── 1537：分栏方向（我的 → 外观 → 分栏方向）─────────────────
        // getFoldAxis(): 'auto' | 'swap' | 'h' | 'v'
        // setFoldAxis(v): 写入后立即重算分栏、归一当前页、并刷新入口 UI
        getFoldAxis: function () { return foldAxis(); },
        setFoldAxis: function (v) {
            var val = (v === 'swap' || v === 'h' || v === 'v' || v === 'none') ? v : 'auto';
            try { localStorage.setItem(FOLD_AXIS_KEY, val); } catch (e) {}
            // applyFoldMode 在 buildDOM 内，这里通过桥接引用调用
            try { if (_applyFoldMode) _applyFoldMode(); } catch (e) {}
            // 1570：分栏方向变了可能让双栏该开/该关（选「总是上下」= 不启用双栏）
            try { scheduleMainSplit(); } catch (e) {}
            // 分栏形态变了：重跑 setPane 清掉/补上封面的 pl-pane-on，
            // 否则退出左右分栏时封面会残留（1532 修过的重叠问题）
            try { setPane(state.pane, true); } catch (e) {}
            try { renderStaticLabels(); } catch (e) {}
            // 1538：UI 同步必须由 API 自己负责，不能依赖调用方。
            // 原先只有「点击事件委托」里补了 syncFoldAxisEntry()，
            // 因此直接调 setFoldAxis() 时会出现「存储值已变、行值与高亮仍停在旧档」
            // （真机实测：连续切 auto/h/v，行值一直卡在"互换"、高亮一直卡在 swap）。
            try { syncFoldAxisEntry(); } catch (e) {}
            return val;
        },
        // 桌面 widget 多源同步（列表加载完成后由外部调用，补写 widget 存储）
        syncWidgetSources: syncWidgetSources,
        // 1680：外部播放态翻转（迷你栏点台标/播放按钮起停播、原生桥 togglePlay）后
        // 同步旋转类 pl-is-playing。幂等：页面没开 / root 没建 / 状态没变时零副作用。
        // 背景：该类的初始写入只在 openCore 首次开页（renderPlayState 初值），
        // 页面已开时的形态迁移（setSplitShape/applyMainSplit）都跳过它；若期间播放态
        // 翻转，root 上残留旧类 → .pl-art 的 plSpin 动画 play-state 不切到 running，
        // 表现为「播放时图标有一定概率不旋转」（用户 1680 报障）。
        syncPlayState: function (playing) {
            if (!root) return;
            try { renderPlayState(!playing); } catch (e) {}
        }
    };

    // ---------- 极简模式：点击电台播放后自动弹出极简页 ----------
    // 收听模式 = 「极简」时，任何入口（推荐页 / 收藏 / 探索 / 搜索）点击电台开始播放，
    // 都自动打开纯收听全屏页；已打开时不重复触发；纯收听内部切台（playListStation → playStation）
    // 也走这里，会被 state.open 拦住，不会循环。
    (function () {
        var _origPlayStation = window.playStation;
        if (typeof _origPlayStation !== 'function') return;
        window.playStation = function () {
            // 换台瞬间先清掉旧台字幕（不必等 poll 的 800ms 周期）
            try {
                if (window.BRSubtitle && typeof window.BRSubtitle.onStationSwitching === 'function') {
                    window.BRSubtitle.onStationSwitching();
                }
            } catch (e) { /* ignore */ }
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

    // ---------- 1570：主界面折叠双栏控制器 ----------
    // 口径（用户 2026-11-14）：「主界面折叠双栏」，左栏可以切换主页、探索和我的页面，
    // 右栏用极简页，VIP 可切换电台信息和相似电台页。
    // 左栏零改动：.app-container / .sticky-header / .bottom-nav 由 CSS 收束到左栏宽度，
    //   底部导航仍是原有 switchPage('home'|'explore'|'mine')，切页逻辑一行没动。
    // 右栏：极简页以 .pl-embed 常驻（非 modal）；pane 0/1/2 仍是单页三页循环，
    //   非 VIP 由 setPane 的内容层门控拦在封面，VIP 可翻到信息/相似（1569 已就位）。
    // 与 pl-fold-*（极简页自带分栏）互斥：后者是「一张封面劈两半」，双栏下会与
    //   「左栏主界面」抢空间 → applyFoldMode 在 br-main-split 下清空分栏类。
    var _mainSplitTimer = null;
    function applyMainSplit() {
        var html = document.documentElement;
        // 1575：只有「几何不够 / 登出」才清意图；**方向变化不清**。
        // 旧版在这里用 canMainSplit()（内含方向判定）清意图，旋转到 v 方向时
        // 就会先清意图 → 走 else 分支 closeEmbed() → 播放页整个消失、露出满屏
        // 主界面，用户得重新点箭头。这正是「经过满屏状态」的根因。
        if (_mainSplitActive && !splitIntentOk()) _mainSplitActive = false;
        var wantEmbed = mainSplitWanted();                       // 左右方向
        var wantFold = splitIntentOk() && splitDirection() === 'v'; // 上下方向
        var had = html.classList.contains('br-main-split');
        if (wantEmbed) {
            if (!root) {
                try { ensureDom(); } catch (e) { return; }
            }
            if (!had) html.classList.add('br-main-split');
            // 顺序要紧：先挂 br-main-split，applyFoldMode 才会清掉 pl-fold-*。
            try { if (_applyFoldMode) _applyFoldMode(); } catch (e) {}
            // 1575：走形态迁移而不是 openCore(true)，保留 pane / 当前台 / 播放状态。
            try { setSplitShape(true); } catch (e) { console.error('[pure-listen] embed open failed:', e); }
        } else if (wantFold) {
            // 1575：h → v 旋转：摘主界面双栏，播放页原封不动切成全屏 modal，
            // 再让 applyFoldMode 挂 pl-fold-split（上半屏身份 + 下半屏主体）。
            if (had) html.classList.remove('br-main-split');
            try { setSplitShape(false); } catch (e) { console.error('[pure-listen] fold split open failed:', e); }
            try { if (_applyFoldMode) _applyFoldMode(); } catch (e) {}
            // 分栏类变化后重刷当前页，避免封面/信息页的 pl-pane-on 残留错位
            try { if (state.open) setPane(state.pane, true); } catch (e) {}
        } else {
            // 无分栏意图（默认单栏 / 用户点 × 退出 / 能力丢失）：收起播放页
            if (had) html.classList.remove('br-main-split');
            // 1577（用户口径）：外屏竖向显示极简页时旋转屏幕 → 直接切到极简页的
            // 横屏形态，不回到主页。旧实现在这里无条件 closeEmbed()——而
            // closeEmbed() 对「_embed=false 且 state.open=true」的独立全屏极简页
            // 也会执行 close()（其入口护栏只挡 !_embed && !state.open），于是任何
            // 一次转屏/resize 都会把全屏极简页关掉、露出满屏主界面（外屏 466×678
            // 转 678×466 时主界面双栏几何本就不成立，必落进本分支）。
            // 现改为：只有确实处于「主界面双栏 / 内嵌右栏」形态（had 或 _embed）
            // 才收起；独立全屏极简页跳过 close，交给下一行 applyFoldMode() 按新
            // 方向重算布局（外屏矮横屏 → 全屏单页；可分栏几何 → 按 1574/1575 规则）。
            if (had || _embed) {
                // 1614（用户反馈）：选「单屏」后极简页不能消失——把内嵌形态迁回
                // 全屏极简页（保留当前台/播放状态），而不是 closeEmbed() 整个收起。
                if (foldAxis() === 'none' && state.open) {
                    try { setSplitShape(false); } catch (e) { console.error('[pure-listen] none->full failed:', e); }
                } else {
                    try { closeEmbed(); } catch (e) {}
                }
            }
            try { if (_applyFoldMode) _applyFoldMode(); } catch (e) {}
        }
        try { syncSplitCloseLabel(); } catch (e) {}
        try { renderStaticLabels(); } catch (e) {}
    }
    _applyMainSplit = applyMainSplit;

    // 1575：进入「分栏形态」。两个方向都由本函数接管：
    //   h → 主界面左右双栏（左=主页/搜索/我的，右=内嵌极简页）
    //   v → 不劈主界面，播放页全屏 + pl-fold-split 上下分栏
    // 返回 true 表示「已接管」，调用方（station-player-page.js）不再 fallback
    // 去开普通全屏极简页，否则会把刚迁移好的形态覆盖掉。
    function enterMainSplit() {
        if (!splitGeometryOk()) return false;
        try {
            if (!document.body || !document.body.classList.contains('br-authenticated')) return false;
        } catch (e) { return false; }
        _mainSplitActive = true;
        applyMainSplit();
        return !!state.open;
    }

    // 1571/1572：右栏右上角 × = 退出双栏、恢复宽屏单栏。
    // 1572 起「退出」就是清用户意图（默认档即单栏），不需要额外的「已关闭」记忆。
    function exitMainSplit() {
        _mainSplitActive = false;
        applyMainSplit();
    }

    function scheduleMainSplit() {
        if (_mainSplitTimer) clearTimeout(_mainSplitTimer);
        _mainSplitTimer = setTimeout(function () {
            _mainSplitTimer = null;
            applyMainSplit();
        }, 150);
    }
    window.addEventListener('resize', scheduleMainSplit);
    window.addEventListener('orientationchange', scheduleMainSplit);
    // 登录/登出后视觉骨架才存在（未登录时 .app-container 是 display:none），必须重算
    window.addEventListener('br:auth-changed', scheduleMainSplit);

    // 启动同步：折叠机展开/内屏热挂载时视口可能晚于脚本落定，分多档兜底重算。
    (function initMainSplit() {
        var run = function () { try { applyMainSplit(); } catch (e) {} };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 0); });
        } else {
            setTimeout(run, 0);
        }
        setTimeout(run, 400);
        setTimeout(run, 1200);
    })();

    // ── 车机模式（第 1 层，2026-11-28）──────────────────────────────────
    // applyCarMode()：开/关车机壳。开启时挂 html.br-car-mode（CSS 放大触控/字号、禁 3D），
    // 并自动进入左右双栏（左列表 + 右极简播放页）；关闭时摘类、退回普通单栏/双栏规则。
    // 登录态是硬门槛（splitIntentOk 把关）：未登录车机不会进壳，登录成功后
    // br:auth-changed → scheduleMainSplit 会重算并自动补进。
    function applyCarMode() {
        try { document.documentElement.classList.toggle('br-car-mode', _carOn); } catch (e) {}
        if (_carOn) {
            // 车机：登录了就进左右双栏；未登录等 br:auth-changed 再补
            enterMainSplit();
        } else {
            // 关车机 = 退出车机壳：清分栏意图回到单栏（要双栏可再点迷你栏箭头）
            if (_mainSplitActive) _mainSplitActive = false;
            applyMainSplit();
        }
    }
    function setCarMode(on) {
        _carOn = !!on;
        try {
            if (on) localStorage.setItem(CAR_KEY, '1');
            else localStorage.removeItem(CAR_KEY);
        } catch (e) {}
        applyCarMode();
        // 登录态变化后重算（未登录→登录后自动进壳）
        scheduleMainSplit();
        try { window.dispatchEvent(new CustomEvent('br-car-mode-changed', { detail: { on: _carOn } })); } catch (e) {}
        return mainSplitOn();
    }
    // 启动时若 URL ?car=1 / localStorage 已开，立即应用（DOMContentLoaded 后骨架才在）
    (function initCarMode() {
        if (!_carOn) return;
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { setTimeout(applyCarMode, 0); });
        } else {
            setTimeout(applyCarMode, 0);
        }
        setTimeout(applyCarMode, 400);
    })();


    // 1537：分栏方向卡的初次同步。
    // 必须在启动时就跑一次 —— 原先只在 open()（打开极简播放页）里调用，
    // 导致用户直接进「我的 → 外观」时，行值与四个按钮全是空/未高亮
    // （实测：mineFoldAxisValue 为空、data-foldaxis 按钮 active 全 false）。
    // 延迟到 DOMContentLoaded 之后，并等 setupMineHub() 把卡片搬进「外观」分组
    // （station-categories-3.js 在 DOMContentLoaded 里重建分组），故再补一档延时兜底。
    (function initFoldAxisEntry() {
        var run = function () {
            try { syncFoldAxisEntry(); } catch (e) {}
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 0); });
        } else {
            setTimeout(run, 0);
        }
        // setupMineHub 若在此之后完成（脚本顺序不定），再同步一次
        setTimeout(run, 400);
        setTimeout(run, 1200);
    })();

    // ====== 桌面 widget：启动反向同步 + 列表就绪后补写多源 ======
    (function initWidgetSync() {
        function run() {
            try { consumeWidgetSourceOnce(); } catch (e) {}
            try { syncWidgetSources(); } catch (e) {}
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 100); });
        } else {
            setTimeout(run, 100);
        }
        // 栏目数据异步加载（主页渲染/收藏同步），多档补写确保 widget 拿到各源列表
        setTimeout(run, 1200);
        setTimeout(run, 3500);
        window.addEventListener('br:auth-changed', function () { setTimeout(run, 300); });
        window.addEventListener('favorites-changed', function () { setTimeout(run, 300); });
    })();

    console.log('[pure-listen] 模块加载完成');
})();
