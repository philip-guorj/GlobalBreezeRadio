/**
 * station-manager.js - 电台管理：加载、显示、播放
 * 从 index.html 提取，全局作用域
 */
// 注意：不使用 'use strict' —— 本文件在全局作用域与其它脚本共享变量，
// 且部分变量通过隐式赋值创建（如 _currentListenStation），严格模式会抛 ReferenceError。

// ============ 全局配置 ============
var API_BASE_URL = 'https://breezeradio.com.cn';  // API 基础 URL

// ============ 全局变量（与 index.html 共享）============
    let stations = [];
    let currentOffset = 0;           // 分页偏移量（每次 +200）
    let currentStationIndex = -1;
    let currentStationName = "";
    let playbackStartTime = 0;
    let _currentPlayingStation = null;
    let _wasPlayingBeforeOffline = false;   // 断网/卡顿前正在播放，待恢复
    let _wasPlayingStationUrl = null;        // 断网前正在播放的电台 URL（供查找用）
    let _autoResumeRetries = 0;             // 自动续播重试计数
    const _MAX_AUTO_RESUME_RETRIES = 2;     // 自动续播最多重试 2 次
    const _NETWORK_STABLE_DELAY = 1500;     // 网络稳定等待窗口 1.5s
    let currentExoPlayerUrl = '';
    let _exoPlayingGen = 0;          // ExoPlayer 播放代数计数器
    let _exoPlaybackTimer = null;    // ExoPlayer 播放状态轮询定时器
    let _exoPendingStation = null;   // 本次等待确认的电台（原生失败时用于标记，避免误标已切台）
    let _exoPendingIndex = -1;       // 对应 stations 索引
    let hasShownError = false;
    let totalStations = 0;
    let isUsingExoPlayer = false;
    let showInvalid = false;
    let invalidStations = [];
    let currentLanguage = 'english';
    let _currentPage = '';  // 页面标识：''=启动未定（首次 displayStations 仍执行，用于初始化播放列表）；由 switchCategory/filterByLanguage 写入
    let currentSearchQuery = '';
    let searchOffset = 0;
    let _isAISearchMode = false;  // AI 语义搜索模式：跳过本地文字过滤
    let favorites = [];
    let savedVolume = 1.0;
    window.isStabilized = true;
    let longPressTimer = null;
    let longPressIndex = -1;
    const testedStationUrls = new Set();
    // 长按/双击状态追踪 — 全局共享，避免多容器闭包隔离导致标志不同步

    // 动态延迟分位数（每次 stations 更新后重新计算）
    let delayStats = { p33: 300, p66: 800, mean: 0, mode: 0, count: 0 };

    /** 根据当前 stations 的 delay_ms 动态计算 p33/p66 分位数阈值 */
    function _recalcDelayStats() {
        var values = (window.stations || []).map(function(s) { return s.delay_ms; }).filter(function(v) { return v > 0; });
        if (values.length < 10) return; // 数据太少时保持默认
        values.sort(function(a, b) { return a - b; });
        var len = values.length;
        delayStats.p33 = values[Math.round(len * 0.33)];
        delayStats.p66 = values[Math.round(len * 0.66)];
        delayStats.count = len;
        delayStats.mean = values.reduce(function(a, b) { return a + b; }, 0) / len;
        delayStats.mode = 0;
        console.log('[delayStats] 已更新: p33=' + delayStats.p33 + 'ms, p66=' + delayStats.p66 + 'ms, count=' + delayStats.count);
    }

    // ====== 国家时区映射 & 时段计算 ======
    var _countryTimezone = {
        // 亚洲
        CN:'Asia/Shanghai',JP:'Asia/Tokyo',KR:'Asia/Seoul',IN:'Asia/Kolkata',
        SG:'Asia/Singapore',MY:'Asia/Kuala_Lumpur',TH:'Asia/Bangkok',
        ID:'Asia/Jakarta',PH:'Asia/Manila',TW:'Asia/Taipei',HK:'Asia/Hong_Kong',
        VN:'Asia/Ho_Chi_Minh',MM:'Asia/Yangon',BD:'Asia/Dhaka',PK:'Asia/Karachi',
        NP:'Asia/Kathmandu',LK:'Asia/Colombo',KH:'Asia/Phnom_Penh',LA:'Asia/Vientiane',
        MN:'Asia/Ulaanbaatar',BT:'Asia/Thimphu',MV:'Asia/Maldives',
        // 中东
        AE:'Asia/Dubai',SA:'Asia/Riyadh',IR:'Asia/Tehran',IQ:'Asia/Baghdad',
        IL:'Asia/Jerusalem',TR:'Europe/Istanbul',JO:'Asia/Amman',
        KW:'Asia/Kuwait',QA:'Asia/Qatar',OM:'Asia/Muscat',BH:'Asia/Bahrain',
        LB:'Asia/Beirut',YE:'Asia/Aden',SY:'Asia/Damascus',PS:'Asia/Gaza',
        // 欧洲
        GB:'Europe/London',DE:'Europe/Berlin',FR:'Europe/Paris',IT:'Europe/Rome',
        ES:'Europe/Madrid',NL:'Europe/Amsterdam',BE:'Europe/Brussels',
        CH:'Europe/Zurich',AT:'Europe/Vienna',SE:'Europe/Stockholm',
        NO:'Europe/Oslo',DK:'Europe/Copenhagen',FI:'Europe/Helsinki',
        PL:'Europe/Warsaw',CZ:'Europe/Prague',HU:'Europe/Budapest',
        RO:'Europe/Bucharest',BG:'Europe/Sofia',GR:'Europe/Athens',
        PT:'Europe/Lisbon',IE:'Europe/Dublin',RU:'Europe/Moscow',
        UA:'Europe/Kiev',BY:'Europe/Minsk',SK:'Europe/Bratislava',
        HR:'Europe/Zagreb',RS:'Europe/Belgrade',LT:'Europe/Vilnius',
        LV:'Europe/Riga',EE:'Europe/Tallinn',IS:'Atlantic/Reykjavik',
        LU:'Europe/Luxembourg',SI:'Europe/Ljubljana',BA:'Europe/Sarajevo',
        MK:'Europe/Skopje',AL:'Europe/Tirane',MT:'Europe/Malta',
        CY:'Asia/Nicosia',GE:'Asia/Tbilisi',AM:'Asia/Yerevan',AZ:'Asia/Baku',
        // 北美
        US:'America/New_York',CA:'America/Toronto',MX:'America/Mexico_City',
        // 中美/加勒比
        CU:'America/Havana',DO:'America/Santo_Domingo',PR:'America/Puerto_Rico',
        JM:'America/Jamaica',TT:'America/Port_of_Spain',BS:'America/Nassau',
        BB:'America/Barbados',HT:'America/Port-au-Prince',CR:'America/Costa_Rica',
        PA:'America/Panama',GT:'America/Guatemala',SV:'America/El_Salvador',
        HN:'America/Tegucigalpa',NI:'America/Managua',BZ:'America/Belize',
        // 南美
        BR:'America/Sao_Paulo',AR:'America/Argentina/Buenos_Aires',
        CL:'America/Santiago',CO:'America/Bogota',PE:'America/Lima',
        VE:'America/Caracas',EC:'America/Guayaquil',BO:'America/La_Paz',
        UY:'America/Montevideo',PY:'America/Asuncion',GY:'America/Guyana',
        SR:'America/Paramaribo',GF:'America/Cayenne',
        // 大洋洲
        AU:'Australia/Sydney',NZ:'Pacific/Auckland',FJ:'Pacific/Fiji',
        PG:'Pacific/Port_Moresby',WS:'Pacific/Apia',TO:'Pacific/Tongatapu',
        VU:'Pacific/Efate',SB:'Pacific/Guadalcanal',NC:'Pacific/Noumea',
        PF:'Pacific/Tahiti',GU:'Pacific/Guam',FM:'Pacific/Chuuk',
        MH:'Pacific/Majuro',PW:'Pacific/Palau',KI:'Pacific/Tarawa',
        TV:'Pacific/Funafuti',NR:'Pacific/Nauru',MH:'Pacific/Majuro',
        // 非洲
        ZA:'Africa/Johannesburg',NG:'Africa/Lagos',KE:'Africa/Nairobi',
        EG:'Africa/Cairo',MA:'Africa/Casablanca',TN:'Africa/Tunis',
        DZ:'Africa/Algiers',GH:'Africa/Accra',TZ:'Africa/Dar_es_Salaam',
        UG:'Africa/Kampala',ET:'Africa/Addis_Ababa',ZM:'Africa/Lusaka',
        ZW:'Africa/Harare',MZ:'Africa/Maputo',AO:'Africa/Luanda',
        CM:'Africa/Douala',CI:'Africa/Abidjan',SN:'Africa/Dakar',
        ML:'Africa/Bamako',BF:'Africa/Ouagadougou',NE:'Africa/Niamey',
        TD:'Africa/Ndjamena',SD:'Africa/Khartoum',LY:'Africa/Tripoli',
        SO:'Africa/Mogadishu',MG:'Africa/Antananarivo',MW:'Africa/Blantyre',
        BW:'Africa/Gaborone',NA:'Africa/Windhoek',MU:'Africa/Port_Louis',
        RE:'Indian/Reunion',SC:'Indian/Mahe',
        // 备选
        __:'Europe/London'
    };
    function _getStationLocalSegment(cc) {
        try {
            var tz = _countryTimezone[cc] || _countryTimezone.__;
            var now = new Date();
            var opts = {timeZone:tz,hour:'2-digit',hour12:false};
            var h = parseInt(new Intl.DateTimeFormat('en-US',opts).format(now), 10);
            if (isNaN(h)) return 0;
            var s = Math.floor(h / 6);
            // 重新排序：0深夜→末位,1上午→首位,2下午→2位,3晚间→3位
            return [3, 0, 1, 2][s] || 0;
        } catch(e) { return 0; }
    }
    // 时段名称 & 4 段条颜色
    function _isDarkTheme() {
        try {
            var d = document.documentElement;
            if (d && (d.classList.contains('br-dark-mode') || d.classList.contains('dark'))) return true;
            if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return true;
        } catch (e) {}
        return false;
    }
    // 音质 → 时间条染色：仅 HQ / LOSSLESS 给特殊蓝（亮段仍保持时段色），普通/低/未知不染色
    function _qualityTint(st, dark) {
        var tier = (typeof window.qualityTier === 'function') ? window.qualityTier(st) : '';
        if (tier === 'lossless') return dark ? '#2f54d0' : '#1f3f8f';
        if (tier === 'hq') return dark ? '#7cc0ff' : '#3d86cf';
        return '';
    }
    function _buildTimeSegmentBar(st) {
        var cc = (st && st.countrycode) || '';
        var seg = _getStationLocalSegment(cc);
        var dark = _isDarkTheme();
        var tint = _qualityTint(st, dark);
        var segColor = tint || '#6b7280';  // 其余三段：HQ/无损为音质蓝，否则默认灰
        // 当前时段段：亮白（浅色主题加细深描边保证可见，深色主题纯白）
        var activeStyle = dark
            ? 'background:#ffffff'
            : 'background:#ffffff;box-shadow:0 0 0 1px rgba(15,23,42,.35)';
        var html = '';
        for (var i = 0; i < 4; i++) {
            html += '<span class="tz-seg" style="' + (i === seg ? activeStyle : 'background:' + segColor) + '"></span>';
        }
        return '<div class="tz-bar">' + html + '</div>';
    }
    // 暴露为全局函数，供 station-renderer.js 使用
    window._buildTimeSegmentBar = _buildTimeSegmentBar;
    // Haversine 距离公式：返回两点间距离（米）
    function _haversineDist(lat1, lon1, lat2, lon2) {
        var R = 6371000;  // 地球半径（米）
        var dLat = (lat2 - lat1) * Math.PI / 180;
        var dLon = (lon2 - lon1) * Math.PI / 180;
        var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
              + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
              * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }
    // 语速徽标：根据 audio_speech_rate (SPM 音节/分钟) 分档显示 慢/中/快
    // 分档阈值动态取服务器 /api/v1/stats 的全量语音台 P40/P70 分位数：
    //   <P40 慢速 / P40~P70 中速 / >P70 快速
    // 统计未拉取到时（首屏秒开）fallback 到 180/240。
    // 无语速数据的电台（音乐台/未分析）返回空串，不显示
    var _speechRateThresholds = { p40: 180, p70: 240 };
    function _getSpeechRateThresholds() {
        var d = window._stationStats;
        if (d && typeof d.speech_rate_p40 === 'number' && typeof d.speech_rate_p70 === 'number'
            && d.speech_rate_p40 > 0 && d.speech_rate_p70 > d.speech_rate_p40) {
            return { p40: d.speech_rate_p40, p70: d.speech_rate_p70 };
        }
        return _speechRateThresholds;
    }
    function _speechRateBadge(st) {
        if (!st || typeof st.audio_speech_rate !== 'number' || !(st.audio_speech_rate > 0)) return '';
        var sr = st.audio_speech_rate;
        var thr = _getSpeechRateThresholds();
        var _t = window.t || function(k) { return k; };
        var level, label;
        if (sr < thr.p40) { level = 'slow'; label = _t('speechRateSlow'); }
        else if (sr < thr.p70) { level = 'medium'; label = _t('speechRateMedium'); }
        else { level = 'fast'; label = _t('speechRateFast'); }
        return '<span class="speech-rate-badge ' + level + '" title="' + _t('speechRateTitle') + ': ' + sr + '">' + label + '</span>';
    }
    // ====== 规则推断：根据电台属性+当前时段推断内容类型 ======
    function _getContentTag(st) {
        if (!st) return '';
        var tags = (st.tags || '').toLowerCase();
        var name = (st.name || '').toLowerCase();
        var lang = (st.language || '').toLowerCase();
        var cc = st.countrycode || '';
        var seg = _getStationLocalSegment(cc);
        // seg: 0=上午(6-12), 1=下午(12-18), 2=晚间(18-24), 3=深夜(0-6)
        // 优先匹配 tags，再 fallback name
        var text = tags + ' ' + name;
        var isNews = /news|talk|current|information|headline|newstalk|cnn|bbc.*world/i.test(text);
        var isMusic = /pop|rock|jazz|classical|electronic|ambient|hip.?hop|top.?40|hit|blues|soul|rnb|rap|country|latin|reggae|dance|edm|indie|alternative/i.test(text);
        var isSport = /sport|football|nba|nfl|f1|racing|game.?day|match/i.test(text);
        var isReligious = /religi|gospel|sermon|christian|worship|bible|praise|church/i.test(text);
        var isEducational = /educat|learn|lecture|university|talk|documentary|science|history|culture|arts/i.test(text);
        // 时段规则
        if (isNews && seg === 0) return '🗞️ ' + (window.t('epgMorningNews') || '晨间新闻');
        if (isNews && seg === 1) return '📰 ' + (window.t('epgNoonNews') || '午间新闻');
        if (isNews && seg === 2) return '🌆 ' + (window.t('epgEveningNews') || '晚间新闻');
        if (isNews) return '📻 ' + (window.t('epgNewsStation') || '新闻台');
        if (isMusic && seg === 0) return '☕ ' + (window.t('epgMorningMusic') || '早间音乐');
        if (isMusic && seg === 2) return '🎵 ' + (window.t('epgEveningMusic') || '晚间音乐');
        if (isMusic && seg === 3) return '🌙 ' + (window.t('epgNightMusic') || '深夜音乐');
        if (isMusic) return '🎶 ' + (window.t('epgMusicStation') || '音乐台');
        if (isSport) return '⚽ ' + (window.t('epgSportsStation') || '体育台');
        if (isReligious && seg === 0) return '⛪ ' + (window.t('epgMorningReligious') || '早间宗教');
        if (isReligious) return '✝️ ' + (window.t('epgReligiousStation') || '宗教台');
        if (isEducational && seg === 0) return '🎓 ' + (window.t('epgMorningEducation') || '早间教育');
        if (isEducational) return '📖 ' + (window.t('epgEducationStation') || '教育台');
        // 中国台特殊推断
        if (cc === 'CN') {
            if (/交通|traffic/i.test(text)) return '🚗 ' + (window.t('epgTrafficStation') || '交通台');
            if (/音乐|music|fm/i.test(text)) return '🎵 ' + (window.t('epgMusicStation') || '音乐台');
            if (/新闻|news/i.test(text)) return '📰 ' + (window.t('epgNewsStation') || '新闻台');
            if (/经济|business|finance/i.test(text)) return '💰 ' + (window.t('epgFinanceStation') || '财经台');
            if (/体育|sport/i.test(text)) return '⚽ ' + (window.t('epgSportsStation') || '体育台');
            if (/文艺|文化|art|culture/i.test(text)) return '🎭 ' + (window.t('epgCultureStation') || '文艺台');
            if (/都市|城市|city/i.test(text)) return '🏙️ ' + (window.t('epgGeneralStation') || '综合台');
        }
        // 兜底：按时段返回通用标签
        var generic = [
            '☕ ' + (window.t('epgMorningProgram') || '上午节目'),
            '🌤️ ' + (window.t('epgAfternoonProgram') || '下午节目'),
            '🌆 ' + (window.t('epgEveningProgram') || '晚间节目'),
            '🌙 ' + (window.t('epgNightProgram') || '深夜节目')
        ];
        return generic[seg] || '📻 ' + (window.t('epgRadioStation') || '电台');
    }
    window.getContentTag = _getContentTag;

    window.delayStats = delayStats;
    let playStationLock = false;  // 防止 playStation 并发执行
    let _lpSkipClick = 0;   // 长按切换收藏后跳过本次 click（playStation 入口 + capture 兜底）
    let _currentDisplayList = []; // 当前筛选后显示的电台列表（用于上下首切换）
    window._playlistLockedByClick = false; // 用户主动点击某栏目(板块)电台后置 true → 锁定播放列表为该栏目；此后浏览/数据刷新不再覆盖
    var _sectionStationsMap = {}; // secKey/gkey → 该栏目完整电台数组，渲染时登记，供 _applyColumnFromEl 写入播放队列（耳机/蓝牙换台）
    // 收听历史：Session 模式 — 每次播放只记 1 条
    let _currentListenStation = null;  // { id, name } 当前收听会话
    let _currentListenStartTime = 0;  // Date.now() 会话开始时间
    let _currentSessionId = null;  // 当前收听会话 ID（前端生成，服务端按此合并）
    let _autoReportTimer = null;  // 定时自动上报定时器（每 5 分钟）
    let _autoDelayTimer = null;  // 定时自动延迟检测定时器（每 5 分钟）
    const AUTO_REPORT_INTERVAL = 5 * 60 * 1000;  // 5 分钟（毫秒）

    // ============ 本地推荐定时刷新 ============
    var _listenAccumulatedMs = 0;       // 本轮会话累计收听时长
    var _lastRecommendTime = 0;         // 上次刷新推荐的时间戳
    var _recommendCheckInterval = null; // 定时检查间隔
    var _hasLocalRecommend = false;     // 是否已完成首次本地推荐
    const INIT_RECOMMEND_DELAY = 10 * 60 * 1000;  // 新用户 10 分钟
    const REFRESH_RECOMMEND_INTERVAL = 15 * 60 * 1000;  // 持续收听每 15 分钟
    var _isRecommendEligible = false;   // 是否有资格触发推荐（本地有数据或已累积足够时长）

    // ============ 模块桥接（供 player-core.js 共享状态） ============
    window.__BR = window.__BR || {};
    (function() {
        var _expose = [
            'playStationLock', '_lpSkipClick', '_currentListenStation',
            '_currentListenStartTime', '_currentSessionId', '_autoReportTimer',
            '_autoDelayTimer', '_listenAccumulatedMs', '_wasPlayingBeforeOffline',
            '_wasPlayingStationUrl', '_autoResumeRetries', '_lastRecommendTime',
            '_hasLocalRecommend', 'hasShownError', 'currentExoPlayerUrl',
            'isUsingExoPlayer', '_currentPlayingStation', 'playbackStartTime',
            '_exoPlayingGen', '_exoPlaybackTimer', '_recommendCheckInterval',
            'savedVolume', '_currentDisplayList'
        ];
        for (var i = 0; i < _expose.length; i++) {
            (function(name) {
                Object.defineProperty(window.__BR, name, {
                    get: function() { return eval(name); },
                    set: function(v) { eval(name + ' = v;'); },
                    configurable: true
                });
            })(_expose[i]);
        }
    })();

    /** 从收藏 + 收听历史提取兴趣标签 */
    function _collectInterestTags() {
        var tags = {};
        // 收藏电台
        (window.favorites || []).forEach(function(s) {
            (s.tags || '').split(',').forEach(function(t) {
                t = t.trim().toLowerCase();
                if (t) tags[t] = (tags[t] || 0) + 3;
            });
        });
        // 收听历史（localStorage）
        try {
            var raw = localStorage.getItem('brListeningHistory') || '[]';
            var history = JSON.parse(raw);
            (history || []).forEach(function(h) {
                // 历史写入用 name（见 recordListeningHistory），station_name 仅为兼容旧数据；
                // 修正后匿名用户兴趣标签才不为空，本地兜底推荐（_localRecommend）才能生效
                var name = h.name || h.station_name || '';
                var sid = h.station_id || '';
                var hurl = h.url_resolved || h.url || '';
                var found = null;
                // 同 _getHistoryTopStations：stations.id 为数字、历史 station_id 为字符串，须统一比较
                var sidKey = String(sid);
                (window.stations || []).some(function(s) {
                    if ((name && s.name === name) || String(s.id) === sidKey
                        || String(s.station_id || '') === sidKey
                        || String(s.station_uuid || '') === sidKey
                        || (hurl && (s.url === hurl || s.url_resolved === hurl))) { found = s; return true; }
                });
                if (found) (found.tags || '').split(',').forEach(function(t) {
                    t = t.trim().toLowerCase();
                    if (t) tags[t] = (tags[t] || 0) + 1;
                });
            });
        } catch(e) {}
        return tags;
    }

    /** 本地推荐：基于兴趣标签对全部电台打分，取 top 20 */
    function _localRecommend() {
        var interest = _collectInterestTags();
        var keys = Object.keys(interest);
        if (keys.length === 0) return [];
        var scored = (window.stations || []).map(function(s) {
            var name = (s.name || '').toLowerCase();
            var sTags = (s.tags || '').toLowerCase();
            // 排除已收藏
            var isFav = (window.favorites || []).some(function(f) {
                return f && (f.url_resolved === s.url || f.url === s.url);
            });
            if (isFav) return { station: s, score: -1 };
            var score = 0;
            keys.forEach(function(k) {
                if (sTags.indexOf(k) >= 0) score += interest[k];
            });
            return { station: s, score: score };
        }).filter(function(o) { return o.score > 0; }).sort(function(a, b) {
            return b.score - a.score;
        }).slice(0, 12).map(function(o) { return o.station; });
        return scored;
    }

    /**
     * 获取收听最多的电台
     * 已登录 -> 调 API /me/history/top-stations
     * 未登录 -> 从 localStorage 聚合 brListeningHistory
     */
    function _getHistoryTopStations(limit) {
        limit = limit || 8;
        return new Promise(function(resolve) {
            if (typeof window.fetchTopStations === 'function' && typeof window.isLoggedIn === 'function' && window.isLoggedIn()) {
                window.fetchTopStations(limit).then(function(resp) {
                    var list = resp && resp.data ? resp.data : (Array.isArray(resp) ? resp : []);
                    // API 返回 station_name，但卡片渲染取 name，归一化
                    list = (list || []).map(function(s) {
                        if (s.station_name && !s.name) s.name = s.station_name;
                        return s;
                    });
                    resolve(list);
                }).catch(function() { resolve([]); });
                return;
            }
            // 未登录：从 localStorage 聚合按 duration 排序
            try {
                var raw = localStorage.getItem('brListeningHistory') || '[]';
                var history = JSON.parse(raw);
                var agg = {};
                history.forEach(function(h) {
                    var sid = h.station_id;
                    if (!sid) return;
                    if (!agg[sid]) agg[sid] = { station_id: sid, name: '', url: '', favicon: '', countrycode: '', total_duration: 0 };
                    var e = agg[sid];
                    e.total_duration += h.duration || 0;
                    if (!e.name && h.name) e.name = h.name;
                    if (!e.url) e.url = h.url_resolved || h.url || '';
                    if (!e.favicon && h.favicon) e.favicon = h.favicon;
                    if (!e.countrycode && h.countrycode) e.countrycode = h.countrycode;
                });
                var sorted = Object.keys(agg).sort(function(a, b) {
                    return agg[b].total_duration - agg[a].total_duration;
                }).slice(0, limit).map(function(sid) {
                    var entry = agg[sid];
                    var found = null;
                    // stations.id 是数字、历史 station_id 是字符串（recordListeningHistory 内 String()），
                    // 不统一类型会导致反查必然失败（这也是幽灵卡的原始诱因）
                    var sidKey = String(sid);
                    (window.stations || []).some(function(s) {
                        if (String(s.id) === sidKey || String(s.station_id || '') === sidKey
                            || String(s.station_uuid || '') === sidKey
                            || (entry.name && s.name === entry.name)
                            || (entry.url && (s.url === entry.url || s.url_resolved === entry.url))) {
                            found = s;
                            return true;
                        }
                    });
                    if (found) return found;
                    // 反查失败：用历史自带的 url/图标/国家组装（绝不再产出缺字段的占位对
                    // 象，否则会渲染成「名字为『电台』、点了没反应」的幽灵卡片）
                    if (!entry.url) return null;
                    return {
                        id: sid,
                        station_id: sid,
                        name: entry.name || '',
                        url: entry.url,
                        url_resolved: entry.url,
                        favicon: entry.favicon || '',
                        countrycode: entry.countrycode || ''
                    };
                }).filter(function(s) {
                    // 最终闸门：必须有可播放 url，且有真实名称
                    if (!s) return false;
                    if (!(s.url || s.url_resolved)) return false;
                    if (!(s.name || s.station_name)) return false;
                    return true;
                });
                resolve(sorted);
            } catch(e) { resolve([]); }
        });
    }

    /** 收听计时器管理 */
    function _startRecommendTimer() {
        if (_recommendCheckInterval) return;
        _recommendCheckInterval = setInterval(function() {
            if (!_currentListenStation) return; // 没有在播放
            _listenAccumulatedMs += 30000; // 每 30 秒累加
            var now = Date.now();
            // 首次推荐：累积达 10 分钟
            if (!_hasLocalRecommend && _listenAccumulatedMs >= INIT_RECOMMEND_DELAY) {
                _hasLocalRecommend = true;
                _lastRecommendTime = now;
                _tryLocalRecommend();
                return;
            }
            // 持续刷新：距上次推荐已过 15 分钟
            if (_hasLocalRecommend && (now - _lastRecommendTime) >= REFRESH_RECOMMEND_INTERVAL && _listenAccumulatedMs >= INIT_RECOMMEND_DELAY) {
                _lastRecommendTime = now;
                _tryLocalRecommend();
            }
        }, 30000);
    }
    function _stopRecommendTimer() {
        if (_recommendCheckInterval) {
            clearInterval(_recommendCheckInterval);
            _recommendCheckInterval = null;
        }
    }
    function _resetRecommendTimer() {
    window._startRecommendTimer = _startRecommendTimer;
    window._stopRecommendTimer = _stopRecommendTimer;
    window._tryLocalRecommend = _tryLocalRecommend;
        _listenAccumulatedMs = 0;
        _hasLocalRecommend = false;
        _lastRecommendTime = 0;
    }

    /** 尝试刷新推荐（定时器调用） */
    function _tryLocalRecommend() {
        _loadRecommendations();
    }

    /**
     * 自动上报收听时长（每 5 分钟触发一次）
     * 上报"从开始播放到现在的累计时长"，替换上一次上报的时长
     * 不重置起始时间，持续累加
     */
    function autoReportDuration() { return window.PlayerCore.autoReportDuration(); }


    /**
     * 自动检测并上报当前播放电台的延迟（每 5 分钟触发一次）
     * 检测当前电台的流延迟，上报到服务器，并更新 UI 显示
     */
    function autoReportDelay() { return window.PlayerCore.autoReportDelay(); }


    /**
     * 启动自动上报定时器
     */
    function startAutoReport() { return window.PlayerCore.startAutoReport(); }

    
    /**
     * 启动自动延迟检测定时器（每 5 分钟）
     */
    function startAutoDelayCheck() { return window.PlayerCore.startAutoDelayCheck(); }

    
    /**
     * 停止自动延迟检测定时器
     */
    function stopAutoDelayCheck() { return window.PlayerCore.stopAutoDelayCheck(); }


    /**
     * 停止自动上报定时器
     */
    function stopAutoReport() { return window.PlayerCore.stopAutoReport(); }


    /**
     * 结束当前收听会话：计算总时长，>=30s 则上报 1 条记录，<30s 丢弃
     */
    function finalizeListenSession() { return window.PlayerCore.finalizeListenSession(); }


    /**
     * 开始新收听会话：保存电台和起始时间，启动自动上报
     */
    function startListenSession(station) { return window.PlayerCore.startListenSession(station); }


    /**
     * 完全停止播放：停止历史上报 → 停止 HLS → 暂停 Audio → 停止 ExoPlayer → 重置 UI
     */
    function stopPlayback() { return window.PlayerCore.stopPlayback(); }



    /**
     * 网络恢复后自动续播之前正在播放的电台
     * 包含指数退避重试机制，最多重试 _MAX_AUTO_RESUME_RETRIES 次
     *
     * 关键：URL 查找放在 setTimeout 回调内执行，确保 stations[] 是最新状态。
     */
    function _tryAutoResume() { return window.PlayerCore._tryAutoResume(); }




    // ============ 模块函数 ============

    function loadStations() {
        const listEl = document.getElementById('stationList');
        if (!listEl) return;
        
        // 骨架屏：6 个 shimmer 卡片
        listEl.innerHTML = '<div class="skeleton-container">' +
            Array(6).fill('<div class="skeleton-item skeleton-shimmer"><div class="skeleton-icon"></div><div class="skeleton-lines"><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>').join('') +
            '</div>';
        
        // 提前检测语言，使初始加载就按语言过滤
        var _userLang = '';
        try { _userLang = (typeof window.getLanguage === 'function' ? window.getLanguage() : 'en') || 'en'; } catch(e) { _userLang = 'en'; }
        var _langMap = { 'zh': 'chinese', 'zh-cn': 'chinese', 'zh-hans': 'chinese', 'en': 'english', 'ja': 'japanese', 'ko': 'korean', 'fr': 'french', 'de': 'german', 'es': 'spanish', 'pt': 'portuguese', 'it': 'italian', 'ru': 'russian' };
        currentLanguage = _langMap[_userLang.toLowerCase()] || 'english';
        try { localStorage.setItem('radioLanguage', _userLang); } catch(e) {}
        currentSearchQuery = '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';
        
        // 加载策略：启动时直接显示内置电台（BUILTIN_STATIONS，200个），8分钟后尝试从服务器更新
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
                // 将压缩字段展开为全名（stations_data.js 用 n/c/l/t 等，但描述/相似推荐需要全名）
                stations = BUILTIN_STATIONS;
                displayStations(stations, false);
                updateHeaderPlaceholder();
                console.log('已显示内置电台（' + stations.length + '个），8分钟后尝试从服务器更新...');
            } else {
                // 降级：使用备份的5个电台
                stations = getBackupStations();
                displayStations(stations, true, true);
                updateHeaderPlaceholder();
                console.log('内置电台数据缺失，已显示备用电台，8分钟后尝试从服务器更新...');
            }
        } catch (e) {
            console.error('加载内置电台失败:', e);
        }

        // 启动后第 8 分钟（480 秒）尝试从服务器更新内置电台列表
        _scheduleBuiltinStationsUpdate();

        // 启动后第 10 秒，提前拉取用户语言对应的电台数据（所有语言都拉，包括英文）
        setTimeout(function() {
            console.log('[loadStations] 🔄 按语言加载:', currentLanguage);
            // 从缓存恢复，缓存不存在才从 API 拉取
            if (!_loadCachedLanguageStations(currentLanguage)) {
                loadStationsFromAPI(false).catch(function(err) {
                    console.warn('[loadStations] 语言数据预加载失败:', err.message);
                });
            } else {
                console.log('[loadStations] ✅ 从缓存恢复 ' + currentLanguage + ' 电台');
                displayStations(stations, true);
                _recalcDelayStats();
                _refreshCategoryPages();
                // 后台静默刷新缓存
                setTimeout(function() {
                    loadStationsFromAPI(false).catch(function(err) {
                        console.warn('[loadStations] 后台刷新失败:', err.message);
                    });
                }, 30000);
            }
        }, 10000);
        
        // 检查 URL 参数（分享链接打开时自动播放）
        _checkShareUrlParams();

        // 首页默认显示推荐分类
        if (typeof window.switchCategory === 'function') {
            setTimeout(function() {
                window.switchCategory('recommend', document.querySelector('.category-tab[data-category="recommend"]'));
            }, 50);
        }
    }
    
    /**
     * 检查 URL 参数，如果是分享链接则自动播放
     */
    function _checkShareUrlParams() {
        try {
            var params = new URLSearchParams(location.search);
            var shareUuid = params.get('uuid');
            var shareUrl = params.get('url');
            var shareName = params.get('name');
            var shareFavicon = params.get('favicon');
            
            // ----- 新增：检测短链接 ?s={code} 或 /s/{code} 路径 -----
            var shortCode = params.get('s');
            if (!shortCode) {
                // 检查路径是否包含 /s/{code}
                var pathMatch = location.pathname.match(/^\/s\/([a-zA-Z0-9]+)/);
                if (pathMatch) shortCode = pathMatch[1];
            }
            
            if (shortCode) {
                console.log('[Share] 检测到短链接代码: ' + shortCode);
                // 通过 API 解析短代码
                var resolveUrl = API_BASE_URL + '/api/resolve/' + encodeURIComponent(shortCode);
                fetch(resolveUrl)
                    .then(function(r) {
                        if (!r.ok) throw new Error('HTTP ' + r.status);
                        return r.json();
                    })
                    .then(function(data) {
                        if (data.station_uuid) {
                            console.log('[Share] 解析成功，跳转到 /live/' + data.station_uuid);
                            window.location.href = '/live/' + data.station_uuid + '?uuid=' + encodeURIComponent(data.station_uuid) + '&url=' + encodeURIComponent(data.url) + '&name=' + encodeURIComponent(data.name) + '&favicon=' + encodeURIComponent(data.favicon || '') + '&lang=' + (data.lang || 'zh');
                        } else if (data.url) {
                            // 降级：直接跳转
                            window.location.href = data.url;
                        } else {
                            console.warn('[Share] 无法解析短代码: ' + shortCode + '，无可用数据');
                        }
                    })
                    .catch(function(err) {
                        console.warn('[Share] 解析短代码 ' + shortCode + ' 失败:', err.message || err);
                    });
                return;
            }
            
            if (!shareUuid && !shareUrl) return;
            
            console.log('[Share] 检测到分享链接参数:', { uuid: shareUuid, name: shareName });
            
            // 先尝试 ID 匹配
            if (shareUuid && stations && stations.length > 0) {
                for (var i = 0; i < stations.length; i++) {
                    var sUuid = stations[i].station_uuid || stations[i].stationuuid || stations[i].id || '';
                    if (sUuid === shareUuid) {
                        console.log('[Share] ID 匹配成功: ' + stations[i].name);
                        if (typeof playStation === 'function') playStation(i);
                        return;
                    }
                }
            }
            
            // 直接播放
            if (shareUrl && typeof window.playDirectUrl === 'function') {
                console.log('[Share] URL 直连播放: ' + (shareName || shareUrl));
                window.playDirectUrl(shareUrl, shareName || '电台', shareFavicon || '', shareUuid || '');
                return;
            }
            
            console.log('[Share] 无法播放：未找到匹配电台');
        } catch(e) {
            console.warn('[Share] 检查分享链接参数失败:', e);
        }
    }

    function getBackupStations() {
        // 从 Radio Browser API 获取的有效电台（2026-05-14 更新）
        return [
            {
                name: 'Classic Vinyl HD',
                url: 'https://icecast.walmradio.com:8443/classic',
                url_resolved: 'https://icecast.walmradio.com:8443/classic',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: '',
                clickcount: 100000,
                tags: 'classic rock'
            },
            {
                name: 'BBC World Service',
                url: 'http://stream.live.vc.bbcmedia.co.uk/bbc_world_service',
                url_resolved: 'http://stream.live.vc.bbcmedia.co.uk/bbc_world_service',
                country: 'UK',
                countrycode: 'GB',
                language: 'english',
                favicon: 'https://www.bbc.com/favicon.ico',
                clickcount: 95000,
                tags: 'news,world'
            },
            {
                name: 'SWR3',
                url: 'https://livestream.swr.de/sw282p3/swr3/play.mp3',
                url_resolved: 'https://livestream.swr.de/sw282p3/swr3/play.mp3',
                country: 'Germany',
                countrycode: 'DE',
                language: 'german',
                favicon: '',
                clickcount: 90000,
                tags: 'pop,entertainment'
            },
            {
                name: 'Radio Paradise',
                url: 'http://stream-uk1.radioparadise.com/aac-320',
                url_resolved: 'http://stream-uk1.radioparadise.com/aac-320',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: 'https://www.radioparadise.com/favicon.ico',
                clickcount: 85000,
                tags: 'eclectic'
            },
            {
                name: 'KEXP 90.3 FM',
                url: 'http://live-mp3-128.kexp.org/kexp128.mp3',
                url_resolved: 'http://live-mp3-128.kexp.org/kexp128.mp3',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: 'https://www.kexp.org/favicon.ico',
                clickcount: 80000,
                tags: 'indie,alternative'
            }
        ];
    }

    // 防并发：语言筛选和"更多"共享一个锁
    let _isLangLoading = false;

    async function loadStationsFromAPI(isLoadMore = false) {
        // 注：不再依赖 _brServerStatus 的健康检测（它用 proxy/health，与 API 端点不同），
        // 直接发起 API 调用，由 try/catch 处理超时/错误；成功则手动修正 serverStatus 状态
        try {
            if (!isLoadMore) currentOffset = 0;
            const apiBase = getApiUrl();
            
            // 语言筛选模式：循环拉取，直到凑够 20 个匹配的电台
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites' && currentLanguage !== 'new') {
                // 防并发：如果正在加载，跳过
                if (_isLangLoading) {
                    console.log('[loadStationsFromAPI] 语言加载中，跳过重复请求');
                    return;
                }
                _isLangLoading = true;
                window._dataIsLangFiltered = false;

                const langLower = currentLanguage.toLowerCase();
                const collected = [];
                let apiOffset = currentOffset;
                let attempts = 0;
                const MAX_ATTEMPTS = 20;

                while (attempts < MAX_ATTEMPTS) {
                    attempts++;
                    let url = apiBase + '/stations?limit=500&offset=' + apiOffset + '&status=online&sort=clickcount&order=desc&language=' + encodeURIComponent(currentLanguage);
                    console.log('[loadStationsFromAPI] 语言筛选拉取 #' + attempts + ' offset=' + apiOffset);
                    try {
                        const resp = await apiFetch(url, {}, 15000);
                        if (!resp.ok) break;
                        const j = await resp.json();
                        const batch = j.data || j;
                        if (!batch || batch.length === 0) break;
                        const matching = batch.filter(s =>
                            s && s.language && s.language.toLowerCase().indexOf(langLower) !== -1
                        );
                        matching.forEach(s => {
                            const key = s.url_resolved || s.url;
                            const exists = collected.some(c => (c.url_resolved || c.url) === key);
                            if (!exists) collected.push(s);
                        });
                        apiOffset += batch.length;
                    } catch(e) {
                        console.warn('[loadStationsFromAPI] 拉取失败 #' + attempts + ':', e.message);
                        break;
                    }
                }
                
                console.log('[loadStationsFromAPI] 语言=' + currentLanguage + ' 共收集到 ' + collected.length + ' 个匹配电台（' + attempts + ' 次请求）');
                
                if (collected.length > 0) {
                    if (isLoadMore) {
                        const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                        collected.forEach(s => {
                            const key = s.url_resolved || s.url;
                            if (!existingUrls.has(key)) {
                                stations.push(s);
                            }
                        });
                    } else {
                        stations = collected;
                    }
                    // 标记数据已按语言过滤，新闻/音乐页不再重复过滤
                    window._dataIsLangFiltered = true;
                }

                console.log('[loadStationsFromAPI] 语言=' + currentLanguage + ' 共收集到 ' + collected.length + ' 个匹配电台（' + attempts + ' 次请求）');
                currentOffset = apiOffset;
                // 语言数据成功时缓存到 localStorage（供离线/刷新时快速加载）；失败时保持旧缓存不动
                if (window._dataIsLangFiltered === true) {
                    _cacheLanguageStations();
                }
                // 如果用户在收藏页，不要覆写列表视图
                if (_currentPage !== 'favorites') {
                    displayStations(stations, true);
                }
                _recalcDelayStats();
                _isLangLoading = false;
                _refreshCategoryPages();  // 语言数据更新后刷新分类页
                return;
            }
            
            // 非语言筛选：原有逻辑（默认只加载在线电台）
            let url;
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                url = apiBase + '/stations?limit=100&rand=1&status=online&language=' + encodeURIComponent(currentLanguage);
            } else {
                url = apiBase + '/stations?limit=100&offset=' + currentOffset + '&status=online&sort=clickcount&order=desc';
            }
            console.log('[loadStationsFromAPI] 请求 API:', url);
            const response = await apiFetch(url, {}, 15000);
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            
            const json = await response.json();
            const apiStations = json.data || json;
            let validStations = apiStations;

            // 客户端二次过滤：兜底检查（服务端已用 ILIKE 模糊匹配）
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                const langLower = currentLanguage.toLowerCase();
                const beforeCount = validStations.length;
                validStations = validStations.filter(s =>
                    s && s.language && s.language.toLowerCase().indexOf(langLower) !== -1
                );
                if (validStations.length < beforeCount) {
                    console.warn('[loadStationsFromAPI] 客户端语言过滤：' + beforeCount + ' → ' + validStations.length + '（移除了' + (beforeCount - validStations.length) + '个不匹配的电台）');
                }
                // 过滤后按点击量降序排序
                validStations.sort(function(a, b) {
                    return (b.clickcount || 0) - (a.clickcount || 0);
                });
            }
            
            if (validStations.length > 0) {
                if (isLoadMore) {
                    // 追加模式：合并去重
                    const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                    validStations.forEach(s => {
                        const urlKey = s.url_resolved || s.url;
                        if (!existingUrls.has(urlKey)) {
                            stations.push(s);
                            existingUrls.add(urlKey);
                        }
                    });
                } else {
                    stations = validStations;
                }
                currentOffset += validStations.length;
                displayStations(stations, true);
                _recalcDelayStats();
                _refreshCategoryPages();
                // 缓存语言电台数据到 localStorage（供离线使用时快速加载）
                _cacheLanguageStations();
                console.log('✅ API 电台加载成功（' + validStations.length + '个，总计：' + stations.length + '个）');
                
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) {
                    statusEl.style.display = 'none';
                }
            }
        } catch (error) {
            _isLangLoading = false;  // 🔥 修复：错误时也释放锁，防止无限滚动卡死
            console.error('❌ API 加载失败:', error.message);
            const statusEl = document.getElementById('statusMessage');
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.style.background = '#fff3e0';
                statusEl.style.color = '#e65100';
                statusEl.innerHTML = window.t('networkErrorWithRetry', error.message) + '<button onclick="loadStationsFromAPI()" style="margin-left:8px;padding:4px 12px;border:none;border-radius:6px;background:#e65100;color:white;cursor:pointer;">' + window.t('retry') + '</button>';
            }
        }
    }


    // ============ 每日新台：拉取最新入库电台 ============
    async function loadNewStationsFromAPI() {
        // 注：不再依赖 _brServerStatus 的健康检测，直接 API 调用
        try {
            const apiBase = getApiUrl();
            const url = apiBase + '/stations/new?limit=30';
            console.log('[loadNewStationsFromAPI] 请求:', url);
            const response = await apiFetch(url, {}, 15000);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const json = await response.json();
            const newStations = json.data || json;
            if (newStations.length > 0) {
                stations = newStations;
                currentOffset = 0;
                displayStations(stations, true);
                _refreshCategoryPages();
                // 更新延迟统计
                _recalcDelayStats();
                console.log('[loadNewStationsFromAPI] ✅ 加载了 ' + newStations.length + ' 个新电台');
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) statusEl.style.display = 'none';
            } else {
                console.log('[loadNewStationsFromAPI] 暂无新电台数据');
                showStatusMsg('暂无新增电台', 3000);
            }
        } catch (error) {
            console.error('[loadNewStationsFromAPI] 加载失败:', error.message);
            showStatusMsg('加载新台失败: ' + error.message, 4000);
        }
    }


    // ============ 加载更多电台（分页）============
    window.loadMoreStations = async function() {
        // 收藏/排行/推荐页面不触发"更多"
        if (_currentPage === 'favorites' || _currentPage === 'ranking' || _currentPage === 'recommend') return;
        // 喜好排序模式：使用偏好 API 分页
        if (_isPreferenceMode) {
            console.log('[loadMoreStations] 推荐排序加载更多，offset=' + currentOffset);
            await _loadPreferenceSorted(true);
            return;
        }
        if (_isLangLoading) {
            // 等待锁释放，最多等 3 秒
            console.log('[loadMoreStations] 语言加载中，等待...');
            for (var w = 0; w < 30; w++) {
                await new Promise(function(r) { setTimeout(r, 100); });
                if (!_isLangLoading) break;
            }
            if (_isLangLoading) {
                console.log('[loadMoreStations] 等待超时，继续执行');
            }
        }
        if (currentSearchQuery) {
            // 搜索模式：从服务器搜索更多
            await bottomSearchStationsAPI(currentSearchQuery);
        } else {
            console.log('[loadMoreStations] 加载更多电台，offset=' + currentOffset);
            await loadStationsFromAPI(true);
        }
    };

    // ============ 渲染函数已移至 station-renderer.js ============
    //   updateStationHighlight, INVALID_FAVICON_PATTERNS, isValidFavicon,
    //   safeFaviconUrl, delayClass, displayStations, updateHeaderPlaceholder,
    //   startMarquee, markStationConnected, markStationInvalidIcon
    //   countryToFlag, heatLevel, formatClicks, renderStationItemHTML
    // ============ HLS 函数已移至 station-hls.js ============
    //   _CORS_BAD, _isCorsRestricted, _createHlsProxyLoader,
    //   _loadHlsViaProxy, _getFreshStationUrl, initHlsPlayback

async function playStation(index, isResume) { return window.PlayerCore.playStation(index, isResume); }
    function playNextStation() { return window.PlayerCore.playNextStation(); }
    function playPreviousStation() { return window.PlayerCore.playPreviousStation(); }
    function togglePlay() { return window.PlayerCore.togglePlay(); }

    // ============ D1 浮动播放详情页 ============
    const _sppState = { station: null, index: -1, opened: false, descCache: {}, recordTimer: null, observer: null };
    // 暴露 _sppState 给 player-core.js（引用传递，保持实时同步）
    window.__BR._sppState = _sppState;

    // ============ SPP 停留时长追踪（P0：浮动播放页 page_view）============
    var _sppViewOpenedAt = 0;   // 本次 SPP 打开时刻（0=未打开）
    function _markSppViewOpen() {
        if (!_sppState || !_sppState.station) return;
        _sppViewOpenedAt = Date.now();
    }
    // 结算并上报（关闭播放页/再次打开前调用），>=3 秒才记，避免抖动噪音
    function _settleSppView() {
        if (!_sppViewOpenedAt) return;
        var openedAt = _sppViewOpenedAt;
        _sppViewOpenedAt = 0;
        try {
            var sec = Math.round((Date.now() - openedAt) / 1000);
            if (sec < 3 || !_sppState || !_sppState.station) return;
            var st = _sppState.station;
            var sid = st.station_uuid || st.stationuuid || st.id || st.uuid || '';
            if (!sid) return;
            var title = String(st.name || 'Station').substring(0, 120);
            if (window.trackBehavior && window.trackBehavior.pageView) {
                window.trackBehavior.pageView('/station/' + sid, title, sec);
            }
        } catch (e) {}
    }

    function _computeRecommendations(station, limit) {
        if (!window.stations || !station) return [];
        const myTags = String(station.tags || '').split(',').map(function(t){return t.trim().toLowerCase();}).filter(Boolean);
        const myLang = (station.language || '').toLowerCase();
        const myCountry = (station.country || '').toLowerCase();
        const scored = [];
        const seen = new Set();
        for (let i = 0; i < window.stations.length; i++) {
            const s = window.stations[i];
            if (!s || s === station) continue;
            if (s.is_active === false) continue;
            seen.add(i);
            let score = 0;
            const sTags = String(s.tags || '').split(',').map(function(t){return t.trim().toLowerCase();}).filter(Boolean);
            let inter = 0;
            for (let k = 0; k < myTags.length; k++) { if (sTags.indexOf(myTags[k]) >= 0) inter++; }
            score += inter * 3;
            if (myLang && (s.language || '').toLowerCase() === myLang) score += 2;
            if (myCountry && (s.country || '').toLowerCase() === myCountry) score += 1;
            if (score > 0) scored.push({ s: s, i: i, score: score });
        }
        scored.sort(function(a, b){ return (b.score - a.score) || ((b.s.clickcount || 0) - (a.s.clickcount || 0)); });
        var mapped = scored.map(function(o){ return { station: o.s, index: o.i }; });
        // 兜底策略：用 limit 决定是否启用（_renderRecommendations 传 limit=0 为全部，传 12 为限制数）
        var need = (limit && limit > 0) ? limit : 12;
        if (mapped.length < need) {
            var existing = new Set(mapped.map(function(m) { return m.index; }));
            var fallback = [];
            // 兜底1: 名称关键词匹配（提取当前电台名称中的词语，找名称中包含相同词语的电台）
            var myNameWords = String(station.name || '').toLowerCase().split(/[\s,.\-–—/]+/).filter(function(w){return w.length > 1;});
            if (myNameWords.length > 0) {
                var nameScores = [];
                for (var i = 0; i < window.stations.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    var sName = (s.name || '').toLowerCase();
                    var nInter = 0;
                    for (var k = 0; k < myNameWords.length; k++) { if (sName.indexOf(myNameWords[k]) >= 0) nInter++; }
                    if (nInter > 0) nameScores.push({ station: s, index: i, score: nInter });
                }
                nameScores.sort(function(a, b) { return b.score - a.score; });
                for (var i = 0; i < nameScores.length && fallback.length < need - mapped.length; i++) {
                    fallback.push({ station: nameScores[i].station, index: nameScores[i].index });
                    existing.add(nameScores[i].index);
                }
            }
            // 兜底2: 同国家（仅当以上都不够时）
            if (myCountry && fallback.length < need - mapped.length) {
                for (var i = 0; i < window.stations.length && fallback.length < need - mapped.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    if ((s.country || '').toLowerCase() === myCountry) {
                        fallback.push({ station: s, index: i });
                        existing.add(i);
                    }
                }
            }
            // 兜底3: 同语言（最宽松的兜底）
            if (myLang && fallback.length < need - mapped.length) {
                for (var i = 0; i < window.stations.length && fallback.length < need - mapped.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    if ((s.language || '').toLowerCase() === myLang) {
                        fallback.push({ station: s, index: i });
                        existing.add(i);
                    }
                }
            }
            // 最终保底：取当前数据中热度最高的电台（至少有推荐，不是空列表）
            if (fallback.length < need - mapped.length) {
                var remaining = [];
                for (var i = 0; i < window.stations.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    fallback.push({ station: s, index: i });
                    if (fallback.length >= need) break;
                }
            }
            mapped = mapped.concat(fallback);
        }
        return mapped.slice(0, need);
    }

    // ===== 数据库相似推荐缓存（60s 内同电台不重复请求） =====
    var _dbRecCache = {};
    var _dbRecCacheTTL = 60 * 1000;
    var _dbRecInflight = {};

    /**
     * 从数据库搜索相似电台（新推荐策略，优先于本地计算）
     * 返回 Promise<Array<station>>，失败或空返回 []
     */
    function _fetchDbRecommendations(station) {
        var uuid = station && (station.station_uuid || station.station_id || station.id || '');
        if (!uuid) return Promise.resolve([]);
        var now = Date.now();
        var cached = _dbRecCache[uuid];
        if (cached && (now - cached.t) < _dbRecCacheTTL) return Promise.resolve(cached.list);
        // in-flight 复用：避免重试期间同一电台重复请求
        if (_dbRecInflight[uuid]) return _dbRecInflight[uuid];
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, 8000);
        var p = fetch(apiBase + '/stations/similar?station_uuid=' + encodeURIComponent(uuid) + '&limit=12', ctrl ? { signal: ctrl.signal, mode: 'cors' } : { mode: 'cors' })
            .then(function(r) {
                clearTimeout(timer);
                if (!r.ok) throw new Error('http ' + r.status);
                return r.json();
            })
            .then(function(d) {
                var list = (d && d.data) || [];
                _dbRecCache[uuid] = { t: Date.now(), list: list };
                return list;
            })
            .catch(function(e) {
                clearTimeout(timer);
                console.warn('[rec] 数据库相似推荐失败，降级本地:', e && e.message ? e.message : e);
                return [];
            })
            .finally(function() {
                delete _dbRecInflight[uuid];
            });
        _dbRecInflight[uuid] = p;
        return p;
    }

    /** 推荐区状态文案（加载中/暂无相似）。推荐区只承载「卡片」与「状态」两类内容，
     *  状态用纯文本节点表达，切换电台时先清空旧卡片，避免残留。 */
    function _setRecStatus(container, msg) {
        if (!container) return;
        var st = container.querySelector('.spp-rec-status');
        if (!st) {
            st = document.createElement('div');
            st.className = 'spp-rec-empty spp-rec-status';
        }
        st.textContent = msg;
        container.innerHTML = '';
        container.appendChild(st);
    }

    /** 渲染推荐项（items: [{station, index}]，index=-1 表示数据库候选，不在 window.stations 中） */
    function _renderRecItems(container, items) {
        if (!container) return;
        if (!items || !items.length) {
            _setRecStatus(container, (window.t ? window.t('sppNoSimilar') : '暂无相似电台'));
            return;
        }

        let html = '';
        items.forEach(function(r) {
            const st = r.station || {};
            const name = String(st.name || (window.t ? window.t('sppUnknown') : '电台')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
            // 延迟分类颜色小球（右上角）
            const delayMs = st.delay_ms || 0;
            const lastcheck = st.lastchecktime || '';
            const now = Date.now();
            const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
            const isFresh = checkAge < 36 * 3600 * 1000;
            const isOnline = isFresh && (st.lastcheckok === true || st.lastcheckok === 1);
            let dotCls = 'dot-gray';
            if (isOnline) {
                if (delayMs > 0 && delayMs < delayStats.p33) dotCls = 'dot-green';
                else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotCls = 'dot-orange';
                else dotCls = 'dot-red';
            } else if (isFresh && (st.lastcheckok === false || st.lastcheckok === 0)) {
                dotCls = 'dot-red';
            }
            const dotTitle = (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--');
            var flagText = st.countrycode || st.country ? (st.countrycode || st.country || '').substring(0, 2).toUpperCase() : '';
            var suid = st.station_uuid || st.station_id || st.id || '';
            html += '<button type="button" class="spp-rec-item" data-idx="' + r.index + '" data-uuid="' + (suid || '').replace(/"/g, '&quot;') + '">'
                + window._faviconImgTag(st.favicon, 'spp-rec-logo', '')
                + _buildTimeSegmentBar(st)
                + '<span class="spp-rec-name-wrap"><span class="spp-rec-name">' + name + '</span></span>'
                + '<span class="spp-rec-meta">'
                + (flagText ? '<span class="spp-rec-flag">' + flagText + '</span>' : '')
                + '<span class="spp-rec-dot ' + dotCls + '" title="' + dotTitle + '"></span>'
                + '</span>'
                + '</button>';
        });
        container.innerHTML = html;
        Array.prototype.forEach.call(container.querySelectorAll('.spp-rec-item'), function(btn) {
            btn.addEventListener('click', function() {
                const idx = parseInt(btn.getAttribute('data-idx'), 10);
                if (!isNaN(idx) && idx >= 0) {
                    // 本地候选：按 window.stations 索引播放
                    if (typeof window.playStation === 'function') {
                        window.playStation(idx);
                        setTimeout(function() {
                            if (window.stations && window.stations[idx]) window.openStationPlayerPage(window.stations[idx], idx);
                        }, 350);
                    }
                    return;
                }
                // 数据库候选（不在 window.stations 中）：按 uuid 在 stations 里找，找不到则 URL 直连
                const suid = btn.getAttribute('data-uuid') || '';
                let found = -1;
                for (let i = 0; i < (window.stations || []).length; i++) {
                    const s = window.stations[i];
                    if (s && suid && (s.station_uuid === suid || s.station_id === suid || String(s.id) === suid)) {
                        found = i; break;
                    }
                }
                if (found >= 0) {
                    if (typeof window.playStation === 'function') {
                        window.playStation(found);
                        setTimeout(function() {
                            if (window.stations && window.stations[found]) window.openStationPlayerPage(window.stations[found], found);
                        }, 350);
                    }
                } else if (typeof window.playStationByUrl === 'function') {
                    // 从 items 中找到该候选 station 的完整对象
                    let target = null;
                    items.forEach(function(r) {
                        const st = r.station || {};
                        if (!target && suid && (st.station_uuid === suid || st.station_id === suid || String(st.id) === suid)) target = st;
                    });
                    if (target) {
                        const url = target.url_resolved || target.url || '';
                        if (url) window.playStationByUrl(url, target.name, target.favicon, suid, target);
                    }
                }
            });
        });
    }

    /** 本地兜底推荐：基于 window.stations 计算相似（原算法） */
    function _renderLocalRecommendations(container, station) {
        const recs = _computeRecommendations(station, 0);
        _renderRecItems(container, recs);
    }

    /** 切换电台时刷新播放详情页（不重置滚动位置，不重新打开） */
    window._refreshStationPlayerPage = function(station) {
        if (!station) return;
        _sppState.station = station;
        // 更新头部信息
        var logo = document.getElementById('sppLogo');
        if (logo) {
            logo.classList.remove('spinning');
            window._faviconBindImg(logo, station.favicon);
        }
        var nameEl = document.getElementById('sppName');
        if (nameEl) nameEl.textContent = station.name || (window.t ? window.t('unknownStation') : '电台');
        if (window.renderHqBadge) window.renderHqBadge(station);
        var flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(station.countrycode || '') : '';
        var locParts = [];
        if (flag) locParts.push(flag);
        if (station.country) locParts.push(station.country);
        if (station.language) locParts.push('\ud83c\udf10 ' + station.language);
        var locEl = document.getElementById('sppLoc');
        if (locEl) locEl.textContent = locParts.join('  ') || '\u2014';
        _fillMeta(station);
        _loadDescription(station);
        _updateSppRecordBtn(station);
        _updateSppPlayBtn();
        _syncAllFavButtons();
        // 刷新相似推荐
        _renderSppRecWithRetry(station);
    };

    /** 推荐渲染入口：优先数据库搜索，失败/空则本地兜底 */
    function _renderRecommendations(container, station) {
        if (!container) return;
        var uuid = station && (station.station_uuid || station.station_id || station.id || '');
        if (!uuid) {
            _renderLocalRecommendations(container, station);
            return;
        }
        // 先显示加载中，避免闪烁；同一电台的秒级重试不再重复显示（否则会清掉刚渲染的卡片）
        if (container.getAttribute('data-rec-target') !== uuid) {
            container.setAttribute('data-rec-target', uuid);
            _setRecStatus(container, (window.t ? window.t('loading') : '加载中...'));
        }
        _fetchDbRecommendations(station).then(function(dbList) {
            if (!container || !container.isConnected) return;
            if (dbList && dbList.length) {
                // 数据库候选 index 标记 -1，点击时走 uuid 定位/URL 直连
                container.setAttribute('data-rec-source', 'db');
                container.setAttribute('data-rec-station', uuid);
                const items = dbList.map(function(s) { return { station: s, index: -1 }; });
                _renderRecItems(container, items);
            } else {
                container.removeAttribute('data-rec-source');
                _renderLocalRecommendations(container, station);
            }
        }).catch(function() {
            if (!container || !container.isConnected) return;
            container.removeAttribute('data-rec-source');
            _renderLocalRecommendations(container, station);
        });
    }

    /** 带重试的推荐渲染：优先数据库（不依赖 stations），本地兜底需 stations 就绪 */
    function _renderSppRecWithRetry(station, attempt) {
        if (!attempt) attempt = 0;
        var container = document.getElementById('sppRecommend');
        if (!container) return;
        // 切换电台时清除旧缓存标记，让新电台的推荐正常加载
        var curUuid = (station && (station.station_uuid || station.station_id || station.id || '')) || '';
        if (container.getAttribute('data-rec-source') === 'db' &&
            container.getAttribute('data-rec-station') !== curUuid) {
            container.removeAttribute('data-rec-source');
            container.removeAttribute('data-rec-station');
        }
        _renderRecommendations(container, station);
        // 本地兜底依赖 stations：未加载完则延后重试（数据库结果先到就跳过）
        if (!(window.stations && window.stations.length > 500)) {
            if (attempt < 5) {
                setTimeout(function() {
                    // 用户已切到别的电台：放弃这条重试链，否则旧电台的推荐会盖掉当前电台的
                    var cur = _sppState && _sppState.station;
                    var liveUuid = (cur && (cur.station_uuid || cur.station_id || cur.id || '')) || '';
                    if (liveUuid !== curUuid) return;
                    _renderSppRecWithRetry(station, attempt + 1);
                }, 1000);
            } else {
                _renderRecommendations(container, station);
            }
        }
    }

    function _buildFallbackDesc(station, lang) {
        // 优先复用预生成的 AI 简介（但要确保不是服务端字段拼接文本，且与当前界面语言匹配）
        if (station && station.ai_description) {
            var _ai = station.ai_description;
            if (!/，来自.+电台，标签:/.test(_ai) && !/, a .* radio station from .*\. Tags:/i.test(_ai)) {
                // 语言匹配检测：中文模式只复用含中文的简介，英文模式只复用不含中文的简介，
                // 防止上次语言请求写入的旧简介被错误复用（如从英文切回中文后误显示英文简介）
                var _hasZh = /[\u4e00-\u9fa5]/.test(_ai);
                if ((lang === 'zh' && _hasZh) || (lang !== 'zh' && !_hasZh)) {
                    return _ai;
                }
            }
        }
        if (!station) return lang === 'en' ? 'No description' : '暂无简介';
        const name = station.name || station.station_name || '';
        const country = station.country || '';
        const language = station.language || '';
        const tags = station.tags || '';
        if (lang === 'en') {
            var enParts = [];
            if (name && country) {
                enParts.push('Tune in to ' + name + ', broadcasting live from ' + country + '.');
            } else if (name) {
                enParts.push('Tune in to ' + name + '.');
            } else if (country) {
                enParts.push('A live broadcast from ' + country + '.');
            }
            if (language) {
                var langArr = language.split(/[,，\s]+/).filter(Boolean);
                if (langArr.length === 1) {
                    enParts.push('Programming in ' + langArr[0] + '.');
                } else if (langArr.length > 1) {
                    enParts.push('Multilingual programming in ' + langArr.join(', ') + '.');
                }
            }
            if (tags) {
                var tagArr = tags.split(/[,，\s]+/).filter(Boolean);
                if (tagArr.length <= 3) {
                    enParts.push('Featuring ' + tagArr.join(', ') + '.');
                } else {
                    enParts.push('Featuring ' + tagArr.slice(0, 3).join(', ') + ' and more.');
                }
            }
            return enParts.length ? enParts.join(' ') : 'No description.';
        }
        var zh = [];
        if (name) {
            if (country) zh.push('您现在收听的《' + name + '》来自' + country);
            else zh.push('您现在收听的是' + name);
        } else if (country) {
            zh.push('来自' + country + '的电台');
        }
        if (language) {
            if (zh.length) zh.push('，使用' + language + '等语言');
            else zh.push('使用' + language + '等语言');
        }
        if (tags) {
            if (zh.length) zh.push('，主要播放' + tags + '等内容');
        }
        if (zh.length) zh.push('。');
        else zh.push('暂无简介。');
        return zh.join('');
    }

    // 清理 AI 简介中残留的 sep 分隔符变体（---sep---、——sep---、--sep-- 等），替换为换行
    function _cleanSepNoise(text) {
        if (!text) return text;
        var t = String(text);
        t = t.replace(/[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}/gi, '\n');
        // 兜底：行首/行尾孤立的 sep--- 样式残留
        t = t.replace(/^\s*sep\s*[-—–－]{1,5}\s*$/gim, '\n');
        t = t.replace(/^\s*[-—–－]{1,5}\s*sep\s*$/gim, '\n');
        return t;
    }

    function _setDescText(text) {
        const descEl = document.getElementById('sppDesc');
        if (!descEl) return;
        descEl.textContent = _cleanSepNoise(text);
    }

    function _loadDescription(station) {
        const descEl = document.getElementById('sppDesc');
        if (!descEl) return;
        const lang = (typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh') || 'zh';
        const uuid = station.station_uuid || station.stationuuid || station.id;
        const cacheKey = uuid ? (uuid + '_' + lang) : null;

        // 1) 有缓存直接返回
        if (cacheKey && _sppState.descCache[cacheKey]) { _setDescText(_sppState.descCache[cacheKey]); return; }

        // 2) 先显示基础简介（纯字段展示，AI 不可用时兜底）
        const fallbackText = _buildFallbackDesc(station, lang);
        _setDescText(fallbackText);

        // 3) 无 uuid 无法请求 AI，到此为止
        if (!uuid) return;

        // 4) 后台请求 AI 简介（只接受 source=ai 的响应，跳过服务端字段拼接的 fallback）
        var _reqUuid = uuid;
        var _fetchFn = (typeof window.fetchWithTimeout === 'function') ? window.fetchWithTimeout : window.fetch;
        var _apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
        _fetchFn(_apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + lang, 35000)
            .then(function(resp){ if(!resp.ok) throw new Error('http '+resp.status); return resp.json(); })
            .then(function(data){
                var curStation = _sppState.station;
                var curUuid = curStation ? String(curStation.station_uuid || curStation.stationuuid || curStation.id) : '';
                if (curUuid !== String(_reqUuid)) return;
                // 只接受真正的 AI 简介，忽略服务端字段拼接的 fallback
                if (data.source === 'fallback') return;
                const text = data.description || data.ai_description || data.text || '';
                // 二次兜底：检测文本是否仍是服务端字段拼接的模式（服务端可能未返回 source=fallback）
                if (/，来自.+电台，标签:/.test(text) || /, a .* radio station from .*\. Tags:/i.test(text)) return;
                // 语言校验：防止模型偶尔跑偏或缓存串语言（按中文字符占比判断主体语言）
                // zh 模式要求中文字符占主体（占比 >= 30%），避免英文简介混入个别中文（如电台名）被放行
                var _zhChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
                var _totalChars = text.length || 1;
                var _zhRatio = _zhChars / _totalChars;
                if (lang === 'zh' && _zhRatio < 0.3) return;
                if (lang !== 'zh' && _zhRatio >= 0.3) return;
                if (text) {
                    _setDescText(text);
                    if (cacheKey) _sppState.descCache[cacheKey] = text;
                    // 同步到 station 对象，供分享链接复用
                    if (curStation) curStation.ai_description = text;
                }
            })
            .catch(function(){});
    }

    // 播放条收藏按钮（在 HTML 中通过 onclick 调用）
window.sppMiniToggleFav = function() {
    if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
        window._toggleStationFavorite(_sppState.station, null);
        _syncAllFavButtons();
    }
};

// 浮动页电台信息表已移除（用户需求），保留签名以免改动调用点
    function _fillMeta(station) {
        return;
    }
    function _syncAllFavButtons() {
        const btn = document.getElementById('sppFavBtn');
        const miniBtn = document.getElementById('sppMiniFavBtn');
        if (!btn && !miniBtn) { console.log('[FavSync] 两个按钮都找不到'); return; }
        const st = _sppState.station;
        if (!st) { console.log('[FavSync] _sppState.station 为空'); return; }
        const isFav = favorites && favorites.some(function(f){ 
            return f.url === st.url || f.url_resolved === st.url_resolved; 
        });
        console.log('[FavSync] isFav=' + isFav + ' st.url=' + st.url + ' totalFavs=' + (favorites ? favorites.length : 0));
        const label = document.getElementById('sppFavLabel');
        if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppFav') : '收藏');
        // 星形图标一律由 CSS(.is-favorite) 控制填充：
        // 早前用 textContent 写 '★'/'☆' 会把 <svg> 整个替换成文字，图标从此再也不受控。
        if (btn) btn.classList.toggle('is-favorite', isFav);
        if (miniBtn) {
            miniBtn.classList.toggle('is-favorite', isFav);
            console.log('[FavSync] sppMiniFavBtn 已更新, isFav=' + isFav);
        } else {
            console.log('[FavSync] sppMiniFavBtn 未找到!');
        }
        // 强制重绘，确保 WebView 渲染（双保险）
        if (miniBtn) void miniBtn.offsetWidth;
    }
    window._syncAllFavButtons = _syncAllFavButtons;

    function _updateSppPlayBtn() {
        const page = document.getElementById('stationPlayerPage');
        const btn = document.getElementById('sppPlayBtn');
        if (!btn) return;
        const playIcon = document.getElementById('playIcon');
        const playing = !!(playIcon && playIcon.classList.contains('playing'));
        const icon = btn.querySelector('.spp-action-icon');
        const label = btn.querySelector('.spp-action-label');
        if (icon && icon.tagName === 'svg') {
            icon.innerHTML = playing
                ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
        }
        label.textContent = (typeof window.t === 'function' ? window.t(playing ? 'sppPause' : 'sppPlay') : (playing ? '暂停' : '播放'));
        if (page) page.classList.toggle('playing', playing);
    }

    function _updateSppRecordBtn(station) {
        const btn = document.getElementById('sppRecordBtn');
        if (!btn || !station) return;
        const label = document.getElementById('sppRecordLabel');
        const icon = btn.querySelector('.spp-action-icon');
        let isCached = false, isCaching = false;
        
        if (typeof window.getCacheInfo === 'function') isCached = !!window.getCacheInfo(station);
        if (window._brCachingStations) {
            const id = station.stationuuid || station.id || station.url_resolved || station.url || station.name;
            isCaching = !!window._brCachingStations[id];
        }
        if (isCaching) {
            btn.classList.add('recording');
            if (icon && icon.tagName === 'svg') {
                icon.innerHTML = '<rect x="6" y="6" width="12" height="12"></rect>';
            }
            if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppStopDownload') : '停止下载');
        }
        else {
            btn.classList.remove('recording');
            if (icon && icon.tagName === 'svg') {
                icon.innerHTML = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>';
            }
            if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppDownload') : '下载');
        }
    }

    function _bindSppEvents() {
        const page = document.getElementById('stationPlayerPage');
        if (!page || page._sppBound) return;
        page._sppBound = true;

        document.getElementById('sppClose').addEventListener('click', function(){ window.closeStationPlayerPage(); });
        document.getElementById('sppFavBtn').addEventListener('click', function(e){
            e.stopPropagation();  // 防止冒泡到页面触摸事件
            if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
                window._toggleStationFavorite(_sppState.station, null);
                _syncAllFavButtons();
            }
        });
        document.getElementById('sppPlayBtn').addEventListener('click', function(){
            if (typeof window.togglePlay === 'function') window.togglePlay();
            setTimeout(_updateSppPlayBtn, 250);
        });
        document.getElementById('sppShareBtn').addEventListener('click', function(){
            if (typeof window.shareCurrentStation === 'function') window.shareCurrentStation();
        });
        document.getElementById('sppRecordBtn').addEventListener('click', function(e){
            if (_sppState.index < 0) {
                if (typeof window.showStatusMsg === 'function') window.showStatusMsg(window.t('cannotDownload'));
                return;
            }
            
            // 检查是否正在下载
            var stationId = _sppState.station ? (_sppState.station.station_uuid || _sppState.station.uuid || _sppState.station.id || _sppState.station.name) : null;
            if (stationId && window._brCachingStations && window._brCachingStations[stationId]) {
                // 正在下载中，停止下载
                if (typeof window.stopCaching === 'function') {
                    window.stopCaching(_sppState.index, false);
                }
                return;
            }
            
            // 开始下载 - 显示时长选择器（skipCachedCheck=true 不弹出菜单）
            window.showCachePicker(e, _sppState.index, false, true);
        });

        // 同步播放图标状态 → 更新浮动页播放按钮 / 均衡器
        const playIcon = document.getElementById('playIcon');
        if (playIcon && !_sppState.observer) {
            _sppState.observer = new MutationObserver(function(){ _updateSppPlayBtn(); });
            _sppState.observer.observe(playIcon, { attributes: true, attributeFilter: ['class'] });
        }

        // 手势收起（grabber 区域）：下滑或上滑超过阈值皆收起（底部抽屉：下滑为自然收起方向）
        const grabber = document.getElementById('sppGrabber');
        let startY = 0, dy = 0, dragging = false;
        grabber.addEventListener('touchstart', function(e){ startY = e.touches[0].clientY; dy = 0; dragging = true; page.style.transition = 'none'; }, { passive: true });
        grabber.addEventListener('touchmove', function(e){ if (!dragging) return; dy = e.touches[0].clientY - startY; page.style.transform = 'translateY(' + dy + 'px)'; }, { passive: true });
        grabber.addEventListener('touchend', function(){ if (!dragging) return; dragging = false; page.style.transition = ''; page.style.transform = ''; if (Math.abs(dy) > 120) { window.closeStationPlayerPage(); } else { page.classList.add('open'); } });

        // body 区域手势：顶部下滑 或 底部上滑 → 收起页面（底部抽屉：顶部下滑为自然收起方向）
        // 触发条件：内容滚到顶（或不足一屏）手指下滑，或滚到底手指继续上滑
        const sppBody = document.getElementById('sppBody');
        let bStartY = 0, bDy = 0, bDragging = false, bActiveDir = 0;
        sppBody.addEventListener('touchstart', function(e){
            bStartY = e.touches[0].clientY;
            bDy = 0;
            bDragging = false;
            bActiveDir = 0;
        }, { passive: true });
        sppBody.addEventListener('touchmove', function(e){
            var y = e.touches[0].clientY;
            var dy = y - bStartY;
            var atTop = sppBody.scrollTop <= 2;
            var atBottom = sppBody.scrollTop + sppBody.clientHeight >= sppBody.scrollHeight - 2;
            if (!bDragging) {
                // 未激活：顶部下滑 或 底部上滑 → 激活收起手势（下滑为底部抽屉的自然收起方向）
                if ((atTop && dy > 0) || (atBottom && dy < 0)) {
                    bDragging = true;
                    bActiveDir = dy > 0 ? 1 : -1;   // 记录激活方向，用于判定后续反向退出（避免内容一屏时 atTop/atBottom 同时成立导致误退出）
                    bStartY = y;            // 以当前位置为起点，避免位移跳变
                    bDy = 0;
                    page.style.transition = 'none';
                } else {
                    return;                 // 内容可滚动：保持正常滚动
                }
            }
            bDy = e.touches[0].clientY - bStartY;
            // 方向与激活方向相反 → 放弃收起，恢复滚动
            if ((bActiveDir === 1 && bDy < 0) || (bActiveDir === -1 && bDy > 0)) {
                bDragging = false;
                page.style.transition = '';
                page.style.transform = '';
                return;
            }
            e.preventDefault();
            page.style.transform = 'translateY(' + bDy + 'px)';
        }, { passive: false });
        sppBody.addEventListener('touchend', function(){
            if (!bDragging) return;
            bDragging = false;
            page.style.transition = '';
            page.style.transform = '';
            if (Math.abs(bDy) > 120) { window.closeStationPlayerPage(); } else { page.classList.add('open'); }
        });

        // 屏幕边缘向内滑动收起（左边缘→右滑 / 右边缘→左滑）
        const EDGE = 30; // 边缘检测宽度 px
        let eStartX = 0, eStartY = 0, eDx = 0, eEdge = null, eDragging = false;
        page.addEventListener('touchstart', function(e){
            if (e.touches.length !== 1) return;
            const x = e.touches[0].clientX;
            const sw = window.innerWidth;
            if (x < EDGE) { eEdge = 'left'; }
            else if (x > sw - EDGE) { eEdge = 'right'; }
            else { eEdge = null; return; }
            eStartX = x; eStartY = e.touches[0].clientY; eDx = 0; eDragging = true;
            page.style.transition = 'none';
        }, { passive: true });
        page.addEventListener('touchmove', function(e){
            if (!eDragging || !eEdge) return;
            const dx = e.touches[0].clientX - eStartX;
            const dy = e.touches[0].clientY - eStartY;
            // 如果垂直滑动大于水平，说明用户在滚动页面，不拦截
            if (Math.abs(dy) > Math.abs(dx) * 1.2) { eDragging = false; return; }
            // 左边缘必须向右滑，右边缘必须向左滑
            if ((eEdge === 'left' && dx < 0) || (eEdge === 'right' && dx > 0)) { eDragging = false; return; }
            eDx = dx;
            e.preventDefault();
            const shift = Math.abs(dx);
            page.style.transform = 'translateX(' + dx + 'px)';
            page.style.opacity = String(1 - shift / 300);
        }, { passive: false });
        page.addEventListener('touchend', function(){
            if (!eDragging) return;
            eDragging = false;
            page.style.transition = '';
            page.style.transform = '';
            page.style.opacity = '';
            if (Math.abs(eDx) > 100) { window.closeStationPlayerPage(); } else { page.classList.add('open'); }
        });

        // 迷你条事件已移至 _showSppMini 中绑定
    }

    function _showSppMini() {
        const mini = document.getElementById('sppMini');
        if (!mini || !_sppState.station) return;
        const st = _sppState.station;
        const logo = document.getElementById('sppMiniLogo');
        if (logo) {
            window._faviconBindImg(logo, st.favicon);
        }
        const txt = document.getElementById('sppMiniText');
        if (txt) txt.textContent = st.name || st.title || st.stationName || st.station_name || (window.t ? window.t('unknownStation') : '电台');
        // 切台时清除副标题（防止残留上一台的流元数据）
        const sub = document.getElementById('sppMiniSub');
        if (sub) sub.textContent = '';
        _syncMiniSubState();
        _syncAllFavButtons();
        // 事件绑定：首次显示迷你条时绑定
        // 展开箭头 → 单击打开浮动页
        // 迷你条主体 → 双击打开浮动页，单击切换播放/暂停
        if (!mini._sppBound) {
            mini._sppBound = true;
            var _miniClickTimer = null;
            mini.addEventListener('click', function(e){
                // 播放/暂停按钮：点击多半落在按钮内部的 <svg>/<polygon> 上，
                // 旧代码用 e.target.classList.contains('spp-mini-playbtn') 判定必然落空，
                // 于是掉进下面的"双击展开"分支——单击延迟 300ms，连点两次反而弹出浮动页。
                // 必须用 closest 归一化到按钮本身，并阻断冒泡，不再参与双击手势。
                if (e.target.closest && e.target.closest('.spp-mini-playbtn')) {
                    e.stopPropagation();
                    var idx = _sppState.index;
                    if (typeof idx === 'number' && idx >= 0) {
                        playStation(idx);
                    } else if (typeof window.togglePlay === 'function') {
                        window.togglePlay();
                    }
                    return;
                }
                // 收藏星星点击（同上，closest 判定，避免点到 svg 时误触发播放/暂停）
                if (e.target.closest && e.target.closest('.spp-mini-favbtn')) {
                    e.stopPropagation();
                    if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
                        window._toggleStationFavorite(_sppState.station, null);
                        _syncAllFavButtons();
                    }
                    return;
                }
                // 展开箭头单击直接打开
                if (e.target.closest('.spp-mini-expand')) {
                    if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
                    return;
                }
                // 双击检测（300ms 内两次单击视为双击，打开浮动页）
                if (_miniClickTimer) {
                    clearTimeout(_miniClickTimer);
                    _miniClickTimer = null;
                    if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
                } else {
                    _miniClickTimer = setTimeout(function(){
                        _miniClickTimer = null;
                        // 超时未双击 → 切换播放/暂停
                        var idx = _sppState.index;
                        if (typeof idx === 'number' && idx >= 0) {
                            playStation(idx);
                        }
                    }, 300);
                }
            });
            // 监听 playIcon 的 playing 状态，同步到迷你条
            var _playIcon = document.getElementById('playIcon');
            if (_playIcon) {
                var _miniObserver = new MutationObserver(function(){
                    var playing = _playIcon.classList.contains('playing');
                    mini.classList.toggle('playing', playing);
                    var btn = document.getElementById('sppMiniPlayBtn');
                    if (btn) {
                        var svg = btn.querySelector('svg');
                        if (svg) {
                            svg.innerHTML = playing
                                ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                                : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
                        }
                    }
                });
                _miniObserver.observe(_playIcon, { attributes: true, attributeFilter: ['class'] });
                // 初始同步
                var playing = _playIcon.classList.contains('playing');
                mini.classList.toggle('playing', playing);
                var btn = document.getElementById('sppMiniPlayBtn');
                if (btn) {
                    var svg = btn.querySelector('svg');
                    if (svg) {
                        svg.innerHTML = playing
                            ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                            : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
                    }
                }
            }
        }
        // 固定头部高度变化后更新占位
        if (typeof window.updateHeaderPlaceholder === 'function') window.updateHeaderPlaceholder();
    }

    // 对外暴露 showSppMini，供 station-renderer.js 的 markStationConnected 调用
    window.showSppMini = _showSppMini;

    /** 同步迷你条状态（保留接口，供外部调用） */
    function _syncMiniSubState() {
        // 滚动动画始终运行，不再依赖 has-sub 控制
    }
    window._syncMiniSubState = _syncMiniSubState;

    // 监听副标题变化：任何路径（EPG 轮询 / ICY 元数据 / Java 推送）写入时都能同步状态
    function _watchMiniSub() {
        const sub = document.getElementById('sppMiniSub');
        if (!sub || sub._subWatched) return;
        sub._subWatched = true;
        _syncMiniSubState();
        new MutationObserver(function(){
            _syncMiniSubState();
        }).observe(sub, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['textContent'] });
    }
    // DOM 就绪后启动监听（迷你条元素在 index.html 中始终存在）
    if (document.getElementById('sppMiniSub')) {
        _watchMiniSub();
    } else {
        document.addEventListener('DOMContentLoaded', _watchMiniSub);
    }

    /** 接收 Java 侧推送的当前歌曲/节目名 — 显示在电台名下方副标题 */
    window.updateNowPlaying = function(title) {
        if (!title) return;
        var sub = document.getElementById('sppMiniSub');
        if (sub) {
            sub.textContent = title;
        }
        _syncMiniSubState();
    };

    function _hideSppMini() {
        const mini = document.getElementById('sppMini');
        if (!mini) return;
        mini.classList.remove('playing');
        // 恢复品牌文案
        const txt = document.getElementById('sppMiniText');
        if (txt) {
            var lang = typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh';
            txt.textContent = lang === 'en' ? 'Breeze Radio Hear the World' : '寰宇听风，畅听世界';
        }
        // 绝不能写 textContent：那会把按钮内的 <svg> 整个替换成文字，
        // 之后 _showSppMini / MutationObserver 里的 btn.querySelector('svg') 恒为 null，图标再也无法更新。
        const btn = document.getElementById('sppMiniPlayBtn');
        if (btn) {
            const svg = btn.querySelector('svg');
            if (svg) svg.innerHTML = '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
        }
        const logo = document.getElementById('sppMiniLogo');
        if (logo) logo.src = 'app-icon.png';
        // 固定头部高度还原后更新占位
        setTimeout(function() {
            if (typeof window.updateHeaderPlaceholder === 'function') window.updateHeaderPlaceholder();
        }, 50);
    }

    // 供 i18n 模块在语言切换时刷新浮动页动态按钮（播放/录音/收藏）文案
    window._refreshSppLabels = function() {
        _updateSppPlayBtn();
        _syncAllFavButtons();
        if (_sppState && _sppState.station) _updateSppRecordBtn(_sppState.station);
    };
    // 供 i18n 模块在语言切换时重新拉取对应语种的简介（descCache 按 lang 分键，不会命中旧语种）
    window._refreshSppDesc = function() {
        if (_sppState && _sppState.station) _loadDescription(_sppState.station);
    };


    window.openStationPlayerPage = function(station, index) {
        if (!station) return;
        _settleSppView();  // P0：上次 SPP 未关闭则先结算（兜底）
        _sppState.station = station;
        _sppState.index = (typeof index === 'number') ? index : -1;
        _markSppViewOpen();  // P0 埋点：开始计时浮动播放页停留

        const page = document.getElementById('stationPlayerPage');
        if (!page) return;

        // 全屏 modal：覆盖整个视口
        page.style.top = '0';

        const logo = document.getElementById('sppLogo');
        if (logo) {
            logo.classList.remove('spinning');
            window._faviconBindImg(logo, station.favicon);
        }
        document.getElementById('sppName').textContent = station.name || (window.t ? window.t('unknownStation') : '电台');
        if (window.renderHqBadge) window.renderHqBadge(station);
        const flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(station.countrycode || '') : '';
        const locParts = [];
        if (flag) locParts.push(flag);
        if (station.country) locParts.push(station.country);
        if (station.language) locParts.push('🌐 ' + station.language);
        document.getElementById('sppLoc').textContent = locParts.join('  ') || '—';

        _fillMeta(station);
        _loadDescription(station);
        _renderSppRecWithRetry(station);
        _updateSppRecordBtn(station);
        _updateSppPlayBtn();
        _syncAllFavButtons();

        page.classList.remove('hidden');
        page.setAttribute('aria-hidden', 'false');
        if (!_sppState.opened) { void page.offsetWidth; }  // 强制 reflow，确保滑入动画
        page.classList.add('open');
        _sppState.opened = true;

        // 回到顶端（点击相似推荐重开时，重置滚动位置）
        const body = document.getElementById('sppBody');
        if (body) body.scrollTop = 0;

        if (_sppState.recordTimer) clearInterval(_sppState.recordTimer);
        _sppState.recordTimer = setInterval(function(){ if (_sppState.station) _updateSppRecordBtn(_sppState.station); }, 2000);

        _bindSppEvents();
    };

    window.closeStationPlayerPage = function() {
        const page = document.getElementById('stationPlayerPage');
        if (!page || !_sppState.opened) return;
        _settleSppView();  // P0 埋点：结算浮动播放页停留时长并上报
        page.classList.remove('open');
        _sppState.opened = false;
        if (_sppState.recordTimer) { clearInterval(_sppState.recordTimer); _sppState.recordTimer = null; }
        setTimeout(function(){ page.classList.add('hidden'); page.setAttribute('aria-hidden', 'true'); }, 340);
        // 收起后收缩为迷你滚动字幕
        _showSppMini();
    };
    window.isStationPlayerOpen = function() { return _sppState && _sppState.opened === true; };

    // 剥净路由前缀：exoplayer:// -> 可选一层 direct:// / tencent:// -> 真实 HTTP URL。
    // 单一职责，供 playStationByUrl / playDirectUrl 复用（与 cache-system.js getRealAudioUrl 同范式）。
    function _stripRoutePrefix(u) {
        if (!u) return '';
        return String(u)
            .replace(/^exoplayer:\/\/(?:direct:\/\/|tencent:\/\/)?/, '')
            .replace(/^(?:direct:\/\/|tencent:\/\/)+/, '');
    }

    /**
     * 通过 URL 查找电台并播放（供收听历史/我的收听点击使用）
     */
    window.playStationByUrl = function(url, name, favicon, stationId, extra) {
        if (!url) return;
        // 调用方可能传入带路由前缀的地址（exoplayer://[direct://|tencent://]<真实URL>）。
        // 这里先剥净，否则既匹配不上 stations、又会被 playDirectUrl 原样入库，形成脏 url。
        url = _stripRoutePrefix(url);
        for (var i = 0; i < stations.length; i++) {
            var s = stations[i];
            if (s.url_resolved === url || s.url === url) {
                // 历史直连/旧数据可能残缺（缺 favicon、delay_ms、countrycode 等），
                // 用调用方携带的完整元数据现场补全后再播放，保证后续收藏/历史字段完整
                if (extra && typeof extra === 'object') {
                    _mergeStationFields(s, extra);
                }
                playStation(i);
                return;
            }
        }
        // 没找到 → 用 URL 直接播放（extra 携带完整元数据时一并保存，避免收藏缺图标/延迟）
        console.warn('[playStationByUrl] 电台不在列表中，直接播放:', (url || '').substring(0, 80));
        window.playDirectUrl(url, name, favicon, stationId, extra);
    };

    /**
     * 从卡片内嵌的 data-station JSON 还原完整电台对象并播放（播放/收藏同源）。
     * 分类网格、探索网格、磁贴、推荐、场景歌单等卡片统一入口：
     * - 有内嵌 JSON → 用其完整字段（含 stations 命中时现场补全残缺索引对象）
     * - 无内嵌 JSON（老页面）→ 回退到 data-* 属性路径
     */
    // ============ 播放列表：按"栏目(板块)"聚合 ============
    // 仅当用户点击某栏目里的电台时，才把播放列表替换为该栏目；仅浏览/加载某页不更新播放列表。
    function _collectStationsFromContainer(container) {
        if (!container || !container.querySelectorAll) return [];
        var nodes = container.querySelectorAll('[data-station]');
        var seen = (typeof Set !== 'undefined') ? new Set() : null;
        var list = [];
        for (var i = 0; i < nodes.length; i++) {
            var raw = nodes[i].getAttribute('data-station');
            if (!raw) continue;
            if (raw.indexOf('&') >= 0) raw = raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
            var st = null;
            try { st = JSON.parse(raw); } catch (e) { continue; }
            if (!st) continue;
            var k = st.id || st.station_uuid || st.station_id || st.url_resolved || st.url || ('i' + i);
            if (seen) { if (seen.has(k)) continue; seen.add(k); }
            list.push(st);
            if (list.length >= 8000) break;
        }
        return list;
    }

    // 点某栏目里的电台：把播放列表替换为该栏目(板块)的电台列表。
    function _applyColumnFromEl(el) {
        if (!el || !el.closest) return;
        var list = null;
        // 0) 收藏分组（含「全部电台」ALL_ID）：点分组内电台 → 播放列表=该分组，耳机/通知栏在组内环绕
        var _fg = el.closest('[data-group-id]');
        if (_fg) {
            var _gid = _fg.getAttribute('data-group-id');
            if (_gid && window.FavGroups && window.FavGroups.getGroupStations) {
                var _gst = window.FavGroups.getGroupStations(_gid);
                if (_gst && _gst.length) list = _gst;
            }
        }
        // 1) 分类页：瓦片展开面板 = 一个栏目，数据挂在面板容器 _tileStations
        var tilePanel = el.closest('.cat-tile-panel-content');
        if (tilePanel && tilePanel._tileStations && tilePanel._tileStations.length) {
            list = tilePanel._tileStations;
        } else if (tilePanel) {
            // 磁贴面板：_tileStations 未就绪时，回退到渲染时登记的完整数组
            var _tk = tilePanel.getAttribute('data-section-key');
            if (_tk && window.__tileSectionMap && window.__tileSectionMap[_tk] && window.__tileSectionMap[_tk].length) {
                list = window.__tileSectionMap[_tk];
            }
        }
        if (!list || !list.length) {
            // 2) 推荐页：各板块(recommend-section) → 优先全量 _sectionStationsMap（渲染时登记的完整数组）；
            //    其次 _peekStations（跑马灯板块）；最后回退取板块内卡片
            var sec = el.closest('.recommend-section');
            if (sec) {
                var skey = sec.getAttribute('data-section-key');
                if (skey && _sectionStationsMap[skey] && _sectionStationsMap[skey].length) {
                    list = _sectionStationsMap[skey];
                } else if (skey && _peekStations[skey] && _peekStations[skey].length) {
                    list = _peekStations[skey];
                } else {
                    list = _collectStationsFromContainer(sec);
                }
            } else {
                // 3) 发现页(若启用)：分组 → 扫该组卡片
                var disc = el.closest('.discovery-group');
                if (disc) {
                    list = _collectStationsFromContainer(disc);
                } else {
                    // 4) 其它带 data-section 的网格分组(历史遗留/兜底)
                    var grid = el.closest('[data-section]');
                    if (grid) {
                        var gkey = grid.getAttribute('data-section');
                        if (gkey && _sectionStationsMap[gkey] && _sectionStationsMap[gkey].length) {
                            list = _sectionStationsMap[gkey];
                        } else if (typeof _pagedData !== 'undefined' && _pagedData && _pagedData[gkey] && _pagedData[gkey].stations && _pagedData[gkey].stations.length) {
                            list = _pagedData[gkey].stations;
                        } else {
                            list = _collectStationsFromContainer(grid);
                        }
                    }
                }
            }
        }
        // 兜底：点击的是主列表/搜索/收藏等扁平列表里的电台（无板块容器）
        if (!list || !list.length) {
            var _mainList = document.getElementById('stationList');
            if (_mainList && _mainList.contains(el)) {
                if (_currentPage === 'favorites') {
                    // 收藏页面整体是一个列表 → 播放列表=全部收藏
                    list = (typeof window.buildFavoritesDisplayList === 'function') ? window.buildFavoritesDisplayList() : _collectStationsFromContainer(_mainList);
                } else if (window._currentListViewStations && window._currentListViewStations.length) {
                    // 列表/搜索视图：直接复制该栏目完整列表(不做语言/搜索/收藏筛选)成为播放列表
                    list = window._currentListViewStations;
                } else {
                    list = _collectStationsFromContainer(_mainList);
                }
            }
        }
        if (list && list.length) {
            window._playlistLockedByClick = true; // 已主动选栏目 → 锁定，浏览/刷新不再覆盖
            window._currentDisplayList = list; // 触发 setter → syncPlaylistToNative
            return list;
        }
        return null;
    }

    window.playStationByEl = function(el) {
        if (!el || !el.getAttribute) return;
        var url = el.getAttribute('data-url');
        if (!url) return;
        // 乐观反馈：点击瞬间就把卡片切到"连接中"，不等音频真正起播
        // （起播成功走 markStationConnected → setCardPlayState('playing')；失败则回滚）
        // 点击正在播放的卡片属于"暂停"意图，交给暂停分支处理，这里不置 connecting
        if (typeof window.setCardPlayState === 'function' && !el.classList.contains('playing')) {
            window.setCardPlayState({ url: url, url_resolved: url }, 'connecting');
            // 兜底回滚：起播成功/失败两条回调都没到达时（例如被并发锁提前 return），
            // 8s 后清掉残留的"连接中"，避免卡片永久卡在等待态
            setTimeout(function() {
                var icon = document.getElementById('playIcon');
                if (icon && icon.classList.contains('playing')) return;
                var stuck = document.querySelectorAll('.connecting');
                for (var k = 0; k < stuck.length; k++) stuck[k].classList.remove('connecting');
            }, 8000);
        }
        var st = (typeof _stationFromDataAttr === 'function') ? _stationFromDataAttr(el) : null;
        if (!st) {
            var nameEl = el.querySelector('.station-card-name, .recommend-card-name, .category-card-name, .category-all-name, .search-result-name');
            var name = nameEl ? nameEl.textContent : '';
            var favicon = el.getAttribute('data-favicon') || '';
            var sidLegacy = el.getAttribute('data-station-id') || '';
            if (typeof window.playStationByUrl === 'function') {
                window.playStationByUrl(url, name, favicon, sidLegacy, null);
            }
            _applyColumnFromEl(el); // 无 data-station 的兜底卡片也按所在列表更新播放列表
            return;
        }
        // 播放列表按"栏目(板块)"聚合：点某栏目里的电台 → 收缩为该栏目
        _applyColumnFromEl(el);
        // 先在 stations 中定位：命中则用全量索引对象播放，并把卡片 JSON 的完整元数据补进残字段
        for (var i = 0; i < (window.stations || []).length; i++) {
            var s = window.stations[i];
            if (s && (s.url_resolved === url || s.url === url)) {
                if (typeof window._mergeStationFields === 'function') window._mergeStationFields(s, st);
                if (typeof window.playStation === 'function') window.playStation(i);
                return;
            }
        }
        var sid = st.id || st.station_uuid || st.station_id || '';
        window.playStationByUrl(url, st.name || '电台', st.favicon || '', sid, st);
    };

    // 用 source 补全 target 的空字段（只补非空，不覆盖已有值；零值如 bitrate=0 视为空一并补）
    function _mergeStationFields(target, source) {
        if (!target || !source || typeof source !== 'object') return;
        ['favicon', 'delay_ms', 'countrycode', 'country', 'language', 'tags', 'codec', 'bitrate', 'clickcount', 'station_uuid', 'name', 'id'].forEach(function(k) {
            if (source[k] !== undefined && source[k] !== null && source[k] !== ''
                && (target[k] === undefined || target[k] === null || target[k] === '' || target[k] === 0)) {
                target[k] = source[k];
            }
        });
    }
    window._mergeStationFields = _mergeStationFields;

    /**
     * 直接播放指定 URL（无需 station 已在列表中）
     * 创建一个最小化 station 对象添加到 stations 数组尾部再播放
     */
    window.playDirectUrl = function(url, name, favicon, stationId, extra) {
        if (!url) return;
        // 【必须】入库前剥净路由前缀：station.url 一旦带着 tencent:// 前缀，后续
        // getAudioUrl() 会再叠一层 exoplayer://tencent:// → 双重前缀 → 原生代理地址错误 → 无声。
        url = _stripRoutePrefix(url);
        name = name || '电台';
        favicon = favicon || '';
        stationId = stationId || 'direct-' + Date.now();
        var station = {
            url: url,
            url_resolved: url,
            name: name,
            favicon: favicon,
            id: stationId,
            station_uuid: String(stationId),
            language: '',
            country: '',
            tags: '',
            codec: '',
            bitrate: 0,
            hls: /\.m3u8(\?|$)/i.test(url),
        };
        // 调用方若持有完整 station（分类/搜索结果等），补全空字段
        if (extra && typeof extra === 'object') {
            _mergeStationFields(station, extra);
        }
        var idx = stations.length;
        stations.push(station);
        playStation(idx).then(function() {
            // 播放完成后无需清理，stations 数组增一条不影响体验
        }).catch(function(err) {
            // 播放失败时回滚：从 stations 中移除临时 station
            console.warn('[playDirectUrl] 播放失败, 回滚:', err);
            stations.splice(idx, 1);
            if (currentStationIndex === idx) currentStationIndex = -1;
            updateStationHighlight();
        });
    };

    // ============ 通知栏 & 耳机控制：上一首 / 下一首 ============
    // 在当前筛选显示的列表中切换
    function _findCurrentInDisplayList() {
        if (!_currentDisplayList || _currentDisplayList.length === 0) return -1;
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return -1;
        const current = stations[currentStationIndex];
        if (!current) return -1;
        return _currentDisplayList.findIndex(s =>
            s && current && (
                (s.url && current.url && s.url === current.url) ||
                (s.url_resolved && current.url_resolved && s.url_resolved === current.url_resolved)
            )
        );
    }
    function _findInStationsByDisplayIdx(displayIdx) {
        if (!_currentDisplayList || displayIdx < 0 || displayIdx >= _currentDisplayList.length) return -1;
        const target = _currentDisplayList[displayIdx];
        if (!target) return -1;
        return stations.findIndex(s =>
            s && target && (
                (s.url && target.url && s.url === target.url) ||
                (s.url_resolved && target.url_resolved && s.url_resolved === target.url_resolved)
            )
        );
    }









    // "我的"按钮：在主列表区域渲染完整收藏列表

    // 构建收藏电台的显示列表（仅保留在全局 stations 中能找到的收藏）

    // 在主列表区域渲染完整收藏列表（与 displayStations 渲染格式一致）





    function reportPlayback(station, delayMs, success) { return window.PlayerCore.reportPlayback(station, delayMs, success); }

    window.reportPlayback = reportPlayback;  // A1：暴露给 station-renderer.js 的成功/失败汇聚点调用

    function initViewMode() {
        const saved = localStorage.getItem('viewMode') || 'list';
        setViewMode(saved, true);
    }

    function setViewMode(mode, silent) {
        const listEl = document.getElementById('stationList');
        const listBtn = document.getElementById('viewListBtn');
        const cardBtn = document.getElementById('viewCardBtn');

        if (!listEl) return;

        if (mode === 'card') {
            listEl.classList.add('card-view');
            if (listBtn) listBtn.classList.remove('active');
            if (cardBtn) cardBtn.classList.add('active');
        } else {
            listEl.classList.remove('card-view');
            if (listBtn) listBtn.classList.add('active');
            if (cardBtn) cardBtn.classList.remove('active');
        }

        if (!silent) {
            localStorage.setItem('viewMode', mode);
            // 收藏/排行页面必须用专用渲染，不能调 displayStations（stations 可能不完整）
            if (_currentPage === 'favorites') {
                displayFavoritesList();
            } else if (currentLanguage === 'ranking') {
                if (typeof window.showListeningRanking === 'function') window.showListeningRanking();
            } else {
                displayStations(stations, false);
            }
        }
    }

    function toggleViewMode() {
        const current = localStorage.getItem('viewMode') || 'list';
        setViewMode(current === 'list' ? 'card' : 'list');
    }

    // startMarquee, markStationConnected, markStationInvalidIcon 已移至 station-renderer.js





    // 用 stations 数组的完整数据补全收藏（每次 stations 加载后都执行）

    function saveVolumeSettings() {
        const settings = {
            volume: savedVolume
        };
        localStorage.setItem('radioVolumeSettings', JSON.stringify(settings));
    }

    function loadVolumeSettings() {
        const saved = localStorage.getItem('radioVolumeSettings');
        if (saved) {
            try {
                const settings = JSON.parse(saved);
                
                if (settings.volume !== undefined) {
                    savedVolume = settings.volume;
                }
            } catch (e) {
                console.error('加载音量设置失败:', e);
            }
        }
        // 导出到 window，供 volume-stabilizer.js 和 settings.js 读取
        window.savedVolume = savedVolume;
        // 音量稳定从设置中读取，默认开启
        window.isStabilized = typeof window.isVolumeStabilized === 'function'
            ? window.isVolumeStabilized() : true;
    }

    function loadInvalidStations() {
        try {
            const saved = localStorage.getItem('invalidStations');
            if (saved) {
                invalidStations = JSON.parse(saved);
            }
        } catch (e) {
            console.error('加载无效电台数据失败:', e);
            try { localStorage.removeItem('invalidStations'); } catch(ex) {}
        }
    }

    function saveInvalidStations() {
        localStorage.setItem('invalidStations', JSON.stringify(invalidStations));
    }

    // ===== 已知失效源站地址修正表 =====
    // 依据：2026-09-14 备用电台播放实测。以下源站地址已失效（上游 404/403/502），
    // 替换地址取自 Radio Browser 权威库，且逐个经「直连 + 代理」双通道实测通过。
    // 2026-09-26 起：上述 4 台已在数据库 + builtin_stations.json 中正式换源，本表保留作为
    // 老客户端（缓存了旧清单的 PWA / 未升级 APK）的兜底，避免钉住节点号的地址再次失效。
    var URL_FIXES = {
        // RTL2（法国）: 上游 404，改用 icecast 直连域名
        'http://streamer-02.rtl.fr/rtl2-1-44-128': 'https://icecast.rtl2.fr/rtl2-1-44-128',
        // RTL France: 上游 404，改用 icecast 直连域名
        'http://streaming.radio.rtl.fr/rtl-1-44-128': 'https://icecast.rtl.fr/rtl-1-44-128',
        // 100% NL: 上游 403（源站封锁固定主机名），改用 streamtheworld 官方重定向（自动指向当前可用节点）
        'http://27903.live.streamtheworld.com/100PNL_MP3_SC': 'https://playerservices.streamtheworld.com/api/livestream-redirect/100PNL_MP3_SC.mp3',
        // talkSPORT: 明文 http 端口已不可用，https 正常
        'http://radio.talksport.com/stream': 'https://radio.talksport.com/stream',
        // Amor CDMX: 钉住节点号的地址已失效，改用官方重定向（自动指向当前可用节点）
        'https://27143.live.streamtheworld.com:443/XHSHFMAAC.aac': 'https://playerservices.streamtheworld.com/api/livestream-redirect/XHSHFMAAC.aac'
    };

    function applyUrlFix(url) {
        if (!url) return url;
        var hit = URL_FIXES[url];
        if (!hit) {
            // 忽略协议差异（http/https）再匹配一次
            var alt = url.replace(/^https:\/\//, 'http://');
            hit = URL_FIXES[alt];
        }
        if (hit) {
            console.log('[getAudioUrl] 已修正失效源站地址:', url, '->', hit);
            return hit;
        }
        return url;
    }

    // 「直连不可达的 HLS 主机表」和判定函数定义在 www/stream-router.js（本文件只调用
    // window.isDeadHlsHost），那里是唯一真源。
    // ⚠️ 切勿在本文件重复声明同名标识符：两个文件都是全局脚本，重复声明会让整份文件抛
    //    "Identifier 'xxx' has already been declared" 而完全不执行（曾导致首页电台列表为空）。

    function getAudioUrl(station) {
        // 先剥净历史脏数据可能残留的路由前缀（曾出现 playDirectUrl 把 tencent://https://...
        // 原样存成 station.url，并经 localStorage / 云收藏扩散）。不剥净的话下面会再叠一层 →
        // exoplayer://tencent://tencent://https://... → 原生 AudioInterface.buildUrl 的
        // tencent:// 分支会把 "tencent://https://..." 当成真实地址拼进代理 → 必然失败 → 无声。
        // 这是「推荐栏目里没点播过的电台，耳机/蓝牙换台切过去没声音」的兜底治愈点
        // （全链路唯一入口，点播/换台/播放列表三条路径同时受益）。
        const url = applyUrlFix(_stripRoutePrefix(station.url_resolved || station.url || ''));
        if (!url) return '';
        
        const isNative = !!(window.Capacitor && window.RadioPlayer);
        
        if (isNative) {
            // 四通道路由前缀：根据 station.proxy 字段和 URL 特征决定
            // 注意：proxy 可能为 "auto"（字符串），需要兜底到 "tencent"
            const _proxyExplicit = (station.proxy === 'direct' || station.proxy === 'tencent');
            let proxy = _proxyExplicit ? station.proxy : 'tencent';

            // HLS 判定（v5.31.13/code761）：ExoPlayer 只按 URL 后缀识别媒体类型。
            // 只认「URL 含 .m3u8」与「stream_type=hls」；不用 hls 字段（库里有 58 个
            // hls=1 但实为 .pls/.aac 的假阳性，误判成 HLS 反而会让它们播不出）
            const _isHls = /\.m3u8(\?|$)/i.test(url)
                || String(station.stream_type || '').toLowerCase() === 'hls';
            if (_isHls && typeof window.__brNativeHlsProxyUrl === 'function'
                && typeof window.__brNativeHlsSupported === 'function'
                && !window.__brNativeHlsSupported()) {
                // 老 APK：必须下发「带 .m3u8 后缀的代理地址」，否则代理地址无后缀会被当渐进流解析必挂
                // （见 stream-router.js 顶部「原生 HLS 兼容层」说明）
                return 'exoplayer://direct://' + window.__brNativeHlsProxyUrl(url);
            }
            // HLS m3u8 流：不再强制直连——新 APK 由原生显式声明 HLS，代理/直连都能正确识别；
            // 走 direct:// 让 AudioInterface.buildUrl() 按 needProxy 白名单统一决定是否代理
            if (_isHls) {
                proxy = 'direct';
            }
            // 【修复 v5.37.7/code819】非 HLS 的国内可直连源，不能默认走主代理。
            //   上面的默认值 'tencent' 会生成 exoplayer://tencent://，而 AudioInterface.buildUrl()
            //   的 tencent:// 分支根本不调用 needProxy()，会绕开 Java 侧 qtfm.cn 等直连白名单，
            //   把本可直连的源强推给主代理。2026-09-26 实测该链路对 lhttp.qtfm.cn 头延迟
            //   4.7~6.5s、仅转发约 64KB 即断流，而 tencent:// 入口又没有任何兜底 → APP 静默无声；
            //   同一地址网页端命中白名单走直连（0.39s、持续稳定）故正常。
            //   此处让「https + 国内白名单」的非 HLS 源走 direct://，最终仍由 needProxy() 二次裁决，
            //   与网页端策略对齐；直连失败时由 RadioService 降级主代理（该入口才有兜底链）。
            //   仅限 https：http 国内源（如 goldfm.cn:8000）保持原样，避免引入 http→https 升级风险。
            //   白名单单一真源：stream-router.js 的 DOMESTIC_DIRECT_HOSTS（window.isDomesticDirectUrl），
            //   该真源必须与 AudioInterface.DOMESTIC_DIRECT_HOSTS 逐项一致（2026-09-27 收敛，
            //   此前本文件内联了一份正则，是「改一处漏一处」的事故来源）。
            if (!_proxyExplicit && !_isHls && url.indexOf('https://') === 0
                && typeof window.isDomesticDirectUrl === 'function' && window.isDomesticDirectUrl(url)) {
                proxy = 'direct';
            }
            
            let prefix = 'exoplayer://';
            if (proxy === 'direct')   prefix += 'direct://';
            else if (proxy === 'tencent') prefix += 'tencent://';
            return prefix + url;
        }
        
        // 检测服务器是否离线（代理不可用）
        var _isServerOffline = window._brServerStatus && !window._brServerStatus.isOnline();
        
        // Web 端：默认走腾讯云代理，服务器离线时降级直连
        // HLS m3u8 流含相对路径索引，默认直连（直连可用时无需绕代理，也省服务器流量）；
        // 例外 1：主机本身「直连不可达」（DEAD_HLS_HOSTS）→ 改走主代理——
        //   服务端会把 playlist 里的变体流/分片全部重写回指代理，相对路径不再断裂。
        // 例外 2：主机命中 FOREIGN_HLS_HOSTS 白名单（国外 HLS 源站，2026-09-25 实测）
        //   → 直连优先（这批 host 国内直连 TTFB 全部最快或接近最快：
        //     radiofrance 0.20s / BBC 0.29s / cloudfront 0.54s / streamtheworld 0.09s / nhk 0.36s），
        //     失败后由 station-hls.js 的 HLS 出口容灾依次降级主代理 → 明文 http → CF Worker
        //     （出口链 0 → 1 → 3 → 2，见 proxy-config.js BR_FAILOVER.next()）。
        //   若该 host 直连已被记入失败表（br_direct_fail_hosts，7 天 TTL），直接走主代理兜底。
        //   2026-09-26 修正：此处原本「直接走 CF Worker」，但 CF Worker 在中国大陆被 SNI 阻断
        //   （100% 不可达，见 reports/backup_playback_scan_812_20260925.md），会导致白名单台
        //   每次点播都先白等 8s 才降级；现改为直接走主代理。
        if (/\.m3u8(\?|$)/i.test(url)) {
            if (!_isServerOffline && typeof window.isDeadHlsHost === 'function'
                && window.isDeadHlsHost(url)) {
                var hlsProxyBase = 'https://breezeradio.com.cn/proxy/audio?url=';
                console.log('[getAudioUrl] HLS 主机直连不可达，改走服务端代理:', url.substring(0, 60));
                return hlsProxyBase + encodeURIComponent(url);
            }
            if (!_isServerOffline && typeof window.isForeignHlsHost === 'function'
                && window.isForeignHlsHost(url)) {
                var _fhHost = '';
                try { _fhHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
                if (typeof window.brShouldProxyDirect === 'function' && window.brShouldProxyDirect(_fhHost)) {
                    console.log('[getAudioUrl] FOREIGN_HLS 直连已记失败，改用主代理:',
                        url.substring(0, 60));
                    return 'https://breezeradio.com.cn/proxy/audio?url=' + encodeURIComponent(url);
                }
                console.log('[getAudioUrl] FOREIGN_HLS_HOSTS 命中，直连优先（主代理兜底）:',
                    url.substring(0, 60));
                return url.replace(/^http:\/\//, 'https://');
            }
            return url.replace(/^http:\/\//, 'https://');
        }
        // ============ Mixed Content 防护（仅影响「非 HLS、明文 http」的音频）============
        // https 页面里放 http 音频会被浏览器 Mixed Content 直接拦，无声音。
        // 备份扫描（Python aiohttp）不受此约束，故「测出可播」≠「真机能播」。
        // 分两档：
        //   ① 命中下方国内白名单的 http 音频 → 走主代理（代理 https 可达、带 ACAO，实测 200）；
        //   ② 非白名单 http 音频 → 升级 https 直连（多数源站 https 也可用，避免 mixed content）。
        // 注意：URL_FIXES 修正表命中的 URL 跳过本段（防止二次变换破坏修正结果）；
        //       m3u8（上方 2308 行已处理）不受影响，仍走 HLS 直连/升级。
        var _isHttpAudio = url.indexOf('http://') === 0 && !URL_FIXES[url];
        if (_isHttpAudio) {
            // 白名单单一真源：stream-router.js 的 DOMESTIC_DIRECT_HOSTS（window.isDomesticDirectUrl）。
            // 【2026-09-27 收敛】此处原为内联正则，且额外含 qingting.fm / china / 中国 三项：
            //   ① qingting.fm 真源早已移除（蜻蜓不可直连，见 AudioInterface.DOMESTIC_DIRECT_HOSTS）；
            //   ② china / 中国 会误伤国外台（如 securenetsystems.net/CHINAM、
            //      hotmixradio.com/hotmix-china-en-mp3），与 Java 端判定相反。
            //   故改为与 AudioInterface.DOMESTIC_DIRECT_HOSTS 逐项一致的唯一真源。
            var _isCnWhitelist = typeof window.isDomesticDirectUrl === 'function'
                && window.isDomesticDirectUrl(url);
            if (_isCnWhitelist && !_isServerOffline) {
                console.log('[getAudioUrl] 国内白名单 http 音频 → 走主代理(Mixed Content 防护):', url.substring(0, 60));
                return 'https://breezeradio.com.cn/proxy/audio?url=' + encodeURIComponent(url);
            }
            console.log('[getAudioUrl] http 音频 → 升级 https 直连(Mixed Content 防护):', url.substring(0, 60));
            return url.replace('http://', 'https://');
        }
        // 国内电台直连（与 Native AudioInterface.needProxy 白名单同步）
        // 覆盖常见国内电台域名，避免经 Cloudflare 代理增加延迟或触发源站限制
        if (/neusoft\.com|radio\.cn|cri\.cn|rthk\.hk|ifeng\.com|qtfm\.cn|goldfm\.cn|cnr\.cn|ximalaya\.com|qingting\.fm|china|中国|myalicdn\.com/i.test(url)) {
            return url;
        }
        // 服务器离线 → 跳过代理，尝试直连（CORS 可能失败，但值得一试）
        if (_isServerOffline) {
            console.log('[getAudioUrl] 服务器离线，直连电台:', url.substring(0, 60));
            return url.replace(/^http:\/\//, 'https://');
        }
        // 海外台：出口偏好学习表优先（br_exit_pref）
        // 表里有记录 → 直接用上次验证最快的出口，跳过看门狗等待；
        // 无记录或记录已失效 → 走默认逻辑（直连优先 + 看门狗兜底并回填表）。
        var _brHost = '';
        try { _brHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
        if (typeof window.brBestExit === 'function') {
            var _brBest = window.brBestExit(_brHost);
            if (_brBest >= 0 && typeof window.brGetExitUrl === 'function') {
                var _brBestUrl = window.brGetExitUrl(_brHost, url, _brBest);
                if (_brBestUrl) {
                    console.log('[BR路由] 学习表命中: ' + _brHost + ' → e' + _brBest);
                    return _brBestUrl;
                }
            }
        }
        // 无学习表记录：直连优先，看门狗 6s 无数据切主代理并记入直连失败表
        if (typeof window.brShouldProxyDirect === 'function' && window.brShouldProxyDirect(_brHost)) {
            return 'https://breezeradio.com.cn/proxy/audio?url=' + encodeURIComponent(url);
        }
        return url.replace(/^http:\/\//, 'https://');
    }

    async function detectProxy() {
        // 复用 proxy-config.js 的统一代理探测（含云端/本地健康检查）
        try {
            const proxy = await window.autoDetectProxy();
            if (proxy) {
                console.log('✅ 代理服务器连通');
                return;
            }
        } catch (e) {}

        // 回退：探测 Radio Browser API 是否可达（验证基础网络）
        try {
            const resp = await fetchWithTimeout('https://all.api.radio-browser.info/json/servers', 3000);
            if (resp.ok) {
                console.log('✅ Radio Browser API 连通');
                return;
            }
        } catch (e) {}

        // 都失败
        showStatusMsg(window.t('cannotConnectRadio'));
    }





    // ============ 备用电台缓存管理 ============

    var BUILTIN_CACHE_KEY = 'br_builtin_stations';
    var BUILTIN_CACHE_TIME_KEY = 'br_builtin_stations_updated';

    function _loadCachedBuiltinStations() {
        try {
            var raw = localStorage.getItem(BUILTIN_CACHE_KEY);
            if (!raw) return null;
            var data = JSON.parse(raw);
            if (!Array.isArray(data) || data.length === 0) return null;
            console.log('[BuiltinCache] 从 localStorage 加载 ' + data.length + ' 个备用电台');
            return data;
        } catch (e) {
            console.warn('[BuiltinCache] 读取缓存失败:', e);
            return null;
        }
    }

    function _saveBuiltinStationsCache(stations) {
        try {
            localStorage.setItem(BUILTIN_CACHE_KEY, JSON.stringify(stations));
            localStorage.setItem(BUILTIN_CACHE_TIME_KEY, new Date().toISOString());
            console.log('[BuiltinCache] 已缓存 ' + stations.length + ' 个备用电台到 localStorage');
        } catch (e) {
            console.warn('[BuiltinCache] 缓存写入失败:', e);
        }
    }

    function _scheduleBuiltinStationsUpdate() {
        // 启动后第 1 分钟（60 秒）从服务器拉取最新内置电台列表
        var delayMs = 60 * 1000; // 60000ms
        console.log('[BuiltinCache] 计划 ' + (delayMs / 1000) + ' 秒后从服务器更新内置电台列表');
        setTimeout(function() {
            _fetchAndCacheBuiltinStations(true);
        }, delayMs);
    }

    async function _fetchAndCacheBuiltinStations(replaceDisplay = false) {
        try {
            var apiBase = getApiUrl();
            var url = apiBase + '/stations/builtin';
            console.log('[BuiltinCache] 请求:', url);
            var response = await apiFetch(url, {}, 15000);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            var json = await response.json();
            var list = json.data || json;
            if (Array.isArray(list) && list.length > 0) {
                _saveBuiltinStationsCache(list);
                console.log('[BuiltinCache] ✅ 已从服务器更新内置电台（' + list.length + '个）');

                // 替换当前显示的列表
                if (replaceDisplay && typeof displayStations === 'function') {
                    // 语言数据已按语言筛选（_dataIsLangFiltered=true）时绝不覆盖；
                    // 用户已切换到指定语言且已有 API 数据时也跳过（防止冲掉语言筛选结果）
                    if (window._dataIsLangFiltered) {
                        console.log('[BuiltinCache] ⏭️ 已按语言筛选（_dataIsLangFiltered），跳过内置替换');
                    } else if (currentLanguage && currentLanguage !== 'english' && currentLanguage !== 'all' && currentLanguage !== 'favorites' && stations.length > 200) {
                        console.log('[BuiltinCache] ⏭️ 用户已选择语言(' + currentLanguage + ')，跳过内置替换');
                    } else {
                        displayStations(list, false);
                        stations = list;  // 同步更新 stations
                        updateHeaderPlaceholder();
                        console.log('[BuiltinCache] 🔄 已替换为服务器内置电台（' + list.length + '个）');
                        _refreshCategoryPages();
                    }
                }
            } else {
                console.warn('[BuiltinCache] 服务器返回数据为空，保持当前内置电台不变');
            }
        } catch (e) {
            console.warn('[BuiltinCache] 从服务器更新失败，保持当前内置电台不变:', e.message);
        }
    }

    // updateHeaderPlaceholder 已移至 station-renderer.js

    // ============ 相似电台推荐（客户端匹配，所有用户可用）============
    /**
     * 基于当前播放电台的属性（标签、语言、国家、编码），从已加载的 stations 中
     * 找出最相似的电台列表。完全客户端计算，无需 API 调用，无需登录。
     * @param {Object} sourceStation - 源电台对象
     * @param {number} count - 返回数量上限
     * @returns {Array} 相似电台数组（按相似度降序）
     */
    function getSimilarStations(sourceStation, count) {
        count = count || 30;
        if (!sourceStation) return [];

        var srcUrl = sourceStation.url_resolved || sourceStation.url || '';
        if (!srcUrl) return [];

        var srcTags = (sourceStation.tags || '').toLowerCase().split(',').map(function(t) { return t.trim(); }).filter(Boolean);
        var srcLangs = (sourceStation.language || '').toLowerCase().split(',').map(function(l) { return l.trim(); }).filter(Boolean);
        var srcCountry = (sourceStation.country || '').toLowerCase().trim();
        var srcCodec = (sourceStation.codec || '').toLowerCase().trim();

        var scored = [];
        var seenUrls = new Set();
        seenUrls.add(srcUrl);

        for (var _i = 0; _i < stations.length; _i++) {
            var _s = stations[_i];
            var _sUrl = _s.url_resolved || _s.url || '';
            if (!_sUrl || seenUrls.has(_sUrl)) continue;
            seenUrls.add(_sUrl);

            var score = 0;

            // 标签匹配（最高权重）
            var _sTags = (_s.tags || '').toLowerCase().split(',').map(function(t) { return t.trim(); }).filter(Boolean);
            var _sharedTags = 0;
            for (var _t = 0; _t < _sTags.length; _t++) {
                for (var _st = 0; _st < srcTags.length; _st++) {
                    if (_sTags[_t] === srcTags[_st]) { _sharedTags++; break; }
                }
            }
            score += _sharedTags * 3;

            // 语言匹配（高权重）
            var _sLangs = (_s.language || '').toLowerCase().split(',').map(function(l) { return l.trim(); }).filter(Boolean);
            var _sharedLangs = 0;
            for (var _l = 0; _l < _sLangs.length; _l++) {
                for (var _sl = 0; _sl < srcLangs.length; _sl++) {
                    if (_sLangs[_l] === srcLangs[_sl]) { _sharedLangs++; break; }
                }
            }
            score += _sharedLangs * 2;

            // 国家匹配
            var _sCountry = (_s.country || '').toLowerCase().trim();
            if (srcCountry && _sCountry) {
                if (_sCountry.indexOf(srcCountry) >= 0 || srcCountry.indexOf(_sCountry) >= 0) {
                    score += 1;
                }
            }

            // 编码格式匹配
            var _sCodec = (_s.codec || '').toLowerCase().trim();
            if (srcCodec && _sCodec && _sCodec === srcCodec) {
                score += 1;
            }

            // 热度加成（相似电台中优先显示更受欢迎的）
            score += Math.min((_s.clickcount || 0) / 10000, 2);

            if (score > 0) {
                scored.push({ station: _s, score: score });
            }
        }

        // 按得分降序排列
        scored.sort(function(a, b) { return b.score - a.score; });
        var results = scored.slice(0, count).map(function(item) { return item.station; });
        console.log('[getSimilarStations] 源电台:', (sourceStation.name || '').substring(0, 30),
            '| 找到', results.length, '个相似电台（共评估', scored.length, '个）');
        return results;
    }

    window.getSimilarStations = getSimilarStations;

    // ============ 暴露到全局 ============
    // 注意：updateStationHighlight, isValidFavicon, safeFaviconUrl, displayStations,
    //       startMarquee, markStationConnected, markStationInvalidIcon, updateHeaderPlaceholder
    //       已在 station-renderer.js 中导出
    window.loadStations = loadStations;
    window.getBackupStations = getBackupStations;
    window.loadStationsFromAPI = loadStationsFromAPI;

    /** 缓存当前语言电台数据到 localStorage */
    function _cacheLanguageStations() {
        if (!stations || stations.length === 0) return;
        var lang = currentLanguage || 'chinese';
        try {
            // 只缓存关键字段，减小存储体积
            var slim = stations.map(function(s) {
                return {
                    n: s.name,
                    u: s.url || s.url_resolved || '',
                    c: s.countrycode || '',
                    t: s.tags || '',
                    l: s.language || '',
                    f: s.favicon || '',
                    st: s.state || '',
                    cl: s.clickcount || 0,
                    d: s.delay_ms || 0,
                    lc: s.lastcheckok === true || s.lastcheckok === 1 ? 1 : 0,
                    id: s.station_id || s.id || '',
                    su: s.station_uuid || '',
                    // 语速(SPM)/内容类型：缓存格式 v2 新增。旧格式漏存会导致冷启动恢复后
                    // 全站卡片（含收藏页）语速徽标消失，必须持久化。
                    sr: (typeof s.audio_speech_rate === 'number' && s.audio_speech_rate > 0) ? s.audio_speech_rate : null,
                    at: s.audio_type || ''
                };
            });
            localStorage.setItem('br_' + lang + '_stations', JSON.stringify(slim));
            console.log('[StationCache] ✅ 已缓存 ' + slim.length + ' 个 ' + lang + ' 电台');
        } catch(e) {
            console.warn('[StationCache] 缓存失败:', e.message);
        }
    }

    /** 从 localStorage 恢复语言电台数据 */
    function _loadCachedLanguageStations(lang) {
        try {
            var raw = localStorage.getItem('br_' + lang + '_stations');
            if (!raw) return false;
            var slim = JSON.parse(raw);
            if (!Array.isArray(slim) || slim.length === 0) return false;
            // 缓存格式 v1 未持久化 audio_speech_rate，恢复后全站卡片语速徽标都会消失，
            // 且该缓存会一直命中导致问题长期不愈。检测到旧格式直接废弃清除，
            // 交由后续 API 拉取 / 内置数据（已含语速）补全。
            if (!('sr' in slim[0])) {
                localStorage.removeItem('br_' + lang + '_stations');
                console.warn('[StationCache] 检测到旧版缓存（无语速字段），已废弃清除，改为重新拉取');
                return false;
            }
            // 还原为完整 station 对象
            stations = slim.map(function(s) {
                return {
                    name: s.n,
                    url: s.u,
                    url_resolved: s.u,
                    countrycode: s.c,
                    tags: s.t,
                    language: s.l,
                    favicon: s.f,
                    state: s.st,
                    clickcount: s.cl,
                    delay_ms: s.d,
                    lastcheckok: s.lc === 1,
                    audio_speech_rate: (typeof s.sr === 'number' && s.sr > 0) ? s.sr : null,
                    audio_type: s.at || null,
                    station_id: s.id,
                    id: s.id,
                    station_uuid: s.su || (typeof s.id === 'string' && /^[0-9a-f]{8}-/i.test(s.id) ? s.id : '') || '',
                    is_active: true
                };
            });
            console.log('[StationCache] ✅ 从缓存恢复 ' + stations.length + ' 个 ' + lang + ' 电台');
            // 标记数据已按语言过滤，新闻/音乐页不再重复过滤
            window._dataIsLangFiltered = true;
            return true;
        } catch(e) {
            console.warn('[StationCache] 缓存恢复失败:', e.message);
            return false;
        }
    }

    /**
     * 刷新分类页面：数据更新（stations 被替换）后重新渲染当前分类
     */
    function _refreshCategoryPages() {
        // 仅在主页时重建分类视图，避免在历史/搜索/下载/我的页时把主页内容顶出来
        if (typeof window.getCurrentPage === 'function' && window.getCurrentPage() !== 'home') return;
        if (typeof window.getCurrentCategory === 'function') {
            var curCat = window.getCurrentCategory();
            // 排除 explore/category：搜索页与分类磁贴页都是用户主动交互的页面，后台数据刷新不应重建（否则会清空筛选状态/收起展开的面板）
            if (curCat && curCat !== 'explore' && curCat !== 'category') {
                var tab = document.querySelector('.category-tab[data-category="' + curCat + '"]');
                if (typeof window.switchCategory === 'function') {
                    window.switchCategory(curCat, tab || null);
                }
            }
        }
    }

    window.playStation = playStation;
    window.togglePlay = togglePlay;
    window.playNextStation = playNextStation;
    window.playPreviousStation = playPreviousStation;
    window.reportPlayback = reportPlayback;
    window.initViewMode = initViewMode;
    window.setViewMode = setViewMode;
    window.toggleViewMode = toggleViewMode;
    window.saveVolumeSettings = saveVolumeSettings;
    window.loadVolumeSettings = loadVolumeSettings;
    window.loadInvalidStations = loadInvalidStations;
    window.saveInvalidStations = saveInvalidStations;
    window.getAudioUrl = getAudioUrl;
    window.detectProxy = detectProxy;
    window.stopPlayback = stopPlayback;
    window._findCurrentInDisplayList = _findCurrentInDisplayList;
    window._findInStationsByDisplayIdx = _findInStationsByDisplayIdx;
    window._currentDisplayList = _currentDisplayList;

    // 导出 stations 数组（使用 getter 保持引用同步）
    // 必须用 getter：stations 会被 reassign（如 = apiStations），
    // 如果直接 window.stations = stations，reassign 后 window.stations 还是旧引用。
    Object.defineProperty(window, 'stations', {
        get() { return stations; },
        configurable: true
    });

    // 导出 favorites 数组（使用 getter 保持引用同步）
    // 供 cache-system.js 中 showCachePicker 按正确索引取收藏电台
    Object.defineProperty(window, 'favorites', {
        get() { return favorites; },
        set(val) { favorites = val; },
        configurable: true
    });

    // 导出当前电台索引和名称（使用 getter 保持引用同步）
    Object.defineProperty(window, 'currentStationIndex', {
        get() { return currentStationIndex; },
        set(val) { currentStationIndex = val; },
        configurable: true
    });

    Object.defineProperty(window, 'currentStationName', {
        get() { return currentStationName; },
        set(val) { currentStationName = val; },
        configurable: true
    });



    // ============ 语言筛选 ============
    async function filterByLanguage(lang, btn) {
        console.log('[filterByLanguage] 被调用, lang:', lang, '| stations.length:', stations.length);
        _isPreferenceMode = false;  // 退出推荐排序模式
        currentLanguage = lang;
        _currentPage = lang;
        currentOffset = 0;
        // 更新所有筛选按钮的 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');

        if (lang === 'new') {
            // 每日新台：调用专用 API
            await loadNewStationsFromAPI();
        } else if (lang === 'all') {
            // 显示所有电台
            if (stations.length === 0) {
                await loadStationsFromAPI(false);
            } else {
                displayStations(stations);
            }
        } else if (lang === 'favorites') {
            // 显示收藏（纯本地，应即时响应）
            if (typeof displayFavoritesList === 'function') displayFavoritesList();
        } else {
            // 先本地过滤（即时显示，不等待 API）
            const langLower = lang.toLowerCase();
            const localMatches = stations.filter(s => {
                const stationLang = (s.language || '').toLowerCase();
                return stationLang.indexOf(langLower) !== -1;
            });
            if (localMatches.length > 0) {
                console.log('[filterByLanguage] 本地匹配', localMatches.length, '个，先显示');
                // 本地数据按 clickcount 降序排列
                localMatches.sort(function(a, b) {
                    return (b.clickcount || 0) - (a.clickcount || 0);
                });
                displayStations(localMatches);
            }
            // 后台加载语言电台（初次用替换模式，后续滚动触发的 loadMore 会用追加）
            console.log('[filterByLanguage] 后台加载语言:', lang);
            loadStationsFromAPI(false).catch(err => {
                console.warn('[filterByLanguage] 后台加载失败:', err);
            });
        }

    }

    // ============ 推荐排序 ============
    let _isPreferenceMode = false;

    window.sortByPreference = function(btn) {
        console.log('[sortByPreference] 推荐排序');
        if (!window.isLoggedIn || !window.isLoggedIn()) {
            if (window.showToast) window.showToast('请先登录，登录后才能使用推荐排序功能', 'info', 3000);
            return;
        }
        // 更新所有筛选按钮 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');

        _isPreferenceMode = true;
        currentLanguage = 'all';
        currentOffset = 0;
        currentSearchQuery = '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';

        // 调用 API 获取推荐排序的电台
        _loadPreferenceSorted();
    };

    async function _loadPreferenceSorted(isLoadMore) {
        const apiBase = getApiUrl();
        const token = window.getAuthToken ? window.getAuthToken() : null;
        if (!token) {
            _isPreferenceMode = false;
            if (window.showToast) window.showToast('请先登录', 'info', 3000);
            return;
        }

        try {
            const url = apiBase + '/stations?limit=100&offset=' + currentOffset + '&status=online&sort=preference_match&order=desc';
            console.log('[sortByPreference] 请求:', url);
            const response = await apiFetch(url, {
                headers: { 'Authorization': 'Bearer ' + token }
            }, 20000);
            if (!response.ok) throw new Error('HTTP ' + response.status);

            const json = await response.json();
            const apiStations = json.data || json;

            if (apiStations && apiStations.length > 0) {
                if (isLoadMore) {
                    const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                    apiStations.forEach(s => {
                        const key = s.url_resolved || s.url;
                        if (!existingUrls.has(key)) {
                            stations.push(s);
                            existingUrls.add(key);
                        }
                    });
                } else {
                    stations = apiStations;
                }
                currentOffset += apiStations.length;
                displayStations(stations, true);
                _recalcDelayStats();
                console.log('[sortByPreference] 加载 ' + apiStations.length + ' 个（总计：' + stations.length + '）');
            } else if (stations.length === 0) {
                if (window.showToast) window.showToast('暂无匹配推荐电台，请多听一些电台后重试', 'info', 4000);
            }
        } catch (error) {
            console.error('[sortByPreference] 加载失败:', error.message);
            if (!isLoadMore) {
                if (window.showToast) window.showToast('推荐排序加载失败: ' + error.message, 'error', 4000);
            }
        }
    }

    // 在 loadStationsFromAPI 中重置喜好模式
    const _origLoadStationsFromAPI = loadStationsFromAPI;
    loadStationsFromAPI = function(isLoadMore) {
        _isPreferenceMode = false;
        return _origLoadStationsFromAPI(isLoadMore);
    };

    // ============ 信息栏空函数（保留兼容） ============
    window.updateStationInfoBar = function() {};
    window.hideStationInfoBar = function() {};
    window.openStationHomepage = function() {};
    window.closeHomepageViewer = function() {};

    // ============ 无限滚动：滑到底部自动加载更多 ============
    let _isLoadingMore = false;
    window.addEventListener('scroll', function() {
        if (_isLoadingMore) return;
        if (_isLangLoading) return;  // 语言加载中，不触发滚动加载
        // 收藏/排行/推荐页面不触发（主列表显示的是专用列表）
        if (_currentPage === 'favorites' || _currentPage === 'ranking' || _currentPage === 'recommend') return;
        // 分类页面（分类/新闻/音乐/探索/收藏）不触发——这些页面有自己的分组渲染和分页逻辑
        var _activeCat = '';
        try { var _act = document.querySelector('.category-tab.active'); if (_act) _activeCat = _act.getAttribute('data-category') || ''; } catch(e) {}
        if (_activeCat === 'category' || _activeCat === 'explore' || _activeCat === 'history' || _activeCat === 'news' || _activeCat === 'music' || _activeCat === 'favorites' || _activeCat === 'recommend') return;
        const threshold = 400;
        const scrollH = Math.max(
            document.body.scrollHeight || 0,
            document.documentElement.scrollHeight || 0
        );
        const scrolled = window.innerHeight + window.pageYOffset;
        if (scrolled >= scrollH - threshold) {
            _isLoadingMore = true;
            console.log('[infinite-scroll] 触底，自动加载更多...');
            window.loadMoreStations()
                .then(function() { _isLoadingMore = false; })
                .catch(function() { _isLoadingMore = false; });
        }
    });

    // ============ 服务器状态变化监听 ============
    if (window.eventBus) {
        window.eventBus.on('server-status-change', function(data) {
            console.log('[station-manager] 服务器状态变化:', data.status);
            if (data.status === 'online' && data.oldStatus !== 'online') {
                // 服务器/网络恢复 → 恢复用户当前的筛选状态
                console.log('[station-manager] 服务器已恢复');
                // 恢复用户当前的筛选状态
                if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites' && currentLanguage !== 'ranking' && currentLanguage !== 'recommend') {
                    console.log('[station-manager] 恢复筛选状态:', currentLanguage);
                    filterByLanguage(currentLanguage, null);
                }
                // 网络恢复→自动续播（如果有断网前正在播放的电台）
                _tryAutoResume();
            } else if (data.status === 'server-offline' && data.oldStatus === 'online') {
                // 服务器失联 → 保留当前列表，提示用户启用备用方案
                console.log('[station-manager] 服务器失联，保留当前列表');
                if (typeof window.showToast === 'function') {
                    window.showToast(
                        window.t ? window.t('connRestrictedBackup') : '⚠️ 连接受限，已启用备用播放方案',
                        'warning', 4000
                    );
                }
            } else if (data.status === 'no-internet') {
                // 本机断网→标记有电台正在播放，准备恢复后自动续播
                if (_currentPlayingStation && currentStationIndex >= 0) {
                    console.log('[station-manager] 断网标记，恢复后续播:', _currentPlayingStation.name);
                    _wasPlayingBeforeOffline = true;
                    _wasPlayingStationUrl = _currentPlayingStation.url || _currentPlayingStation.url_resolved || '';
                }
                if (typeof window.showToast === 'function') {
                    window.showToast(
                        window.t ? window.t('connRestrictedBackup') : '⚠️ 连接受限，已启用备用播放方案',
                        'warning', 4000
                    );
                }
            }
        });
    }

    // ============ 语言切换监听 ============
    if (window.eventBus) {
        window.eventBus.on('language-changed', function(lang) {
            console.log('[station-manager] 语言切换为', lang, '，刷新当前分类');
            // 同步电台过滤语言到 UI 语言
            var langMap = { 'zh': 'chinese', 'en': 'english', 'ja': 'japanese', 'ko': 'korean', 'fr': 'french', 'de': 'german', 'ru': 'russian', 'es': 'spanish', 'pt': 'portuguese', 'it': 'italian', 'nl': 'dutch', 'ar': 'arabic', 'hi': 'hindi', 'th': 'thai', 'vi': 'vietnamese' };
            var newFilterLang = langMap[lang] || '';
            if (newFilterLang && window.currentLanguage !== newFilterLang) {
                window.currentLanguage = newFilterLang;
            }
            // 重新渲染当前分类，根据新语言筛选电台
            _renderCategoryContent(_currentCategory);
        });
    }

    // ============ 场景歌单数据后台静默刷新 ============
    // 与备用电台同样的策略：启动时立即用 APK 内嵌数据（秒开+离线兜底），
    // 后台静默从 API 拉最新数据更新
    function _refreshPlaylistsData() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        // 用 fetch（而非 XHR），15 秒超时（playlists 响应较大，弱网下 5s 不够曾被误杀）
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 15000);
        fetch(apiBase + '/playlists', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.playlists && data.playlists.length) {
                    window.PLAYLISTS_DATA = data;
                    // 当前处于场景歌单相关页面时，局部刷新对应区域
                    _rerenderSceneSection();
                }
            })
            .catch(function() { clearTimeout(timer); /* 无网络/超时/API 未就绪，静默跳过，继续用内嵌数据 */ });
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshPlaylistsData, 3000);

    // ============ 节假日作息方案（决定 工作日/周末 场景时间表） ============
    // 服务器 /api/v1/date-status 返回：法定放假日→weekend 时间表；调休补班的周六日→weekday 时间表。
    // 未就绪/离线时，slot 判定退回本地“按星期”判断。
    function _refreshDateStatus(retries) {
        retries = retries || 0;
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 15000);
        fetch(apiBase + '/date-status', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.scheme) {
                    window.DATE_STATUS = data;
                    console.log('[SceneSlot] 作息方案:', data.date, data.scheme,
                        data.is_holiday ? '(法定假日)' : (data.is_makeup_workday ? '(调休补班)' : ''));
                    _rerenderSceneSection();
                }
            })
            .catch(function() {
                clearTimeout(timer); /* 离线/超时：先退回本地星期判断，稍后自动重试 */
                if (retries < 4) {
                    setTimeout(function() { _refreshDateStatus(retries + 1); }, (retries + 1) * 10000);
                }
            });
    }
    function _rerenderSceneSection() {
        if (window._currentCategory === 'recommend' || window._currentCategory === 'discover') {
            var sceneContainer = document.getElementById('pageHome');
            if (!sceneContainer) return;
            if (window._currentCategory === 'discover') _renderDiscoveryPage(sceneContainer);
            else _renderRecommendPage(sceneContainer);
        }
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshDateStatus, 3000);

    // ============ 全球热播 TOP 数据后台刷新 ============
    // 原静态文件 stations_top.js 改为 API 动态拉取：启动后先以内置/兜底数据秒开，
    // 后台静默从 /api/v1/stations/top 拉最新数据更新 window.TOP_DURATION_STATIONS
    function _refreshTopStations() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        // 用 fetch（而非 XHR），8 秒超时
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 8000);
        fetch(apiBase + '/stations/top?limit=50', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.data && data.data.length) {
                    window.TOP_DURATION_STATIONS = data.data;
                    // 如果当前在热播相关页面，局部刷新对应区域
                    if (window._currentCategory === 'recommend') {
                        var container = document.getElementById('pageHome');
                        if (container) _renderRecommendPage(container);
                    } else if (window._currentCategory === 'hot' || window._currentCategory === 'localHot') {
                        _renderCategoryContent(window._currentCategory);
                    }
                }
            })
            .catch(function() { clearTimeout(timer); /* 无网络/超时/API 未就绪，静默跳过，继续用内置数据 */ });
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshTopStations, 3000);
    // 服务器连通检测（启动后立即测一次，后续每 60 秒自动轮询）
    setTimeout(_startConnectivityCheck, 100);

    // ============ 用户位置感知（每 60 秒更新，变化时重新拉取电台）============
    // 定位优先级：手动选择 > 浏览器定位 > IP 兜底，解析链由 user-location.js 负责，
    // 此处只消费结果并刷新 UI。window.USER_LOCATION 结构：
    //   { country, country_name, language, language_code, state, state_name, source, origin }
    window.USER_LOCATION = null;
    window.NEARBY_STATIONS = [];   // 附近电台缓存（按定位的国家/省份查询，由 _fetchNearbyStations 填充）
    // USER_LOCATION 结构：
    //   { country, country_name, language, language_code, state, state_name, source, origin, geo_lat, geo_long }
    //   geo_lat/geo_long: GPS 定位时写入，用于计算距离排序；IP/手动时无此字段
    var _userLocationTimer = null;

    function _applyUserLocation(data) {
        if (!data || !data.country) return;
        var prev = window.USER_LOCATION;
        window.USER_LOCATION = data;
        // 国家或州/省变化：清空旧的附近电台缓存，避免串地区
        if (!prev || prev.country !== data.country || (prev.state || '') !== (data.state || '')) {
            window.NEARBY_STATIONS = [];
        }
        // 按国家+省份拉取附近电台（异步，完成后自动局部刷新推荐页）
        _fetchNearbyStations(data);
        // 位置变化或首次加载：刷新电台列表
        if (!prev || prev.country !== data.country) {
            console.log('[geo] location ready:', data.country + '/' + (data.state || '-')
                + ' via ' + (data.origin || data.source || '?')
                + (prev ? ' (' + prev.country + '→' + data.country + ')' : ' (first load)'));
            _refreshTopStations();
            // 若当前在 recommend / localHot 页面，立即局部刷新
            var cat = window._currentCategory;
            if (cat === 'recommend') {
                var c = document.getElementById('pageHome');
                if (c) _renderRecommendPage(c);
            } else if (cat === 'hot' || cat === 'localHot') {
                _renderCategoryContent(cat);
            }
        }
        // 无论位置是否变化，若当前在 recommend 页且 stations 已就绪，也刷新一次（应对推荐页先于位置加载完成的时序问题）
        if (window._currentCategory === 'recommend' && window.stations && window.stations.length > 0) {
            var gc = document.getElementById('pageHome');
            if (gc) _renderRecommendPage(gc);
        }
    }

    function _fetchUserLocation() {
        if (!window.UserLocation) return;   // 定位模块未加载时保持现状，不影响主流程
        // 位置没变时 UserLocation 不会广播（_notify 内部按国家/省份去重），
        // 但"附近电台"仍需按每分钟节奏重新拉取（电台会上线/下线、排序会变），
        // 所以这里显式消费解析结果；引用相同说明 _notify 刚处理过同一份位置，跳过以免重复请求。
        window.UserLocation.refresh().then(function (loc) {
            if (!loc || !loc.country) return;
            if (window.USER_LOCATION === loc) return;
            _applyUserLocation(loc);
        });
    }

    // 附近电台：按定位的国家/省份查询线上电台
    // 匹配键顺序：state_name('Shandong'/'California'，命中率最高) → state 代码('CA') → 国家级兜底
    // 结果写入 window.NEARBY_STATIONS，完成后若在推荐页则局部刷新
    var _nearbyReqSeq = 0;
    function _fetchNearbyStations(loc) {
        if (!loc || !loc.country) return;
        var cc = (loc.country || '').toUpperCase();
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var keys = [];
        if (loc.state_name) keys.push(loc.state_name);
        if (loc.state && loc.state !== loc.state_name) keys.push(loc.state);

        var seq = ++_nearbyReqSeq;   // 请求序号：防止旧位置响应覆盖新位置结果
        var collected = [];
        var seen = {};

        function _pull(stateKey) {
            var url = apiBase + '/stations?country=' + encodeURIComponent(cc)
                + '&status=online&sort=clickcount&order=desc&limit=' + NEARBY_MAX;
            if (stateKey) url += '&state=' + encodeURIComponent(stateKey);
            return fetch(url, { mode: 'cors' })
                .then(function(r) { return r.ok ? r.json() : null; })
                .then(function(j) {
                    var batch = (j && (j.data || j)) || [];
                    if (Array.isArray(batch)) {
                        batch.forEach(function(s) {
                            if (!s) return;
                            var k = s.station_uuid || s.url_resolved || s.url || s.id;
                            if (k && !seen[k]) { seen[k] = 1; collected.push(s); }
                        });
                    }
                })
                .catch(function() {});
        }

        var steps = keys.slice();
        var needFallback = keys.length > 0;
        if (!steps.length) steps.push('');   // 无州省信息：直接国家级

        var p = Promise.resolve();
        steps.forEach(function(k) {
            p = p.then(function() {
                if (collected.length >= NEARBY_MAX) return;   // 已够上限条数，无需继续
                return _pull(k);
            });
        });
        p.then(function() {
            if (collected.length === 0 && needFallback) return _pull('');   // 州省均无结果 → 国家级兜底
        }).then(function() {
            if (seq !== _nearbyReqSeq) return;   // 已被更新的请求取代，丢弃
            if (collected.length === 0) return;
            // 按距离排序：用户有 GPS 经纬度且电台有 geo_lat/geo_long 时启用
            var userLat = loc.geo_lat;
            var userLon = loc.geo_long;
            if (typeof userLat === 'number' && typeof userLon === 'number') {
                collected.sort(function(a, b) {
                    var aLat = a.geo_lat, aLon = a.geo_long;
                    var bLat = b.geo_lat, bLon = b.geo_long;
                    if (aLat == null || aLon == null) return 1;
                    if (bLat == null || bLon == null) return -1;
                    return _haversineDist(userLat, userLon, aLat, aLon)
                         - _haversineDist(userLat, userLon, bLat, bLon);
                });
            }
            window.NEARBY_STATIONS = collected.slice(0, NEARBY_MAX);   // 走马灯首屏 30 个，点「更多」最多展开到 90 个
            console.log('[nearby] ' + cc + (loc.state_name ? '/' + loc.state_name : '') + ' → ' + window.NEARBY_STATIONS.length + ' 个附近电台');
            if (window._currentCategory === 'recommend') {
                var c = document.getElementById('pageHome');
                if (c) _renderRecommendPage(c);
            }
        });
    }
    // 启动后先解析一次，之后每 60 秒轮询；手动切换地区时由 UserLocation 主动广播
    if (window.UserLocation) {
        window.UserLocation.subscribe(_applyUserLocation);
        _fetchUserLocation();
        _userLocationTimer = setInterval(_fetchUserLocation, 60 * 1000);
    }

    // ============ 服务器连通检测（固定阈值 + 连续失败确认）============
    var _connectivityTimer = null;
    var _failStreak = 0;     // 连续失败次数，>=3 次才判定"断开"
    var CONNECT_OK_MS = 1000;    // <1s → 畅通
    var CONNECT_SLOW_MS = 3000;  // 1s~3s+ → 缓慢（慢≠断开，最多标"缓慢"）
    // 缓存最新检测结果，供所有页面渲染时使用
    window._connectivityStatus = { time: '', label: 'checking', dotColor: '#aaa' };
    function _checkConnectivity() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var t0 = Date.now();
        fetch(apiBase + '/ping', { mode: 'cors' })
            .then(function(r) {
                if (!r.ok) throw new Error(r.status);
                return r.json();
            })
            .then(function() {
                var ms = Date.now() - t0;
                _failStreak = 0;  // 恢复成功，清零失败计数
                var label = ms < CONNECT_OK_MS ? 'ok' : 'slow';
                var dotColor = ms < CONNECT_OK_MS ? '#4caf50' : '#ff9800';
                var timeStr = ('0' + new Date().getHours()).slice(-2) + ':' + ('0' + new Date().getMinutes()).slice(-2);
                window._connectivityStatus = { time: timeStr, label: label, dotColor: dotColor };
            })
            .catch(function() {
                // 单次失败不立即标"断开"，连续 3 次才确认（避免网络抖动误报）
                _failStreak++;
                var timeStr = ('0' + new Date().getHours()).slice(-2) + ':' + ('0' + new Date().getMinutes()).slice(-2);
                if (_failStreak >= 3) {
                    window._connectivityStatus = { time: timeStr, label: 'offline', dotColor: '#f44336' };
                } else {
                    window._connectivityStatus = { time: timeStr, label: 'slow', dotColor: '#ff9800' };
                }
            });
    }
    // 每 60 秒轮询
    function _startConnectivityCheck() {
        _checkConnectivity();
        _fetchStationStats();
        if (_connectivityTimer) clearInterval(_connectivityTimer);
        _connectivityTimer = setInterval(function() {
            _checkConnectivity();
            _fetchStationStats();
        }, 60000);
    }

    // ============ 电台统计（底部显示：可用/今日新增/检测进度）============
    // 缓存最新统计结果，供所有页面渲染时使用
    window._stationStats = null;
    function _fetchStationStats() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        fetch(apiBase + '/stats', { mode: 'cors' })
            .then(function(r) {
                if (!r.ok) throw new Error(r.status);
                return r.json();
            })
            .then(function(d) {
                window._stationStats = d;
                // 若当前页面已渲染完成，立即刷新底部统计行
                var footer = document.getElementById('pageFooterStats');
                if (footer) footer.innerHTML = _buildStatsLinesHTML();
                // 语速动态阈值（P40/P70）已就绪：若正在收藏页且阈值较上次有变化，重渲染刷新徽标分档
                if (window._currentCategory === 'favorites' && d
                    && typeof d.speech_rate_p40 === 'number' && typeof d.speech_rate_p70 === 'number') {
                    var prev = _speechRateThresholds;
                    var changed = prev.p40 !== d.speech_rate_p40 || prev.p70 !== d.speech_rate_p70;
                    if (changed) {
                        _speechRateThresholds = { p40: d.speech_rate_p40, p70: d.speech_rate_p70 };
                        _renderCategoryContent('favorites');
                    }
                }
            })
            .catch(function() {
                // 统计拉取失败不影响主流程，保留上次缓存
            });
    }
    /** 生成统计信息两行 HTML（可用/今日新增 + 三项检测进度） */
    function _buildStatsLinesHTML() {
        var _t = window.t || function(k) { return k; };
        var d = window._stationStats;
        if (!d) return '';
        var n = function(v) { return (typeof v === 'number') ? v.toLocaleString() : (v || 0); };
        return '<div class="page-footer-stats">'
            + '<div>' + _t('footerStatsAvailable', n(d.active_stations), n(d.new_today)) + '</div>'
            + '<div>' + _t('footerStatsChecks', n(d.connectivity_tested), n(d.loudness_tested), n(d.content_analyzed)) + '</div>'
            + '</div>';
    }
    /** 生成连通状态 HTML（供各页面渲染函数调用） */
    function _buildConnectivityHTML() {
        var s = window._connectivityStatus || { time: '', label: 'checking', dotColor: '#aaa' };
        var _t = window.t || function(k) { return k; };
        var labelMap = { checking: _t('connChecking'), ok: _t('connOk'), slow: _t('connSlow'), offline: _t('connOffline') };
        var label = labelMap[s.label] || s.label;
        return '<div class="page-footer-status"><span class="cstatus-dot" style="color:' + s.dotColor + '">●</span> '
            + s.time + ' · ' + _t('connPrefix') + label + '</div>'
            + '<div id="pageFooterStats">' + _buildStatsLinesHTML() + '</div>';
    }
    // 暴露给分类磁贴页（category-tiles.js 独立模块，无法访问本闭包内部函数）
    window._buildConnectivityHTML = _buildConnectivityHTML;
    window._speechRateBadge = _speechRateBadge;

    // ============ 电台分享 ============

    /**
     * 弹出分享弹窗，显示进度和结果
     */
    var _shareModal = null;
    var _shareModalContent = null;

    function _showShareModal(html) {
        // 移除已有的弹窗
        if (_shareModal) _closeShareModal();
        
        var overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;animation:fadeIn 0.2s ease';
        overlay.id = '_shareOverlay';
        
        var box = document.createElement('div');
        box.style.cssText = 'background:#fff;border-radius:16px;padding:28px 24px;max-width:340px;width:90%;text-align:center;box-shadow:0 8px 40px rgba(0,0,0,0.3);position:relative';
        
        box.innerHTML = html;
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        
        _shareModal = overlay;
        _shareModalContent = box;
        
        // 点击遮罩不关闭，只有点击按钮才能关闭
        return box;
    }

    function _closeShareModal() {
        if (_shareModal) {
            _shareModal.remove();
            _shareModal = null;
            _shareModalContent = null;
        }
    }

    /**
     * 分享当前正在播放的电台
     * 弹出弹窗 → 显示进度 → 完成后显示内容 → 用户确认关闭
     */
    window.shareCurrentStation = function() {
        // 1. 在点击瞬间锁定当前电台信息（避免异步回调时数据被覆盖）
        var station = _currentPlayingStation || (currentStationIndex >= 0 && stations[currentStationIndex] ? stations[currentStationIndex] : null);
        if (!station) {
            if (window.showToast) window.showToast(window.t ? window.t('shareNoStation') : '没有正在播放的电台', 'info', 2000);
            return;
        }
        
        // 逐一捕获当前值——不引用 station 对象，避免后续 station 被修改
        var uuid = String(station.station_uuid || station.stationuuid || station.id || '');
        var stationName = String(station.name || '电台');
        var streamUrl = String(station.url_resolved || station.url || '');
        var favicon = String(station.favicon || '');
        var lang = typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh';
        var sharePrefix = typeof window.t === 'function' ? window.t('shareText' + (lang === 'en' ? 'En' : 'Zh')) : '';
        
        // 2. 显示加载弹窗
        var loadingHtml;
        if (lang === 'en') {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">Generating Share Link...</div><div style="font-size:13px;color:#888">Creating share link and paste it to clipboard</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        } else {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">生成分享链接...</div><div style="font-size:13px;color:#888">正在创建分享链接并复制到剪贴板</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        }
        _showShareModal(loadingHtml);
        
        // 添加旋转动画（只加一次）
        if (!document.getElementById('_shareSpinStyle')) {
            var styleEl = document.createElement('style');
            styleEl.id = '_shareSpinStyle';
            styleEl.textContent = '@keyframes shareSpin{to{transform:rotate(360deg)}}';
            document.head.appendChild(styleEl);
        }
        
        // 3. 构建原始分享 URL
        var params = new URLSearchParams();
        if (uuid) params.set('uuid', uuid);
        if (streamUrl) params.set('url', streamUrl);
        if (stationName) params.set('name', stationName);
        if (favicon) params.set('favicon', favicon);
        params.set('lang', lang);
        
        var originalUrl = 'https://breezeradio.com.cn/live/' + (uuid || 'unknown');
        if (params.toString()) {
            originalUrl += '?' + params.toString();
        }
        
        // 4. 生成短链接 + 获取 AI 描述（并行执行）
        var shortUrlPromise = new Promise(function(resolve) {
            _getShortUrl(originalUrl, function(shortUrl) {
                resolve(shortUrl);
            });
        });
        
        var aiPromise;
        if (uuid) {
            var aiLang = lang || 'zh';
            aiPromise = fetch(API_BASE_URL + '/api/v1/ai/describe?station_uuid=' + uuid + '&lang=' + aiLang)
                .then(function(r) { return r.json(); })
                .then(function(data) {
                    // 后端 AI 不可用时返回的字段拼接也跳过，只用真正的 AI 简介
                    if (data.source === 'fallback') return '';
                    var d = data.description || data.ai_description || '';
                    // 二次兜底：服务端字段拼接文本特征
                    if (/，来自.+电台，标签:/.test(d) || /, a .* radio station from .*\. Tags:/i.test(d)) return '';
                    if (d === 'AI 生成失败' || d === 'AI generation failed') return '';
                    return d;
                })
                .catch(function() { return ''; });
        } else {
            aiPromise = Promise.resolve('');
        }
        
        // 5. 所有并行任务完成后，更新弹窗内容
        Promise.all([shortUrlPromise, aiPromise]).then(function(results) {
            var shortUrl = results[0];
            var aiDesc = results[1];

            // 6. 异步记录分享事件（不影响用户交互）
            var shortCode = '';
            if (shortUrl) {
                var parts = shortUrl.split('/');
                shortCode = parts[parts.length - 1] || '';
            }
            if (shortCode || uuid) {
                fetch((API_BASE_URL || 'https://breezeradio.com.cn') + '/api/v2/share/log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        station_id: uuid,
                        duration: 0,
                        source: shortCode
                    })
                }).catch(function() {});
            }

            // 构建完整的分享文本：优先使用浮动页已缓存的 AI 简介，无缓存时才调用 AI
            // 语言校验：AI 简介必须与当前界面语言匹配（按中文字符占比判断），否则弃用兜底字段拼接
            var finalDesc = '';
            var cacheKey = uuid ? (uuid + '_' + lang) : null;
            if (cacheKey && _sppState.descCache && _sppState.descCache[cacheKey]) {
                finalDesc = _sppState.descCache[cacheKey];
            } else {
                finalDesc = (station.ai_description || aiDesc || '').toString().trim();
            }
            // 兜底清理残留的 sep 分隔符变体，避免分享文本中出现 ---sep---
            if (finalDesc) finalDesc = _cleanSepNoise(finalDesc).trim();
            if (finalDesc) {
                var _dz = (finalDesc.match(/[\u4e00-\u9fa5]/g) || []).length;
                var _dr = _dz / (finalDesc.length || 1);
                if ((lang === 'zh' && _dr < 0.3) || (lang !== 'zh' && _dr >= 0.3)) finalDesc = '';
            }
            if (!finalDesc || finalDesc === 'AI 生成失败' || finalDesc === 'AI generation failed') {
                var shareBits = [];
                if (station.country) shareBits.push(station.country);
                if (station.language) shareBits.push(station.language);
                if (station.tags) shareBits.push(station.tags);
                finalDesc = stationName + (shareBits.length ? ' | ' + shareBits.join(' | ') : '');
            }

            var fullText;
            if (finalDesc) {
                fullText = sharePrefix + stationName + '】\n' + finalDesc + '\n' + shortUrl;
            } else {
                fullText = sharePrefix + stationName + '】\n' + shortUrl;
            }
            
            // 异步尝试自动复制（可能在 App WebView 中失败，不影响弹窗展示）
            _copyToClipboard(fullText);
            
            var escapedText = window._escapeHtml(fullText);
            var escapedName = window._escapeHtml(stationName);
            var textForAttr = window._escapeHtml(fullText).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
            
            // 更新弹窗为完成状态（始终显示手动复制按钮作为保险）
            var doneHtml;
            if (lang === 'en') {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Share Link Ready!</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">Share this station with your friends:</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#d5432f;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 Copy Link</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>'
                    + '</div>';
            } else {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">分享链接已生成</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">可以分享给朋友啦，链接内容如下：</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#d5432f;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 复制到剪切板</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>'
                    + '</div>';
            }
            
            if (_shareModalContent) {
                _shareModalContent.innerHTML = doneHtml;
            }
        }).catch(function(err) {
            // 出错时恢复弹窗，让用户重试
            if (_shareModalContent) {
                var errHtml;
                if (lang === 'en') {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Failed to Generate Link</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">Please try again later</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>';
                } else {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">生成分享链接失败</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">请稍后重试</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>';
                }
                _shareModalContent.innerHTML = errHtml;
            }
        });
    };
    
    /**
     * 弹窗内手动复制按钮点击处理（按钮点击 = 用户手势，clipboard API 保证可用）
     */
    window._modalCopyClick = function(btn) {
        var text = btn.getAttribute('data-text');
        if (!text) return;
        // 将 HTML 实体还原为原文
        var ta = document.createElement('textarea');
        ta.innerHTML = text;
        var cleanText = ta.value;
        ta.remove();
        navigator.clipboard.writeText(cleanText).then(function() {
            btn.textContent = '✓ 已复制';
            btn.style.background = '#34C759';
            setTimeout(function() {
                btn.textContent = '📋 复制到剪切板';
                btn.style.background = '#d5432f';
            }, 2000);
        }).catch(function() {
            // 终极降级：弹出提示框让用户手动复制
            prompt('请手动复制:', cleanText);
        });
    };

    /**
     * 获取短链接
     */
    function _getShortUrl(originalUrl, callback) {
        // 使用完整 API URL（兼容 App 内 WebView）
        var apiUrl = API_BASE_URL + '/api/shorten';
        
        // 优先使用后端 API
        fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: originalUrl })
        })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            callback(data.short_url);
        })
        .catch(function() {
            // 如果后端 API 失败，使用前端 Base62 编码缩短
            _encodeShortUrl(originalUrl).then(function(shortUrl) {
                callback(shortUrl);
            });
        });
    }

    /**
     * 前端 Base62 编码缩短 URL（降级方案）
     * 注意：后端 /s/{code} 只认数据库里注册过的短码，
     * 因此这里生成的短码必须同时 POST /api/shorten 注册，
     * 否则打开会 404。注册失败则返回完整链接（保证可播放）。
     */
    function _encodeShortUrl(url) {
        var encoder = new TextEncoder();
        var data = encoder.encode(url);

        return crypto.subtle.digest('SHA-256', data).then(function(hashBuffer) {
            var hashArray = new Uint8Array(hashBuffer);
            // 取前 6 字节拼接为整数（修复 parseInt 逗号解析 NaN 的 bug）
            var hashInt = 0;
            for (var i = 0; i < 6; i++) {
                hashInt = hashInt * 256 + hashArray[i];
            }
            var base62 = _toBase62(hashInt);

            // 先尝试注册到后端，让 /s/{code} 可解析
            var apiUrl = API_BASE_URL + '/api/shorten';
            return fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: url })
            }).then(function(resp) {
                return resp.json();
            }).then(function(d) {
                if (d && d.short_url) return d.short_url;
                // 注册失败（后端未收录），返回完整链接保证可播放
                return url;
            }).catch(function() {
                // 后端不可用，直接返回完整链接
                return url;
            });
        });
    }

    function _toBase62(num) {
        var BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        if (num === 0) return BASE62[0];
        var result = [];
        while (num > 0) {
            result.push(BASE62[num % 62]);
            num = Math.floor(num / 62);
        }
        return result.reverse().join('');
    }

    /**
     * 显示社交分享选择器
     */
    function _showShareDialog(shortUrl, stationName) {
        // 创建分享弹窗
        var overlay = document.createElement('div');
        overlay.className = 'share-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:10000;display:flex;align-items:flex-end;justify-content:center;';
        overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

        var dialog = document.createElement('div');
        dialog.style.cssText = 'background:#fff;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:480px;max-height:70vh;overflow-y:auto;';

        var title = document.createElement('h3');
        title.textContent = '分享 ' + (stationName || '电台');
        title.style.cssText = 'margin:0 0 16px 0;font-size:18px;color:#333;';
        dialog.appendChild(title);

        // 短链接展示
        var linkBox = document.createElement('div');
        linkBox.style.cssText = 'display:flex;gap:8px;margin-bottom:16px;';

        var linkInput = document.createElement('input');
        linkInput.value = shortUrl;
        linkInput.style.cssText = 'flex:1;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px;';
        linkInput.readOnly = true;
        linkBox.appendChild(linkInput);

        var copyBtn = document.createElement('button');
        copyBtn.textContent = '复制';
        copyBtn.style.cssText = 'padding:10px 16px;background:#d5432f;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;';
        copyBtn.onclick = function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                copyBtn.textContent = '✓ 已复制';
                setTimeout(function() { copyBtn.textContent = '复制'; }, 2000);
            });
        };
        linkBox.appendChild(copyBtn);
        dialog.appendChild(linkBox);

        // 社交分享按钮区域
        var sectionTitle = document.createElement('div');
        sectionTitle.textContent = '分享到';
        sectionTitle.style.cssText = 'font-size:14px;color:#666;margin-bottom:12px;';
        dialog.appendChild(sectionTitle);

        var shareButtons = document.createElement('div');
        shareButtons.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:12px;';

        // 微信
        var wechatBtn = _createShareBtn('💬', '微信', function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(wechatBtn);

        // 微信收藏
        var collectBtn = _createShareBtn('⭐', '收藏', function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(collectBtn);

        // QQ
        var qqBtn = _createShareBtn('🐧', 'QQ', function() {
            _shareToQQ(shortUrl);
        });
        shareButtons.appendChild(qqBtn);

        // 微博
        var weiboBtn = _createShareBtn('🔴', '微博', function() {
            _shareToWeibo(shortUrl, stationName);
        });
        shareButtons.appendChild(weiboBtn);

        // 浏览器分享（Web Share API）
        var browserBtn = _createShareBtn('🔗', '更多', function() {
            _nativeShare(shortUrl, stationName);
        });
        shareButtons.appendChild(browserBtn);

        // 复制链接
        var linkBtn = _createShareBtn('📋', '链接', function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                overlay.remove();
            });
        });
        shareButtons.appendChild(linkBtn);

        // 短信
        var smsBtn = _createShareBtn('📱', '短信', function() {
            window.open('sms:?body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(smsBtn);

        // 邮件
        var emailBtn = _createShareBtn('📧', '邮件', function() {
            window.open('mailto:?subject=' + encodeURIComponent('分享电台：' + (stationName || '')) + '&body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(emailBtn);

        dialog.appendChild(shareButtons);

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.textContent = '取消';
        closeBtn.style.cssText = 'width:100%;margin-top:16px;padding:12px;background:#f5f5f5;color:#666;border:none;border-radius:8px;font-size:16px;cursor:pointer;';
        closeBtn.onclick = function() { overlay.remove(); };
        dialog.appendChild(closeBtn);

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
    }

    function _createShareBtn(icon, label, onclick) {
        var btn = document.createElement('button');
        btn.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;padding:12px 8px;border:1px solid #eee;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;color:#666;';
        btn.innerHTML = '<span style="font-size:24px;">' + icon + '</span>' + label;
        btn.onclick = onclick;
        return btn;
    }

    /**
     * 分享到微信（复制链接提示扫码）
     */
    function _shareToWeChat(shortUrl) {
        // 尝试使用 Web Share API
        if (navigator.share) {
            navigator.share({ title: '分享电台', url: shortUrl }).catch(function() {});
        } else {
            // 复制链接，提示用户在微信中粘贴
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                document.querySelector('.share-overlay')?.remove();
            });
        }
    }

    /**
     * 分享到 QQ
     */
    function _shareToQQ(shortUrl) {
        var qqUrl = 'https://connect.qq.com/widget/shareqq/index.html?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent('分享电台');
        window.open(qqUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 分享到微博
     */
    function _shareToWeibo(shortUrl, stationName) {
        var weiboUrl = 'https://service.weibo.com/share/share.php?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent(stationName || '分享电台');
        window.open(weiboUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 使用原生分享（Web Share API）
     */
    function _nativeShare(shortUrl, stationName) {
        if (navigator.share) {
            navigator.share({
                title: stationName || '分享电台',
                url: shortUrl
            }).catch(function() {});
        } else {
            // 不支持 Web Share API，降级为复制链接
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            });
        }
    }

    function _copyToClipboard(text, onSuccess, onFail) {
        // 1. 优先使用 Capacitor Clipboard 插件（Android WebView）
        var capClipboard = null;
        try { capClipboard = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Clipboard; } catch(e) {}
        if (capClipboard && capClipboard.write) {
            capClipboard.write({
                string: text
            }).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _webClipboardCopy(text, onSuccess, onFail);
            });
            return;
        }
        _webClipboardCopy(text, onSuccess, onFail);
    }

    function _webClipboardCopy(text, onSuccess, onFail) {
        // 2. 使用 Web Clipboard API
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _fallbackCopy(text, onSuccess, onFail);
            });
        } else {
            _fallbackCopy(text, onSuccess, onFail);
        }
    }

    function _fallbackCopy(text, onSuccess, onFail) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '0';
        ta.style.top = '0';
        ta.style.width = '1px';
        ta.style.height = '1px';
        ta.style.opacity = '0.01';
        ta.style.pointerEvents = 'none';
        ta.style.zIndex = '-1';
        ta.readOnly = true;
        document.body.appendChild(ta);
        try {
            ta.focus();
            ta.select();
            var ok = document.execCommand('copy');
            if (ok) {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            } else {
                if (onFail) onFail();
            }
        } catch (e) {
            if (onFail) onFail();
        }
        document.body.removeChild(ta);
    }

    // 暴露给虚拟滚动等其他模块（使用 getter/setter 保持同步）
    Object.defineProperty(window, 'currentLanguage', {
        get() { return currentLanguage; },
        set(val) { currentLanguage = val; },
        configurable: true
    });
    Object.defineProperty(window, 'currentSearchQuery', {
        get() { return currentSearchQuery; },
        set(val) { currentSearchQuery = val; },
        configurable: true
    });
    Object.defineProperty(window, '_isAISearchMode', {
        get() { return _isAISearchMode; },
        set(val) { _isAISearchMode = val; },
        configurable: true
    });
    Object.defineProperty(window, '_currentDisplayList', {
        get() { return _currentDisplayList; },
        set(val) {
            _currentDisplayList = val;
            // 列表变化即把当前界面列表重推给原生，保证换台跟随“正在看的列表”
            if (window.PlayerCore && window.PlayerCore.syncPlaylistToNative) {
                window.PlayerCore.syncPlaylistToNative();
            }
        },
        configurable: true
    });

    // ============ ExoPlayer 播放状态确认轮询 ============
    // 点击/切换电台时，图标立即进入等待状态（月亮脉动）并停止字幕滚动，
    // 等 ExoPlayer 确认真正开始播放后才切换到太阳旋转+字幕滚动。
    // 防止电台链接无法播放时仍错误显示"太阳旋转+滚动字幕"
    window._startExoPlaybackCheck = function(station, index) {
        if (!window.RadioPlayer) return;

        // 记录本次等待确认的电台：_onNativePlaybackFailed 用它标记失败台，
        // 而不是失败时再读 currentStationIndex（用户可能已切台，会标错）
        _exoPendingStation = station || null;
        _exoPendingIndex = (typeof index === 'number') ? index : -1;

        // 立即进入等待状态（月亮脉动）+ 停止字幕滚动
        var playIcon = document.getElementById('playIcon');
        if (playIcon) {
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
        }
        var mq = document.getElementById('stationMarquee');
        if (mq) {
            mq.classList.add('stopped');
        }

        _exoPlayingGen++;
        var myGen = _exoPlayingGen;
        if (_exoPlaybackTimer) { clearInterval(_exoPlaybackTimer); _exoPlaybackTimer = null; }
        var elapsed = 0;
        _exoPlaybackTimer = setInterval(function() {
            // 200ms 粒度：原生侧没有"开始播放"的回调推送，只能轮询 isPlaying()，
            // 原来 500ms 会让卡片播放态额外晚最多 0.5s 才亮起
            elapsed += 200;
            if (myGen !== _exoPlayingGen) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                return;
            }
            try {
                if (window.RadioPlayer.isPlaying && window.RadioPlayer.isPlaying()) {
                    clearInterval(_exoPlaybackTimer);
                    _exoPlaybackTimer = null;
                    var playIcon = document.getElementById('playIcon');
                    if (playIcon) {
                        playIcon.classList.remove('paused', 'pulse-simulated');
                        playIcon.classList.add('playing', 'pulse-simulated');
                    }
                    updatePlayerFavoriteBtn();
                    if (station) {
                        startMarquee(station.name);
                        markStationConnected(station);
                        _exoPendingStation = null;
                        _exoPendingIndex = -1;
                        // 同步更新通知栏 MediaSession 元数据，确保与迷你播放栏一致
                        try {
                            if (navigator.mediaSession) {
                                var artwork = undefined;
                                if (station.favicon && isValidFavicon(station.favicon)) {
                                    var src = safeFaviconUrl(station.favicon);
                                    artwork = [
                                        { src: src, sizes: '96x96', type: 'image/png' },
                                        { src: src, sizes: '192x192', type: 'image/png' },
                                        { src: src, sizes: '512x512', type: 'image/png' }
                                    ];
                                    var ext = src.split('.').pop().toLowerCase();
                                    if (ext === 'svg') {
                                        artwork = [{ src: src, sizes: '96x96', type: 'image/svg+xml' }];
                                    } else if (ext === 'ico') {
                                        artwork = [{ src: src, sizes: '96x96', type: 'image/x-icon' }];
                                    }
                                }
                                navigator.mediaSession.metadata = new MediaMetadata({
                                    title: station.name || '电台',
                                    artist: station.country || '',
                                    album: 'BreezeRadio',
                                    artwork: artwork
                                });
                            }
                        } catch(e) {}
                    }
                    updateStationHighlight();
                    return;
                }
            } catch(e) {}
            if (elapsed >= 25000) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                // 25s 仍未起播（弱网下 ExoPlayer 起播可能偏慢，故放宽到 25s）
                // → 视为播放失败，统一走失败处理（提示 + 标红 + 复位）
                if (typeof window._onNativePlaybackFailed === 'function') {
                    window._onNativePlaybackFailed();
                }
            }
        }, 200);
    };

    // ============ 原生播放状态同步（通知栏/锁屏/耳机按键 → 页面 UI） ============
    // RadioService 的 pause()/resume()/stop() 会通过 evaluateJavascript 推送播放状态到这里。
    // 只翻转 playIcon 的 class：迷你播放栏与浮动播放页通过 MutationObserver 自动跟随，
    // updateStationHighlight() 统一刷新各列表的 playing 高亮。
    // 注意：此处不要调用 markStationConnected —— 它带 checkin / 播放时长上报副作用，
    //       页面内点播路径（_startExoPlaybackCheck）已经负责该上报，避免重复。
    window._onNativePlaybackState = function(playing) {
        if (!isUsingExoPlayer) return;   // 仅原生 ExoPlayer 会话需要同步
        var playIcon = document.getElementById('playIcon');
        if (!playIcon) return;
        playing = !!playing;
        var uiPlaying = playIcon.classList.contains('playing');
        if (playing === uiPlaying) return;   // 幂等：与当前 UI 一致则忽略
        if (playing) {
            // 原生已恢复播放 → 补上播放态视觉
            playIcon.classList.remove('paused');
            playIcon.classList.add('playing', 'pulse-simulated');
            var idx = window.currentStationIndex;
            var st = (typeof window.stations !== 'undefined' && idx >= 0 && idx < window.stations.length) ? window.stations[idx] : null;
            if (st) {
                if (typeof window.startMarquee === 'function') window.startMarquee(st.name);
                if (typeof window.updatePlayerFavoriteBtn === 'function') window.updatePlayerFavoriteBtn();
            }
        } else {
            // 原生已暂停/停止 → 补上暂停态视觉
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
            if (typeof window.stopVisualization === 'function') window.stopVisualization();
        }
        if (typeof window.updateStationHighlight === 'function') window.updateStationHighlight();
    };

    // ============ 原生全链路失败回调 ============
    // RadioService.handleAllFallbacksFailed() 通过 evaluateJavascript 调用（主代理/直连各档出口均已失败）。
    // 原生侧虽已先推送 notifyJsPlaybackState(false)，但 _onNativePlaybackState 是幂等的
    // （UI 已处于 paused 时直接 return），不会执行 stopVisualization / 高亮刷新，
    // 因此这里必须显式复位，并补齐与 Web 失败路径同等的行为：提示 + 标红（回写 lastcheckok）+ 清空当前台。
    window._onNativePlaybackFailed = function() {
        if (!isUsingExoPlayer) return;   // 仅原生 ExoPlayer 会话需要处理

        // 停掉等待轮询，避免继续停在"月亮脉动"直到超时
        _exoPlayingGen++;
        if (_exoPlaybackTimer) { clearInterval(_exoPlaybackTimer); _exoPlaybackTimer = null; }

        // UI 复位为暂停态
        var playIcon = document.getElementById('playIcon');
        if (playIcon) {
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
        }
        var mq = document.getElementById('stationMarquee');
        if (mq) mq.classList.add('stopped');
        if (typeof window.stopVisualization === 'function') window.stopVisualization();

        // 用发起时记录的电台标记失败，避免用户已切台时标错
        var idx = _exoPendingIndex;
        var pendingStation = _exoPendingStation;
        _exoPendingStation = null;
        _exoPendingIndex = -1;
        if (idx >= 0 && pendingStation && typeof window.markStationInvalidIcon === 'function') {
            window.markStationInvalidIcon(idx);
        }

        window.currentStationIndex = -1;
        if (typeof window.updateStationHighlight === 'function') window.updateStationHighlight();
        if (typeof window.showStatusMsg === 'function') {
            window.showStatusMsg(
                window.t ? window.t('stationNotPlayable') : '⚠️ 该电台暂时无法播放，可能是服务器连接问题',
                5000
            );
        }
    };

    // 兜底校准：App 从后台回到前台 / 页面重新可见时，主动查询一次原生真实播放状态，
    // 防止后台期间 evaluateJavascript 推送被系统延迟或丢弃导致 UI 失步。
    function _syncNativePlaybackStateOnVisible() {
        if (document.hidden) return;
        if (!isUsingExoPlayer) return;
        if (!window.RadioPlayer || typeof window.RadioPlayer.isPlaying !== 'function') return;
        try {
            window._onNativePlaybackState(!!window.RadioPlayer.isPlaying());
        } catch (e) {}
    }
    document.addEventListener('visibilitychange', _syncNativePlaybackStateOnVisible);
    window.addEventListener('pageshow', function() {
        setTimeout(_syncNativePlaybackStateOnVisible, 300);
    });

    window.filterByLanguage = filterByLanguage;
    console.log('[station-manager.js] filterByLanguage 已注册');

    // ============ MediaSession API: 锁屏/通知栏/耳机媒体控制 ============
    function initMediaSession() {
        if (!('mediaSession' in navigator)) {
            console.log('[MediaSession] 不支持 MediaSession API');
            return;
        }
        console.log('[MediaSession] 初始化媒体会话控制');

        // 获取当前播放电台信息
        function getStationInfo() {
            if (currentStationIndex < 0 || currentStationIndex >= stations.length) return null;
            return stations[currentStationIndex];
        }

        // 更新 MediaSession 元数据
        function updateMediaSessionMetadata() {
            const station = getStationInfo();
            if (!station) return;

            var artwork = undefined;
            if (station.favicon && isValidFavicon(station.favicon)) {
                var src = safeFaviconUrl(station.favicon);
                artwork = [
                    { src: src, sizes: '96x96', type: 'image/png' },
                    { src: src, sizes: '192x192', type: 'image/png' },
                    { src: src, sizes: '512x512', type: 'image/png' }
                ];
                var ext = src.split('.').pop().toLowerCase();
                if (ext === 'svg') {
                    artwork = [{ src: src, sizes: '96x96', type: 'image/svg+xml' }];
                } else if (ext === 'ico') {
                    artwork = [{ src: src, sizes: '96x96', type: 'image/x-icon' }];
                }
            }

            navigator.mediaSession.metadata = new MediaMetadata({
                title: station.name || '电台',
                artist: station.country || '',
                album: 'BreezeRadio',
                artwork: artwork
            });
        }

        // 注册动作处理器
        navigator.mediaSession.setActionHandler('play', function() {
            console.log('[MediaSession] play 动作');
            togglePlay();
        });

        navigator.mediaSession.setActionHandler('pause', function() {
            console.log('[MediaSession] pause 动作');
            togglePlay();
        });

        navigator.mediaSession.setActionHandler('previoustrack', function() {
            console.log('[MediaSession] previoustrack 动作');
            try { playPreviousStation(); } catch(e) { console.error('[MediaSession] previoustrack error:', e); }
        });

        navigator.mediaSession.setActionHandler('nexttrack', function() {
            console.log('[MediaSession] nexttrack 动作');
            try { playNextStation(); } catch(e) { console.error('[MediaSession] nexttrack error:', e); }
        });

        // ============ 后台媒体命令轮询（熄屏耳机按键后备机制） ============
        // 熄屏时 WebView JS timers 可能被暂停，evaluateJavascript 不执行。
        // onResume 后 JS 恢复运行，setInterval 立即消费积压的命令。
        // 同时 MainActivity.onPause() 已通过 resumeTimers() 尽量保持 JS 存活。
        _pollPendingMediaCommand();
        function _pollPendingMediaCommand() {
            try {
                var rp = window.RadioPlayer;
                if (rp && typeof rp.getPendingMediaCommand === 'function') {
                    var cmd = rp.getPendingMediaCommand();
                    if (cmd === 'skip_next') {
                        console.log('[MediaCmd] 轮询到 skip_next');
                        try { playNextStation(); } catch(e) { console.error('[MediaCmd] skip_next error:', e); }
                    } else if (cmd === 'skip_prev') {
                        console.log('[MediaCmd] 轮询到 skip_prev');
                        try { playPreviousStation(); } catch(e) { console.error('[MediaCmd] skip_prev error:', e); }
                    }
                }
            } catch (e) {
                // 忽略轮询错误（RadioPlayer 未就绪时可能抛异常）
            }
            // 使用 setInterval 替代 setTimeout，更稳定
            setTimeout(_pollPendingMediaCommand, 100);
        }

        // 监听播放状态变化，更新元数据
        const origPlayStation = playStation;
        const origTogglePlay = togglePlay;

        // 包装 playStation 以更新元数据
        window.playStation = function(index) {
            const result = origPlayStation(index);
            setTimeout(updateMediaSessionMetadata, 100);
            return result;
        };

        // 包装 togglePlay 以更新元数据
        window.togglePlay = function() {
            const result = origTogglePlay();
            setTimeout(updateMediaSessionMetadata, 100);
            return result;
        };

        // 初始更新元数据
        updateMediaSessionMetadata();
    }

    // 页面加载后初始化 MediaSession
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initMediaSession);
    } else {
        initMediaSession();
    }

    // ============ 分类切换（推荐/收藏/新闻/音乐） ============
    var _currentCategory = 'recommend';
    window.getCurrentCategory = function() { return _currentCategory; };
    var _categoryData = {
        recommend: null,
        favorites: null,
        news: null,
        music: null,
        discover: null
    };

    // 同步顶部分类标签高亮：按 data-category 精确匹配，category 为 null/无匹配时全部取消
    window._syncCategoryTabs = function(category) {
        document.querySelectorAll('.category-tab').forEach(function(tab) {
            if (category && tab.getAttribute('data-category') === category) {
                tab.classList.add('active');
            } else {
                tab.classList.remove('active');
            }
        });
    };

    /**
     * 切换分类标签
     * @param {string} category - 分类名称：recommend/favorites/news/music
     * @param {HTMLElement} btn - 点击的按钮（保留以兼容原有调用签名）
     */
    window.switchCategory = function(category, btn) {
        // 从历史页/搜索页等非主页点击顶部分类标签时，先把路由同步回主页，避免旧页面残留
        if (typeof window.getCurrentPage === 'function' && window.getCurrentPage() !== 'home'
            && typeof window.switchPage === 'function') {
            window.switchPage('home');
        }

        // 更新标签激活状态
        window._syncCategoryTabs(category);

        _currentCategory = category;
        _currentPage = category;

        // 收藏分类：进入即把播放列表锁定为整份收藏，覆盖所有入口（分类标签点击、showFavorites、
        // 手势滑动、returning 自动跳转），不再依赖「必须点具体卡片」才设列表。否则在收藏页直接按
        // 耳机/蓝牙下一首时 _currentDisplayList 仍是上一次栏目的列表，表现为“收藏没全部进入播放列表”。
        // 注意：此分支是收藏页播放列表修复的真正入口——之前只改了 showFavorites/点击 handler，
        // 而普通用户点分类标签走的是 switchCategory 而非 showFavorites。
        if (category === 'favorites' && typeof window.buildFavoritesDisplayList === 'function') {
            var _favDl = window.buildFavoritesDisplayList();
            if (_favDl && _favDl.length) {
                window._currentDisplayList = _favDl;
                window._playlistLockedByClick = true;
            }
        }

        // 行为埋点 P0：顶部分类视图进入（recommend/favorites/category/explore 等）
        try {
            if (window.trackBehavior && window.trackBehavior.event) {
                window.trackBehavior.event('enter_cat_' + category);
            }
        } catch (e) {}

        // 隐藏主电台列表，显示分类内容区，同时确保其他页面被隐藏
        var stationsSection = document.getElementById('stationsSection');
        var pageHome = document.getElementById('pageHome');
        if (stationsSection) stationsSection.style.display = 'none';
        if (pageHome) pageHome.style.display = 'block';
        // 切换分类时确保其他页面容器关闭（防止从"我的"/历史/搜索页切换分类后残留）
        ['pageMine', 'pageSearch', 'pageRecording', 'pageHistory', 'pageExplore'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el) el.classList.remove('active');
        });

        // 渲染分类内容
        _renderCategoryContent(category);
    };

    /**
     * 渲染分类内容
     * @param {string} category
     */
    function _renderCategoryContent(category) {
        var pageHome = document.getElementById('pageHome');
        if (!pageHome) return;

        switch (category) {
            case 'recommend':
                _renderRecommendPage(pageHome);
                break;
            case 'favorites':
                _renderFavoritesPage(pageHome);
                break;
            case 'news':
                _renderNewsPage(pageHome);
                break;
            case 'music':
                _renderMusicPage(pageHome);
                break;
            case 'others':
                _renderOthersPage(pageHome);
                break;
            case 'discover':
                _renderDiscoveryPage(pageHome);
                break;
            case 'category':
                if (typeof window.renderCategoryTilePage === 'function') {
                    window.renderCategoryTilePage(pageHome);
                } else {
                    _renderExplorePage(pageHome);
                }
                break;
            case 'explore':
                _renderExplorePage(pageHome);
                break;
        }
    }

    /**
     * 渲染推荐页（混合推荐 + 热度区块）
     */
    

    // 场景歌单 slot 判定（每日全天覆盖，任何时刻都展示一个场景）
    // 工作日: 5-9 morning / 9-11 light / 11-13 noon / 13-17 afternoon / 17-18 commute / 18-22 evening / 22-5 night
    // 周末/法定假日(含调休补班由服务器 /date-status 判定): 5-10 weekend_morning / 10-13 weekend_noon /
    //         13-18 weekend_afternoon / 18-22 evening / 22-5 night
    var SCENE_SLOT_SCHEDULE = {
        weekday: { cut: [5, 9, 11, 13, 17, 18, 22], keys: ['morning', 'light', 'noon', 'afternoon', 'commute', 'evening', 'night'] },
        weekend: { cut: [5, 10, 13, 18, 22], keys: ['weekend_morning', 'weekend_noon', 'weekend_afternoon', 'evening', 'night'] }
    };
    function _sceneSlotScheme(d) {
        // 优先用服务器判定的作息方案（法定假日→weekend；调休补班周六日→weekday）；未就绪退回本地星期判断
        if (window.DATE_STATUS && window.DATE_STATUS.scheme) {
            return window.DATE_STATUS.scheme === 'weekend' ? 'weekend' : 'weekday';
        }
        d = d || new Date();
        var day = d.getDay();
        return (day === 0 || day === 6) ? 'weekend' : 'weekday';
    }
    function _getCurrentSceneSlotKey(d) {
        d = d || new Date();
        var hour = d.getHours();
        var scheme = _sceneSlotScheme(d);
        var s = SCENE_SLOT_SCHEDULE[scheme];
        var key = s.keys[s.keys.length - 1]; // night（覆盖凌晨 0-5）
        for (var i = s.cut.length - 1; i >= 0; i--) {
            if (hour >= s.cut[i]) { key = s.keys[i]; break; }
        }
        return key;
    }
    function _getSceneTitle(pl) {
        if (!pl) return '';
        if (typeof window.tPlaylist === 'function') {
            var tp = window.tPlaylist(pl.key);
            if (tp && tp !== pl.key) return tp;
        }
        var keyMap = {
            morning: 'sceneMorning', afternoon: 'sceneAfternoon',
            evening: 'sceneEvening', night: 'sceneNight',
            weekend_morning: 'sceneWeekendMorning', weekend_afternoon: 'sceneWeekendAfternoon'
        };
        var key = keyMap[pl.key];
        if (key) {
            var t = window.t || function(k){return k;};
            var translated = t(key);
            if (translated && translated !== key) return translated;
        }
        return (pl.label || '').replace(/^[^\s]+\s/, '');
    }

    // 附近电台本地兜底：API 结果未就绪/失败时，从已加载的 window.stations 按国家+省份过滤
    // 电台 state 字段为英文全名或"城市 州码"（如 'California' / 'Los Angeles CA'）；
    // ip-api 的 state 是州码（'CA'），state_name 是英文全名（'California'）
    function _nearbyLocalFallback(geoCC, geoState, localLang) {
        var cc = (geoCC || '').toUpperCase();
        if (!cc) return [];
        var pool = (window.stations || []).filter(function(s) {
            return (s.countrycode || '').toUpperCase() === cc;
        });
        var stateName = (window.USER_LOCATION && window.USER_LOCATION.state_name) || '';
        var code = (geoState || '').toUpperCase();
        var picked = [];
        if (stateName) {
            picked = pool.filter(function(s) {
                return (s.state || '').toLowerCase().indexOf(stateName.toLowerCase()) >= 0;
            });
        }
        if (picked.length < 6 && code) {
            // 州码兜底：匹配 'CA' 这类独立出现或结尾的州码（如 'Los Angeles CA'）
            pool.forEach(function(s) {
                var st = (s.state || '').toUpperCase();
                if (!st || picked.indexOf(s) >= 0) return;
                if (st === code || st.indexOf(' ' + code) >= 0 || st.indexOf(code + ' ') >= 0) picked.push(s);
            });
        }
        if (!picked.length) picked = pool;   // 州省无匹配 → 国家级兜底
        // 有 GPS 经纬度时先按距离排序，否则按语种排序
        var _userLat = (window.USER_LOCATION && window.USER_LOCATION.geo_lat);
        var _userLon = (window.USER_LOCATION && window.USER_LOCATION.geo_long);
        if (typeof _userLat === 'number' && typeof _userLon === 'number') {
            picked.sort(function(a, b) {
                var aLat = a.geo_lat, aLon = a.geo_long;
                var bLat = b.geo_lat, bLon = b.geo_long;
                if (aLat == null || aLon == null) return 1;
                if (bLat == null || bLon == null) return -1;
                return _haversineDist(_userLat, _userLon, aLat, aLon)
                     - _haversineDist(_userLat, _userLon, bLat, bLon);
            });
        } else {
            // 本地语种优先排序（沿用场景歌单的排序逻辑）
            var _savedLang = window.currentLanguage;
            window.currentLanguage = localLang;
            _sortStationsByLang(picked);
            window.currentLanguage = _savedLang;
        }
        return picked.slice(0, 12);
    }

function _renderRecommendPage(container) {
        var _t = window.t || function(k) { return k; };
        // 重渲染前销毁旧跑马灯实例，避免 resize 监听与组件实例泄漏
        _destroyAllPeeks();
        var html = '<div class="category-content">';

        // 地理位置 / 设备语言环境（本地热播、附近电台筛选共用）
        var _geoCC = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
        var _geoState = (window.USER_LOCATION && window.USER_LOCATION.state) || null;  // 如 'CA', 'GD'
        var _deviceLang = 'en';
        try { _deviceLang = ((navigator.language || navigator.userLanguage || 'en').split('-')[0] || 'en').toLowerCase(); } catch(e) {}
        var langMap = {
            'zh': 'chinese', 'ja': 'japanese', 'ko': 'korean',
            'fr': 'french', 'de': 'german', 'ru': 'russian',
            'es': 'spanish', 'pt': 'portuguese', 'it': 'italian',
            'nl': 'dutch', 'ar': 'arabic', 'hi': 'hindi',
            'th': 'thai', 'vi': 'vietnamese', 'id': 'indonesian',
            'ms': 'malay', 'tr': 'turkish', 'pl': 'polish',
            'uk': 'ukrainian', 'sv': 'swedish', 'no': 'norwegian',
            'da': 'danish', 'fi': 'finnish', 'el': 'greek',
            'cs': 'czech', 'ro': 'romanian', 'hu': 'hungarian',
            'he': 'hebrew', 'fa': 'persian', 'bn': 'bengali',
            'ta': 'tamil', 'te': 'telugu', 'mr': 'marathi'
        };
        var localLang = langMap[_deviceLang] || 'english';
        // 附近电台：主路径取 _fetchNearbyStations 的异步查询结果；未就绪时用本地已加载电台兜底过滤
        // 走马灯首屏展示 30 个，点「更多」每次再进入 30 个，加载上限 90 个（兜底数据则一次全部展示）
        var _nearbyAll = (window.NEARBY_STATIONS || []);
        var _nearbyUsingFallback = false;
        if (!_nearbyAll.length && _geoCC) {
            _nearbyAll = _nearbyLocalFallback(_geoCC, _geoState, localLang);
            _nearbyUsingFallback = true;
        }
        var _nearbyShown = _nearbyUsingFallback ? _nearbyAll.length : Math.min(_nearbyAll.length, NEARBY_FIRST);
        // 附近电台栏目标题（走马灯栏目见下方「4. 附近电台」）
        var _stateName = (window.USER_LOCATION && window.USER_LOCATION.state_name) || '';
        var _sNames = _t('stateNames') || {};
        var _translatedState = _sNames[_stateName] || _sNames[_stateName.toLowerCase()] || _stateName;
        var _sectionTitle = _stateName ? _t('catNearbyStation') + ' · ' + _translatedState : _t('catNearbyStation');

        // 0. 猜你喜欢（个性化推荐，需从服务器下载，故先渲染网格骨架 + loading）
        html += '<div class="recommend-section collapsible" data-section-key="recommend-personal">';
        html += '<div class="recommend-header"><span class="recommend-icon">🎯</span><span class="recommend-title">' + _t('recommendPersonal') + '</span></div>';
        html += '<div class="recommend-grid" id="recommendGrid">';
        html += '<div class="recommend-loading">' + _t('loading') + '...</div>';
        html += '</div></div>';

        // 1. 本地热播（按国家筛选，优先 IP 位置，回退到设备语言；网格卡片，最多 RECOMMEND_GRID_MAX 条）
        var stationLang = langMap[_deviceLang] || 'english';
        var topDuration = window.TOP_DURATION_STATIONS || [];
        var localHot = [];
        if (_geoCC) {
            localHot = topDuration.filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoCC.toUpperCase(); });
        }
        if (!localHot.length) {
            localHot = (window.stations || [])
                .filter(function(s) { return s && (s.language || '').toLowerCase() === stationLang; })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
        }
        localHot = localHot.slice(0, RECOMMEND_GRID_MAX);
        if (localHot.length > 0) {
            html += _buildRecommendSection('📍', _t('catLocalHot'), localHot, 'recommend-local-hot', true);
        }

        // 2. 全球热播（网格卡片，最多 RECOMMEND_GRID_MAX 条）
        var globalHot = topDuration.slice(0, RECOMMEND_GRID_MAX);
        if (!globalHot.length) {
            globalHot = (window.stations || [])
                .filter(function(s) { return s && s.clickcount > 0; })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); })
                .slice(0, RECOMMEND_GRID_MAX);
        }
        if (globalHot.length > 0) {
            html += _buildRecommendSection('🔥', _t('catHot'), globalHot, 'recommend-global-hot');
        }

        // 3. 场景歌单（走马灯；按时段展示，每日全天覆盖，凌晨 22:00-5:00 显示“睡前放松”）
        var _playlistStations = null;
        var playlistsData = window.PLAYLISTS_DATA;
        if (playlistsData && playlistsData.playlists && playlistsData.playlists.length) {
            var slotKey = _getCurrentSceneSlotKey();
            var activePlaylist = null;
            for (var i = 0; i < playlistsData.playlists.length; i++) {
                if (playlistsData.playlists[i].key === slotKey) {
                    activePlaylist = playlistsData.playlists[i];
                    break;
                }
            }
            if (!activePlaylist && playlistsData.playlists.length > 0) activePlaylist = playlistsData.playlists[0];

            var _plTitle = activePlaylist ? _getSceneTitle(activePlaylist) : '';
            var _plDesc = (typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey + 'Desc') : (activePlaylist ? activePlaylist.description : ''));
            html += _buildPeekSectionHTML({
                icon: activePlaylist ? activePlaylist.label.split(' ')[0] : '🎧',
                title: _plTitle,
                sectionKey: 'recommend-playlist',
                desc: _plDesc,
                sectionClass: 'playlist-hero-section',
                sectionAttr: ' data-slot="' + slotKey + '"'
            });
            // 歌单电台一次性全部进入走马灯（不再分页、不再有"显示更多"按钮）
            if (activePlaylist && activePlaylist.stations && activePlaylist.stations.length) {
                _sortStationsByLang(activePlaylist.stations);
                _playlistStations = activePlaylist.stations;
            }
        }

        // 4. 附近电台（走马灯；首屏 30 个，点「更多」每次再进入 30 个，上限 90 个）
        if (_nearbyAll.length > 0) {
            html += _buildPeekSectionHTML({ icon: '📻', title: _sectionTitle, sectionKey: 'recommend-nearby-station' });
        }

        // 5. 新电台（最近24小时入库，夜间照常显示；无数据时整栏隐藏。首屏 30 个，点「更多」继续加载）
        html += _buildPeekSectionHTML({
            icon: '🆕',
            title: _t('newStations'),
            sectionKey: 'recommend-new',
            sectionId: 'newStationsSection',
            sectionStyle: 'display:none;'
        });

        html += _buildConnectivityHTML();
        html += '</div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);

        // 推荐页手风琴折叠：每次进入按保存状态恢复（初访默认展开「本地热播」，该栏目无数据时自动回退到首个栏目）
        // 存储键带 V3：初访默认展开项由「猜你喜欢」改为「本地热播」，沿用旧键会让已访问过的用户
        // 因保存状态里把本地热播记为「收起」而永远看不到新的默认项
        _enableAccordion(container, 'brRecommendCollapsedV3', true);

        // 各栏目跑马灯：折叠会隐藏容器（宽度为 0，无法算居中位移），展开后须重算
        _bindPeekReflow(container);

        // 同步数据的栏目立即挂载跑马灯（猜你喜欢/本地热播/全球热播已是网格卡片，无需挂载）
        if (_playlistStations && _playlistStations.length) _mountPeek('recommend-playlist', _playlistStations);
        if (_nearbyAll.length > 0) {
            _mountPeek('recommend-nearby-station', _nearbyAll.slice(0, _nearbyShown));
            _setPeekMore('recommend-nearby-station', _nearbyShown < Math.min(_nearbyAll.length, NEARBY_MAX), _loadMoreNearby);
        }

        // 加载"猜你喜欢"：常听 Top6 + AI 推荐
        _loadRecommendations(container);

        // 加载"新电台"（最近24小时入库，首屏30个）
        // 重渲染不重置已加载列表/分页偏移：有数据直接复用并立即恢复显示。
        // （不要"重渲染即作废在途请求并重发"：实测启动 3s 内有多处重渲染，会放大成请求风暴）
        if (_newStationsList.length) {
            var _nsSec = _newStationsEl();
            if (_nsSec) _nsSec.style.display = '';
            _mountPeek('recommend-new', _newStationsList);
            _setPeekMore('recommend-new', (_newStationsTotal - _newStationsOffset) > 0, _loadNewStations);
        } else {
            _loadNewStations();
        }
    }

    // ============ 新电台栏目（最近24小时入库）============
    var _newStationsOffset = 0;      // 已加载数量（即下次请求的 offset）
    var _newStationsTotal = 0;       // 接口返回的总数
    var _newStationsPageSize = 30;   // 每页条数（首屏与「更多」均为 30）
    var _newStationsLoading = false; // 防重复请求
    var _newStationsList = [];       // 已累积的电台（走马灯整体重挂载）
    var _newStationsRetry = 0;       // 连续失败次数（退避重试用）
    var _newStationsTimeoutMs = 12000; // 单次请求超时（弱网保护）

    function _newStationsEl() { return document.getElementById('newStationsSection'); }

    /**
     * 拉取新电台并累积进走马灯。第一页为空 → 隐藏整个栏目；每次加载 30 个
     *
     * 健壮性设计（修复"栏目偶尔整栏看不到"）：
     * 1) fetch 带 AbortController 超时 + 失败退避重试，避免弱网下 Promise 长期挂起把
     *    _newStationsLoading 永久卡在 true（一旦卡住，入口处直接 return，栏目此后永不出现）；
     * 2) 响应回调内重新 getElementById 取当前节点再写 style —— 修复前用的是函数入口处的旧引用，
     *    推荐页重渲染后会把 display 写到已卸载的旧节点，新节点一直 display:none（整栏看不见）；
     * 3) 用 reqOffset 校验并发；首屏响应整体替换列表，重渲染复用列表时不会重复累积。
     * 刻意不做"重渲染即作废在途请求"：慢响应下会被反复作废、重复请求，且可能"作废后无人接手"。
     */
    function _loadNewStations() {
        var section = _newStationsEl();
        if (!section || _newStationsLoading) return;
        _newStationsLoading = true;
        var reqOffset = _newStationsOffset;
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var url = apiBase + '/stations/new?limit=' + _newStationsPageSize + '&offset=' + reqOffset;
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, _newStationsTimeoutMs) : null;
        var _clearTimer = function() { if (timer) { clearTimeout(timer); timer = null; } };

        fetch(url, ctrl ? { mode: 'cors', signal: ctrl.signal } : { mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(d) {
                _clearTimer();
                _newStationsLoading = false;
                _newStationsRetry = 0;
                var sec = _newStationsEl();          // 关键：取当前节点，而非函数入口时的旧引用
                if (!sec) return;
                if (reqOffset !== _newStationsOffset) return;   // 该页已被并发处理过，丢弃
                var list = d.data || d.stations || [];
                if (list.length === 0) {
                    // 没有更多新电台
                    if (_newStationsList.length === 0) sec.style.display = 'none';
                    _setPeekMore('recommend-new', false, null);
                    return;
                }
                // 有新电台：显示栏目并把累积结果整体交给走马灯
                sec.style.display = '';
                _newStationsTotal = d.total || 0;
                // 首屏整体替换（重渲染复用列表时不会重复累积），翻页追加
                _newStationsList = reqOffset === 0 ? list : _newStationsList.concat(list);
                _newStationsOffset = reqOffset + list.length;
                _mountPeek('recommend-new', _newStationsList);
                var remaining = _newStationsTotal - _newStationsOffset;
                var hasMore = remaining > 0 && list.length >= _newStationsPageSize;
                _setPeekMore('recommend-new', hasMore, _loadNewStations);
            })
            .catch(function() {
                _clearTimer();
                _newStationsLoading = false;
                var sec = _newStationsEl();
                if (!sec) return;
                if (_newStationsRetry < 2) {
                    // 弱网/偶发失败：1s、2s 退避重试，避免一击不中就永久空白
                    _newStationsRetry++;
                    setTimeout(function() { _loadNewStations(); }, 1000 * _newStationsRetry);
                    return;
                }
                // 重试仍失败：还没有数据则隐藏栏目（避免空占位）；已有数据则保留并给「更多」重试入口
                if (_newStationsList.length === 0) {
                    sec.style.display = 'none';
                } else {
                    _setPeekMore('recommend-new', true, _loadNewStations);
                }
            });
    }

    /** 「更多」按钮统一由 _setPeekMore 接管，此处保留兼容入口 */
    window.showMoreNewStations = function() {
        _loadNewStations();
    };

    /** 重新加载"猜你喜欢"（登录后调用） */
    window._refreshRecommendations = function() {
        var grid = document.getElementById('recommendGrid');
        if (!grid) return;
        // 清除每日缓存，确保刷新时重新获取
        try { localStorage.removeItem('br_recommend_cache'); } catch(e) {}
        grid.innerHTML = '<div class="recommend-loading">' + (window.t ? window.t('loading') : '加载中') + '...</div>';
        _loadRecommendations();
    };

    // ================= 推荐页跑马灯（PeekCarousel）通用管理 =================
    var RECOMMEND_GRID_MAX = 12;  // 推荐页网格栏目（猜你喜欢/本地热播/全球热播）条数上限
    var NEARBY_FIRST = 30;   // 附近电台首屏条数
    var NEARBY_STEP = 30;    // 附近电台每次「更多」追加条数
    var NEARBY_MAX = 90;     // 附近电台加载上限
    var HOT_MAX = 30;        // 热播上限：本地热播/全球热播的栏目与"查看全部"列表均不超过 30 条

    /**
     * 构建推荐区块（网格布局）：推荐页的「本地热播」「全球热播」使用
     * @param {boolean} defaultExpand 初访（无保存的折叠状态）时是否默认展开本栏目；
     *        由 _enableAccordion 识别，本栏目无数据未渲染时自动回退到首个栏目
     */
    function _buildRecommendSection(icon, title, stationsList, secKey, defaultExpand) {
        if (!stationsList || stationsList.length === 0) return '';
        _sectionStationsMap[secKey] = stationsList; // 登记栏目完整数组，供播放时写入队列
        var _t = window.t || function(k) { return k; };
        var html = '<div class="recommend-section collapsible" data-section-key="' + secKey + '"'
            + (defaultExpand ? ' data-default-expand="1"' : '') + '>';
        html += '<div class="recommend-header"><span class="recommend-icon">' + icon + '</span><span class="recommend-title">' + title + '</span></div>';
        html += '<div class="recommend-grid">';
        stationsList.forEach(function(station) {
            html += _buildRecommendCard(station);
        });
        html += '</div></div>';
        return html;
    }

    /**
     * 构建推荐卡片（网格形式）：推荐页的猜你喜欢/本地热播/全球热播使用
     */
    function _buildRecommendCard(station) {
        // 硬闸门：无 URL（播放不了）或无名（只能显示占位「电台」）的条目一律不生成卡片，
        // 避免匿名场景历史反查残留被渲染成幽灵卡片
        if (!station || !(station.url_resolved || station.url)) return '';
        if (!(station.name || station.station_name)) return '';
        var name = _escapeHtml(station.name || station.station_name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var url = station.url_resolved || station.url || '';
        var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
        var isPlaying = _peekIsPlaying(station);
        var cls = 'recommend-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        return '<button type="button" class="' + cls + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(station.favicon, 'recommend-card-icon', '')
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="recommend-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + '</div>'
            + '</button>';
    }

    var _peekInstances = {};   // sectionKey -> 跑马灯实例
    var _peekIdxMap = {};      // sectionKey -> 上次焦点位（重挂载后据此恢复视图位置）
    var _peekMoreState = {};   // sectionKey -> { action: 「更多」按钮回调 }
    var _peekStations = {};    // sectionKey -> 该跑马灯所属电台数组（peek 播放时写入 _currentDisplayList 供换台循环）

    /** 热度简写：3206 → 3.2k */
    function _peekHeat(v) {
        var n = parseInt(v, 10) || 0;
        if (n <= 0) return '';
        if (n >= 10000) return (n / 10000).toFixed(1) + 'w';
        if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
        return String(n);
    }

    /** 是否正在播放该电台
     *  判定源与 markStationConnected 同源：优先用播放核心记录的当前电台
     *  （推荐页电台多数不在 stations(240) 内，只比对 stations[currentStationIndex] 会永远判 false） */
    function _peekIsPlaying(station) {
        var url = station.url_resolved || station.url || '';
        if (!url) return false;
        var cur = _currentPlayingStation
            || (window.__BR && window.__BR._currentPlayingStation)
            || (window.currentStationIndex >= 0 && window.stations ? window.stations[window.currentStationIndex] : null);
        if (!cur) return false;
        return cur.url_resolved === url || cur.url === url;
    }

    /** 跑马灯卡片（视觉同 C2 原型；保留 .recommend-card 类以复用点击播放/长按收藏） */
    function _buildRecommendPeekCard(station, idx) {
        var name = _escapeHtml(station.name || station.station_name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var lang = String(station.languagecodes || '').split(',')[0].trim().slice(0, 2).toUpperCase();
        var url = station.url_resolved || station.url || '';
        var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
        var isPlaying = _peekIsPlaying(station);
        var heat = _peekHeat(station.clickcount);
        var sid = station.id || station.station_uuid || station.station_id || '';
        var cls = 'recommend-card peek-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        return '<div class="' + cls + '" data-peek-idx="' + idx + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + '<div class="peek-icon-wrap">' + window._faviconImgTag(station.favicon, 'recommend-card-icon', '') + '</div>'
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + (lang ? '<span class="peek-lang">' + lang + '</span>' : '')
            + '<span class="recommend-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + (delayMs > 0 ? '<span class="peek-delay">' + delayMs + 'ms</span>' : '')
            + '</div>'
            // 跳动条常驻 DOM，由 CSS 按 .playing 控制显隐（visibility 保留占位，避免起播瞬间卡片高度跳动；
            // 也避免必须整栏重渲染才能出现跳动条）
            + '<div class="play-indicator" aria-hidden="true"><span class="bar"></span><span class="bar"></span><span class="bar"></span></div>'
            + '<div class="peek-bottom">'
            + '<span class="peek-bottom-left">' + (heat ? '<span class="peek-heat">' + heat + '</span>' : '') + '</span>'
            // 右下角：语速徽标（慢/中/快）；未测量语速的电台返回空串，此处留空不留占位
            + _speechRateBadge(station)
            + '</div>'
            + '</div>';
    }

    /** 取栏目容器 */
    function _peekSectionEl(key) {
        return document.querySelector('.recommend-section[data-section-key="' + key + '"]');
    }

    /**
     * 生成栏目跑马灯骨架（header + peek-stage + peek-bar）
     * opts: { icon, title, sectionKey, defaultExpand, desc, sectionId, sectionStyle, sectionClass, sectionAttr }
     */
    function _buildPeekSectionHTML(opts) {
        var _t = window.t || function(k) { return k; };
        var cls = 'recommend-section collapsible' + (opts.sectionClass ? ' ' + opts.sectionClass : '');
        var html = '<div class="' + cls + '"'
            + (opts.sectionId ? ' id="' + opts.sectionId + '"' : '')
            + ' data-section-key="' + opts.sectionKey + '"'
            + (opts.defaultExpand ? ' data-default-expand="1"' : '')
            + (opts.sectionAttr || '')
            + (opts.sectionStyle ? ' style="' + opts.sectionStyle + '"' : '')
            + '>';
        html += '<div class="recommend-header">';
        html += '<span class="recommend-icon">' + opts.icon + '</span>';
        if (opts.desc) {
            html += '<div class="recommend-header-text">';
            html += '<div class="recommend-title">' + opts.title + '</div>';
            html += '<div class="playlist-hero-desc">' + opts.desc + '</div>';
            html += '</div>';
        } else {
            html += '<span class="recommend-title">' + opts.title + '</span>';
        }
        html += '</div>';
        html += '<div class="peek-stage">';
        html += '<div class="peek-container" data-peek-view>';
        html += '<div class="peek-track" data-peek-track>';
        html += '<div class="recommend-loading">' + _t('loading') + '...</div>';
        html += '</div></div>';
        html += '<div class="peek-bar">';
        html += '<div class="peek-nav" data-peek-nav style="display:none;">';
        html += '<button type="button" data-peek-prev aria-label="' + (_t('prev') || '上一张') + '">‹</button>';
        html += '<span class="peek-counter"><b class="peek-cur" data-peek-num>1</b>/<span class="peek-total" data-peek-total>0</span></span>';
        html += '<button type="button" data-peek-next aria-label="' + (_t('next') || '下一张') + '">›</button>';
        html += '</div>';
        html += '<button type="button" class="peek-more" data-peek-more style="display:none;" onclick="_peekMoreClick(this)">' + (_t('peekMore') || '更多') + ' ▸</button>';
        html += '</div>';
        html += '</div>';
        html += '</div>';
        return html;
    }

    /** 「更多」按钮点击入口（全局，供骨架内联 onclick 调用） */
    window._peekMoreClick = function(btn) {
        if (!btn) return;
        var sec = btn.closest ? btn.closest('.recommend-section') : null;
        if (!sec) return;
        var st = _peekMoreState[sec.getAttribute('data-section-key')];
        if (st && typeof st.action === 'function') st.action();
    };

    /** 设置/隐藏栏目的「更多」按钮（走马灯下方最右端） */
    function _setPeekMore(key, hasMore, action) {
        _peekMoreState[key] = { action: action };
        var sec = _peekSectionEl(key);
        if (!sec) return;
        var btn = sec.querySelector('[data-peek-more]');
        if (!btn) return;
        if (hasMore && typeof action === 'function') {
            btn.style.display = '';
            btn.innerHTML = (window.t ? window.t('peekMore') : '更多') + ' ▸';
        } else {
            btn.style.display = 'none';
        }
    }

    /** 销毁指定栏目跑马灯（记录焦点位，供重挂载后保持视图不跳回第一张） */
    function _destroyPeek(key) {
        var inst = _peekInstances[key];
        if (!inst) return;
        try { _peekIdxMap[key] = inst.index(); } catch (e) {}
        try { inst.destroy(); } catch (e) {}
        delete _peekInstances[key];
        delete _peekStations[key];
        delete _sectionStationsMap[key];
    }

    /** 销毁全部跑马灯实例（页面重渲染前调用；保留焦点位以便恢复视图） */
    function _destroyAllPeeks() {
        Object.keys(_peekInstances).forEach(function(k) { _destroyPeek(k); });
        _peekInstances = {};
    }

    /** 栏目 loading / empty 占位（不挂载组件） */
    function _setPeekNotice(key, state) {
        _destroyPeek(key);
        var sec = _peekSectionEl(key);
        if (!sec) return;
        var track = sec.querySelector('[data-peek-track]');
        if (!track) return;
        track.style.transition = 'none';
        track.style.transform = 'none';
        track.removeAttribute('data-v');
        var nav = sec.querySelector('[data-peek-nav]');
        if (nav) nav.style.display = 'none';
        var _t = window.t || function(k) { return k; };
        if (state === 'loading') {
            track.innerHTML = '<div class="recommend-loading">' + _t('loading') + '...</div>';
        } else {
            track.innerHTML = '<div class="recommend-empty">' + (window.t ? window.t('noRecommendData') : '暂无推荐') + '</div>';
        }
    }

    /** 挂载/更新指定栏目的跑马灯：渲染 3N 张卡 + 实例化组件 + 绑定卡片事件 */
    function _mountPeek(key, stations) {
        var sec = _peekSectionEl(key);
        if (!sec || !window.PeekCarousel) return;
        var track = sec.querySelector('[data-peek-track]');
        var view = sec.querySelector('[data-peek-view]');
        if (!track || !view) return;
        if (!stations || !stations.length) { _setPeekNotice(key, 'empty'); return; }
        _destroyPeek(key);
        var totalEl = sec.querySelector('[data-peek-total]');
        if (totalEl) totalEl.textContent = String(stations.length);
        _peekInstances[key] = window.PeekCarousel.create({
            container: view,
            track: track,
            cardWidth: 144,
            gap: 8,
            items: stations,
            renderCard: function (item, idx) { return _buildRecommendPeekCard(item, idx); },
            prevEl: sec.querySelector('[data-peek-prev]'),
            nextEl: sec.querySelector('[data-peek-next]'),
            numEl: sec.querySelector('[data-peek-num]'),
            afterRender: function (el) {
                // 复用点击播放绑定；收藏走全局长按逻辑（按卡片 data-url 命中，不依赖卡片上的星标按钮）
                _bindCategoryItemEvents(el);
            }
        });
        // 记下该跑马灯对应的电台数组，供卡片点击时写入 _currentDisplayList（播放列表）
        _peekStations[key] = stations;
        _sectionStationsMap[key] = stations; // 登记栏目完整数组，供播放时写入队列
        var nav = sec.querySelector('[data-peek-nav]');
        if (nav) nav.style.display = (stations.length > 1 ? 'flex' : 'none');
        // 同一栏目重渲染（数据就绪/位置更新/点「更多」等路径都会重建）时保持焦点卡不跳回第一张
        var keep = _peekIdxMap[key];
        if (keep > 0 && keep < stations.length && _peekInstances[key]) {
            try { _peekInstances[key].goTo(keep); } catch (e) {}
        }
    }

    /** 栏目折叠/展开后重算居中位移（折叠时容器宽度为 0，无法计算位移） */
    function _bindPeekReflow(container) {
        container.querySelectorAll('.recommend-section[data-section-key] .recommend-header').forEach(function(hdr) {
            if (hdr._peekReflowBound) return;
            hdr._peekReflowBound = true;
            hdr.addEventListener('click', function() {
                setTimeout(function() {
                    var sec = hdr.closest ? hdr.closest('.recommend-section') : null;
                    if (!sec) return;
                    var inst = _peekInstances[sec.getAttribute('data-section-key')];
                    if (inst) { try { inst.reflow(); } catch (e) {} }
                }, 30);
            });
        });
    }

    /** 附近电台「更多」：每次再进入 30 个，上限 90 个 */
    function _loadMoreNearby() {
        var list = window.NEARBY_STATIONS || [];
        var cap = Math.min(list.length, NEARBY_MAX);
        var inst = _peekInstances['recommend-nearby-station'];
        var cur = inst ? inst.total() : 0;
        var next = Math.min(cur + NEARBY_STEP, cap);
        if (next <= cur) { _setPeekMore('recommend-nearby-station', false, null); return; }
        _mountPeek('recommend-nearby-station', list.slice(0, next));
        _setPeekMore('recommend-nearby-station', next < cap, _loadMoreNearby);
    }

    /**
     * 加载"猜你喜欢"：常听 Top6 + AI 推荐 6 个
     * 每日缓存：同一天内不再重新加载
     * 历史优先：有收听记录始终展示在前
     */
    function _loadRecommendations(container) {
        var grid = document.getElementById('recommendGrid');
        if (!grid) return;
        var CACHE_KEY = 'br_recommend_cache';
        var CACHE_VER = 5; // 缓存版本，代码逻辑变更时 +1 以废弃旧缓存（5：配比改为常听6+AI6，废弃旧的8+4缓存）
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1').replace('/v1', '/v2');
        var MAX_TOTAL = 12;
        var MAX_HISTORY = 6;   // 常听电台最多 6 个
        var today = new Date().toISOString().slice(0, 10);
        var loadingDone = false;

        // 每日缓存：同一天内且版本匹配则直接展示，不再重新请求
        try {
            var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
            if (cached && cached.date === today && cached.ver === CACHE_VER && Array.isArray(cached.stations) && cached.stations.length > 0) {
                _renderStations(cached.stations);
                loadingDone = true;
                return;
            }
        } catch(e) {}

        function _saveCache(stations) {
            // 只有完整结果（≥MAX_TOTAL 个）才缓存，避免不完整结果被反复使用
            if (!stations || stations.length < MAX_TOTAL) return;
            try {
                localStorage.setItem(CACHE_KEY, JSON.stringify({ ver: CACHE_VER, date: today, stations: stations }));
            } catch(e) {}
        }

        /** 只保留「可播放 + 有真实名称」的条目（与 _buildRecommendCard 硬闸门一致），
         *  使渲染条目数与实际卡片数一致，不残留空卡片位 */
        function _usableStations(stations) {
            return (stations || []).filter(function(s) {
                if (!s) return false;
                if (!(s.url_resolved || s.url)) return false;
                if (!(s.name || s.station_name)) return false;
                return true;
            });
        }

        function _renderStations(stations) {
            if (!grid.isConnected) return;
            stations = _usableStations(stations);
            if (stations.length === 0) {
                grid.innerHTML = '<div class="recommend-empty">' + (window.t ? window.t('noRecommendData') : '暂无推荐') + '</div>';
                return;
            }
            var gridHtml = '';
            stations.forEach(function(station) { gridHtml += _buildRecommendCard(station); });
            grid.innerHTML = gridHtml;
            _bindCategoryItemEvents(grid);
        }

        // 用本地推荐补齐到 MAX_TOTAL 个
        function _padWithLocal(stations) {
            if (!stations) stations = [];
            if (stations.length >= MAX_TOTAL) return stations;
            var seen = {};
            stations.forEach(function(s) {
                var key = s.url || s.url_resolved || s.id || s.station_id || s.name || '';
                if (key) seen[key] = true;
            });
            var localResults = _localRecommend();
            (localResults || []).forEach(function(s) {
                if (stations.length >= MAX_TOTAL) return;
                var key = s.url || s.url_resolved || s.id || s.station_id || s.name || '';
                if (key && !seen[key]) {
                    seen[key] = true;
                    stations.push(s);
                }
            });
            return stations;
        }

        function _fallbackToLocal(historyStations) {
            if (loadingDone) return;
            loadingDone = true;
            // 不写缓存：fallback 结果可能不完整（缺 AI 推荐）
            if (historyStations && historyStations.length > 0) {
                var padded = _padWithLocal(historyStations.slice(0, MAX_TOTAL));
                _renderStations(padded);
                return;
            }
            var localResults = _localRecommend();
            if (localResults && localResults.length > 0) {
                _renderStations(localResults.slice(0, MAX_TOTAL));
            } else {
                _renderStations([]);
            }
        }

        function _safeRender(stations) {
            if (loadingDone) return;
            loadingDone = true;
            if (stations && stations.length > 0) {
                // 不足 MAX_TOTAL 个时用本地推荐补齐
                var padded = _padWithLocal(stations);
                _saveCache(padded);
                _renderStations(padded);
            } else {
                _fallbackToLocal();
            }
        }

        // 1. 获取收听历史 Top8
        var historyPromise = _getHistoryTopStations(MAX_HISTORY);

        // 历史超时兜底（仅保护历史获取，不涉及 AI）
        var historyTimeoutId = setTimeout(function() {
            if (loadingDone) return;
            historyPromise.then(function(history) {
                if (!loadingDone) _fallbackToLocal(history || []);
            }).catch(function() {
                if (!loadingDone) _fallbackToLocal();
            });
        }, 10000);

        historyPromise.then(function(historyStations) {
            if (loadingDone) return;
            clearTimeout(historyTimeoutId); // 历史已回来，取消历史超时
            // 猜你喜欢 = 常听最多 MAX_HISTORY(6) 个 + AI 推荐 6 个（合计 MAX_TOTAL 12 个）；
            // AI 侧多取候选（12 个），与常听去重后仍能补足 6 个 AI 卡片
            var aiLimit = MAX_TOTAL;
            // 2. 获取 AI 推荐补齐剩余（最多 MAX_TOTAL 个）
            // AI 请求较慢（调外部 LLM），单独设 30 秒超时
            var aiTimeoutId = setTimeout(function() {
                if (loadingDone) return;
                // AI 超时，仅展示历史
                _safeRender(historyStations ? historyStations.slice(0, MAX_TOTAL) : null);
            }, 30000);
            var token = '';
            try { token = localStorage.getItem('brUserToken') || ''; } catch(e) {}
            var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
            // 匿名个性化：附带设备 UUID（登录用户服务端以 user_id 优先，忽略 device_id）
            var recQuery = 'limit=' + aiLimit;
            try {
                var recDev = (typeof window.getDeviceId === 'function') ? window.getDeviceId() : '';
                if (recDev) recQuery += '&device_id=' + encodeURIComponent(recDev);
            } catch(e) {}

            fetch(apiBase + '/ai/recommendations?' + recQuery, { headers: headers })
            .then(function(r) {
                if (!r.ok) { throw new Error('HTTP ' + r.status); }
                return r.json();
            })
            .then(function(d) {
                if (loadingDone) return;
                clearTimeout(aiTimeoutId);
                var aiList = d.data || [];
                var seen = {};
                var merged = [];
                // 历史 Top 优先（保留收听顺序）
                (historyStations || []).forEach(function(st) {
                    var key = st.url || st.url_resolved || st.id || st.station_id || st.name || '';
                    if (key && !seen[key]) {
                        seen[key] = true;
                        merged.push(st);
                    }
                });
                // AI 推荐去重补位（最多补 aiLimit 个）
                aiList.forEach(function(st) {
                    var key = st.url || st.url_resolved || st.id || st.station_id || st.name || '';
                    if (key && !seen[key] && merged.length < MAX_TOTAL) {
                        seen[key] = true;
                        merged.push(st);
                    }
                });
                _safeRender(merged.length > 0 ? merged : null);
            })
            .catch(function() {
                if (loadingDone) return;
                clearTimeout(aiTimeoutId);
                // AI 请求失败，仅展示历史
                _safeRender(historyStations ? historyStations.slice(0, MAX_TOTAL) : null);
            });
        }).catch(function() {
            if (!loadingDone) _fallbackToLocal();
        });
    }

    /**
     * 渲染收藏页（按新闻/音乐分组）
     */
    function _renderFavoritesPage(container) {
        var _t = window.t || function(k) { return k; };
        // 先用 stations 全量数据补全老收藏/云端同步收藏缺失的 favicon、delay_ms、countrycode 等字段，
        // 否则收藏卡会显示默认图标、延迟未知（灰色星），与 displayFavoritesList 的补全行为保持一致
        if (typeof window.enrichFavorites === 'function') {
            try { window.enrichFavorites(); } catch (e) { console.warn('[renderFavoritesPage] enrichFavorites 失败:', e); }
        }
        if (!Array.isArray(favorites) || favorites.length === 0) {
            container.innerHTML = '<div class="category-content"><div class="category-empty">' + _t('noFavStation') + '</div></div>';
            return;
        }
        // 「全部电台」本身也是手风琴的一项（与自定义分组共用 .fav-group 结构与 toggle 委托），
        // 展开态由 station-groups.js 的 expandedId 统一管理，默认展开。
        // 必须先于分组区块算出来：展开态由 station-groups.js 的 expandedId 统一管理，默认展开。
        var allId = (window.FavGroups && window.FavGroups.ALL_ID) || '__all__';
        var allOpen = (window.FavGroups && window.FavGroups.isOpen) ? window.FavGroups.isOpen(allId) : true;
        // 直接以 favorites 原数组下标遍历（idx 即为 favorites 数组下标），使卡片 id 与
        // station-renderer 的 updateStationHighlight、cache-system 的 fromFavorites 索引保持一致。
        var _favRendered = 0;
        var _cardParts = [];
        favorites.forEach(function(station, idx) {
            if (!station) return;
            _favRendered++;
            // 折叠时不构建卡片 DOM：收藏量大时省掉一次全量渲染
            if (allOpen) _cardParts.push(_buildStationCard(station, idx, 'fav'));
        });
        var gridHtml;
        if (_favRendered === 0) {
            gridHtml = '<div class="category-empty">' + _t('noFavStation') + '</div>';
        } else if (allOpen) {
            gridHtml = '<div class="category-grid" id="favGrid">' + _cardParts.join('') + '</div>';
        } else {
            gridHtml = '';
        }
        // 「全部电台」折叠头：data-group-id 只挂在头部、外层不带，这样拖拽悬停到
        // 「全部电台」区域不会被识别为可投放目标（卡片本来就在其中，投进去无意义）
        var allBody = gridHtml;
        var allTitle = '<div class="fav-group fav-group-all' + (allOpen ? ' open' : '') + '" data-group-id="' + allId + '">'
            + '<div class="fav-group-header" data-action="toggle" data-group-id="' + allId + '">'
            + '<span class="fav-group-caret">' + (allOpen ? '▾' : '▸') + '</span>'
            + '<span class="fav-group-name">' + _t('fgAllStations') + '</span>'
            + '<span class="fav-group-actions" style="display:none"></span>'
            + '<span class="fav-group-count">' + _favRendered + '</span>'
            + '</div>'
            + '<div class="fav-group-body"' + (allOpen ? '' : ' style="display:none"') + '>' + allBody + '</div>'
            + '</div>';
        // 「我的分组」手风琴区块（新建/重命名/解散/拖拽入组），见 station-groups.js。
        // 分组在上、「全部电台」在下：拖拽源在下方，目标分组始终在顶部可见，便于入组。
        var groupsHtml = (window.FavGroups && window.FavGroups.renderSectionHTML) ? window.FavGroups.renderSectionHTML() : '';
        container.innerHTML = '<div class="category-content">' + groupsHtml + allTitle + _buildConnectivityHTML() + '</div>';
        _bindFavoritesItemEvents(container);
        if (window.FavGroups && window.FavGroups.bind) window.FavGroups.bind(container);
    }

    /**
     * 构建分组区块（网格布局）
     */
    function _buildGroupSection(title, icon, stationsList, groupKey) {
        if (!stationsList || stationsList.length === 0) return '';
        _sectionStationsMap[groupKey] = stationsList; // 登记栏目完整数组，供播放时写入队列
        var html = '<div class="recommend-section collapsible" data-section-key="' + groupKey + '">';
        html += '<div class="recommend-header"><span class="recommend-icon">' + icon + '</span><span class="recommend-title">' + title + '</span>';
        html += '<span class="category-row-count">' + stationsList.length + ((window.t||function(k){return k;})('stationUnit')||'台') + '</span></div>';
        html += '<div class="category-grid">';
        stationsList.forEach(function(station, idx) {
            html += _buildStationCard(station, idx, groupKey);
        });
        html += '</div></div>';
        return html;
    }

    /**
     * 构建收藏页卡片（带 data-fav-index 和 data-url）
     */
    function _buildFavCard(station, favIdx) {
        var name = _escapeHtml(station.name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : (station.favicon || 'app-icon.png');
        var url = station.url_resolved || station.url || '';
        var isPlaying = window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex] && (window.stations[window.currentStationIndex].url_resolved === url || window.stations[window.currentStationIndex].url === url);
        var cardCls = 'station-card favorited' + (isPlaying ? ' playing' : '');

        return '<button type="button" class="' + cardCls + '" data-url="' + url + '" data-fav-index="' + favIdx + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '">'
            + window._faviconImgTag(station.favicon, 'station-card-icon', '')
            + '<div class="station-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="station-card-meta">'
            + (flag ? '<span>' + flag + '</span>' : '')
            + '<span class="station-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                        + '</div>'
                        + '</button>';
    }

    /**
     * 收藏页点击电台 → 决定耳机/通知栏的换台范围（「播放列表」）。
     *   分组内的卡片 → 该分组的电台；「全部电台」或不在任何分组容器内 → 整份收藏。
     * 复用 _applyColumnFromEl 的收藏分组分支（同一套判定，避免两处逻辑漂移）；
     * 分组判定未命中（DOM 结构变动等）时兜底整份收藏，保证列表一定被设置。
     * @param {Element} el 被点击的卡片
     * @returns {Array|null} 已写入的播放列表
     */
    function _applyFavoritesPlaylist(el) {
        var list = _applyColumnFromEl(el);
        if (!list || !list.length) {
            list = (typeof window.buildFavoritesDisplayList === 'function') ? window.buildFavoritesDisplayList() : null;
            if (list && list.length) {
                window._playlistLockedByClick = true;
                window._currentDisplayList = list;
            }
        }
        return list;
    }
    window._applyFavoritesPlaylist = _applyFavoritesPlaylist;

    /**
     * 绑定收藏页点击事件：播放并移到首位
     */
    function _bindFavoritesItemEvents(container) {
        container.querySelectorAll('.station-card').forEach(function(btn) {
            btn.addEventListener('click', function() {
                // 通过 data-url 在 favorites 中查找
                var url = btn.getAttribute('data-url');
                // 点击收藏页电台 = 明确选择该栏目，换台范围取「卡片所在的分组」（分组内卡片）
                // 或整份收藏（「全部电台」）。见 _applyFavoritesPlaylist。
                // 必须放在早退判断之前：url 缺失或 favIdx 未命中时也要保证列表已设置，
                // 否则耳机/蓝牙换台会停在旧栏目列表。
                _applyFavoritesPlaylist(btn);
                if (!url) {
                    // 云同步收藏可能只有 id 无 url：从卡片内嵌 JSON 还原对象后按 uuid 解析播放地址。
                    // （原实现在此误传尚未赋值的 station 变量 → 该分支恒为 undefined，点了没反应。）
                    var _noUrlFav = null;
                    try {
                        var _rawSt = btn.getAttribute('data-station');
                        if (_rawSt) _noUrlFav = JSON.parse(_rawSt);
                    } catch (e) { _noUrlFav = null; }
                    if (!_noUrlFav || (!_noUrlFav.url && !_noUrlFav.url_resolved)) {
                        if (window.showStatusMsg) window.showStatusMsg('该收藏缺少播放地址，请下拉刷新后重试');
                        return;
                    }
                    // 优先换用 favorites 中的同一对象：解析出的地址才能写回收藏并同步到分组列表
                    var _nu = _noUrlFav.station_uuid || _noUrlFav.stationuuid || _noUrlFav.id || '';
                    if (_nu) {
                        for (var _ni = 0; _ni < favorites.length; _ni++) {
                            var _nf = favorites[_ni];
                            if (_nf && (_nf.station_uuid === _nu || _nf.stationuuid === _nu || _nf.id === _nu)) {
                                _noUrlFav = _nf;
                                break;
                            }
                        }
                    }
                    if (typeof window._playFavoriteById === 'function') window._playFavoriteById(_noUrlFav, btn);
                    return;
                }
                var favIdx = -1;
                for (var i = 0; i < favorites.length; i++) {
                    var s = favorites[i];
                    if (s && (s.url_resolved === url || s.url === url)) { favIdx = i; break; }
                }
                if (favIdx < 0 || favIdx >= favorites.length) return;

                var station = favorites[favIdx];

                // 同时把收藏移到第一位（与旧版 playFavorite 相同逻辑）
                if (favIdx > 0) {
                    favorites.splice(favIdx, 1);
                    favorites.unshift(station);
                    if (typeof window.saveFavorites === 'function') window.saveFavorites();
                }

                // 重排后刷新一次播放列表：让“正在播放的台”排在第 0 位（分组内点击则在该分组内第 0 位），
                // 使播放列表顺序与收藏页视觉顺序一致、cur=0，耳机 next/prev 直观环绕。
                _applyFavoritesPlaylist(btn);

                // 在 stations 中查找索引
                var url = station.url_resolved || station.url || '';
                var stationIdx = -1;
                for (var i = 0; i < (window.stations || []).length; i++) {
                    var s = window.stations[i];
                    if (s && (s.url_resolved === url || s.url === url)) {
                        stationIdx = i;
                        break;
                    }
                }

                // 播放列表已在点击处理开头按「卡片所在分组」统一设置（见上方 _applyFavoritesPlaylist）

                if (stationIdx >= 0 && typeof window.playStation === 'function') {
                    if (typeof window._mergeStationFields === 'function') {
                        window._mergeStationFields(stations[stationIdx], station);
                    }
                    window.playStation(stationIdx);
                } else if (typeof window.playStationByUrl === 'function') {
                    var sid = station.id || station.station_uuid || station.station_id || '';
                    window.playStationByUrl(url, station.name, station.favicon, sid, station);
                }

                // 重绘收藏页（电台已移到首位）
                if (typeof window._renderFavoritesPage === 'function') {
                    var pageHome = document.getElementById('pageHome');
                    if (pageHome) window._renderFavoritesPage(pageHome);
                }
            });
        });
    }

    /**
     * 渲染新闻页（按国家/地域分组；本地新闻按 state 分组）
     */
    function _renderNewsPage(container) {
        function _score(s) { return (s.clickcount || 0) * 1.0 - (s.delay_ms || 0) * 0.003; }

        var all = (window.stations || [])
            .filter(function(s) {
                var tags = (s.tags || '').toLowerCase();
                var isNews = /news|talk|information|current/i.test(tags) && !/crosstalk|comed(?:y|ian)/i.test(tags);
                if (!isNews) return false;
                // 语言过滤：非"全部"时按当前语言筛选（数据未按语言过滤时才需要）
                if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'recommend' && currentLanguage !== 'favorites' && !window._dataIsLangFiltered) {
                    return (s.language || '').toLowerCase().indexOf(currentLanguage.toLowerCase()) !== -1;
                }
                return true;
            })
            .sort(function(a, b) { return _score(b) - _score(a); });

        if (all.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (window.t('noNewsStation') || '暂无新闻电台') + '</div>' + _buildConnectivityHTML();
            return;
        }

        // 按国家分组
        var grouped = {};
        all.forEach(function(st) {
            var code = st.countrycode || '__unknown';
            if (!grouped[code]) grouped[code] = { key: code, country: st.country || '', stations: [] };
            grouped[code].stations.push(st);
        });

        var html = '<div class="category-content">';
        var groups = Object.values(grouped).sort(function(a, b) { return b.stations.length - a.stations.length; });
        var _t = window.t || function(k) { return k; };

        // 国家代码 → 中文正式名称
        var _countryNames = {
            'CN': '中国', 'US': '美国', 'GB': '英国', 'JP': '日本', 'KR': '韩国',
            'FR': '法国', 'DE': '德国', 'IT': '意大利', 'ES': '西班牙', 'PT': '葡萄牙',
            'RU': '俄罗斯', 'CA': '加拿大', 'AU': '澳大利亚', 'NZ': '新西兰',
            'BR': '巴西', 'AR': '阿根廷', 'MX': '墨西哥', 'IN': '印度',
            'ID': '印度尼西亚', 'MY': '马来西亚', 'SG': '新加坡', 'PH': '菲律宾',
            'TH': '泰国', 'VN': '越南', 'TW': '中国台湾', 'HK': '中国香港', 'MO': '中国澳门',
            'NL': '荷兰', 'BE': '比利时', 'CH': '瑞士', 'AT': '奥地利', 'SE': '瑞典',
            'NO': '挪威', 'DK': '丹麦', 'FI': '芬兰', 'PL': '波兰',
            'TR': '土耳其', 'IL': '以色列', 'SA': '沙特阿拉伯', 'AE': '阿联酋',
            'EG': '埃及', 'ZA': '南非', 'IE': '爱尔兰', 'GR': '希腊',
            'UA': '乌克兰', 'RO': '罗马尼亚', 'CZ': '捷克', 'HU': '匈牙利',
            'CL': '智利', 'CO': '哥伦比亚', 'PE': '秘鲁', 'CU': '古巴',
            'IR': '伊朗', 'IQ': '伊拉克', 'PK': '巴基斯坦', 'BD': '孟加拉国',
            'KE': '肯尼亚', 'NG': '尼日利亚', 'MA': '摩洛哥', 'DZ': '阿尔及利亚',
            '__unknown': '未知地区',
        };
        function _cn(code, fallback) { return _countryNames[code] || fallback || code; }
        var _isZh = currentLanguage === 'chinese' || currentLanguage === 'zh' || (typeof window.getLanguage === 'function' && window.getLanguage() === 'zh');

        groups.forEach(function(g) {
            var title = _isZh ? _cn(g.key, g.country) : (g.country || g.key);
            var secKey = 'news-' + g.key.replace(/\|/g, '-');
            html += '<div class="recommend-section collapsible" data-section-key="' + secKey + '" data-total="' + g.stations.length + '">'
                + '<div class="recommend-header" onclick="_togglePagedGroup(this)">'
                + '<span class="recommend-header-toggle">▸</span>'
                + '<span class="recommend-header-icon">🌍</span>'
                + '<span class="recommend-header-name">' + title + '</span>'
                + '<span class="recommend-header-count">' + g.stations.length + ' ' + _t('stationUnit') + '</span>'
                + '</div>'
                + '<div class="recommend-body" style="display:none">'
                + '<div class="category-grid" data-section="' + secKey + '"></div>'
                + '</div></div>';
        });
        html += _buildConnectivityHTML() + '</div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);

        // 保存分页数据
        _pagedData = {};
        groups.forEach(function(g) {
            var k = 'news-' + g.key.replace(/\|/g, '-');
            _pagedData[k] = { stations: g.stations, offset: 0, pageSize: 24 };
        });
    }

    /**
     * 渲染音乐页（按流派分组，每组24台分页加载）
     */
    function _renderMusicPage(container) {
        function _score(s) { return (s.clickcount || 0) * 1.0 - (s.delay_ms || 0) * 0.003; }

        var _t = window.t || function(k) { return k; };
        var genres = [
            { key: 'pop', name: _t('genrePop'), icon: '🎤', pattern: /pop|top.?40|hit|contemporary/i },
            { key: 'rock', name: _t('genreRock'), icon: '🎸', pattern: /rock|metal|punk|alternative|indie/i },
            { key: 'jazz', name: _t('genreJazz'), icon: '🎷', pattern: /jazz|swing|blues|soul/i },
            { key: 'classical', name: _t('genreClassical'), icon: '🎻', pattern: /classical|classic|symphony|orchestra|opera/i },
            { key: 'electronic', name: _t('genreElectronic'), icon: '🎧', pattern: /electronic|edm|dance|house|techno|trance/i },
            { key: 'ambient', name: _t('genreAmbient'), icon: '🌙', pattern: /ambient|chill|relax|lounge|meditation/i },
            { key: 'country', name: _t('genreCountry'), icon: '🤠', pattern: /country|folk|americana/i },
            { key: 'latin', name: _t('genreLatin'), icon: '💃', pattern: /latin|salsa|bachata|reggaeton|cumbia/i },
            { key: 'hiphop', name: _t('genreHiphop'), icon: '🎤', pattern: /hip.?hop|rap|trap|rnb|r&b/i },
            { key: 'othermusic', name: _t('genreOtherMusic'), icon: '🎶', pattern: /reggae|funk|gospel|disco|world|new.?age|bluegrass|christian|soundtrack|instrumental|music|folk|singer|songwriter|variety/i }
        ];

        var html = '<div class="category-content">';
        _pagedData = {};

        var genreResults = [];
        genres.forEach(function(genre) {
            var stations = (window.stations || [])
                .filter(function(s) {
                    var tags = (s.tags || '').toLowerCase();
                    var matchesGenre = genre.pattern.test(tags);
                    if (!matchesGenre) return false;
                    // 语言过滤：非"全部"时按当前语言筛选（数据未按语言过滤时才需要）
                    if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'recommend' && currentLanguage !== 'favorites' && !window._dataIsLangFiltered) {
                        return (s.language || '').toLowerCase().indexOf(currentLanguage.toLowerCase()) !== -1;
                    }
                    return true;
                })
                .sort(function(a, b) { return _score(b) - _score(a); });
            if (stations.length > 0) {
                genreResults.push({ genre: genre, stations: stations, count: stations.length });
            }
        });
        // 按组内电台数从多到少排序
        genreResults.sort(function(a, b) { return b.count - a.count; });

        genreResults.forEach(function(result) {
            var genre = result.genre;
            var stations = result.stations;
            var secKey = 'music-' + genre.key;
            html += '<div class=\"recommend-section collapsible\" data-section-key=\"' + secKey + '\" data-total=\"' + stations.length + '\">'
                + '<div class=\"recommend-header\" onclick=\"_togglePagedGroup(this)\">'
                + '<span class=\"recommend-header-toggle\">▸</span>'
                + '<span class=\"recommend-header-icon\">' + genre.icon + '</span>'
                + '<span class=\"recommend-header-name\">' + genre.name + '</span>'
                + '<span class=\"recommend-header-count\">' + stations.length + ' ' + _t('stationUnit') + '</span>'
                + '</div>'
                + '<div class=\"recommend-body\" style=\"display:none\">'
                + '<div class=\"category-grid\" data-section=\"' + secKey + '\"></div>'
                + '</div></div>';
            _pagedData[secKey] = { stations: stations, offset: 0, pageSize: 24 };
            _sectionStationsMap[secKey] = stations; // 登记栏目完整数组，供播放时写入队列
        });

        html += _buildConnectivityHTML() + '</div>';
        container.innerHTML = html || '<div class="category-empty">' + (window.t('noMusicStation') || '暂无音乐电台') + '</div>' + _buildConnectivityHTML();
        _bindCategoryItemEvents(container);
    }

    // 分页数据存储（组内 24 台分页）
    var _pagedData = {};

    /**
     * 展开/收起分组，展开时渲染前 24 台
     */
    window._togglePagedGroup = function(header) {
        var section = header.closest('.recommend-section');
        if (!section) return;
        var body = section.querySelector('.recommend-body');
        if (!body) return;
        var isOpen = body.style.display !== 'none';

        if (isOpen) {
            body.style.display = 'none';
            header.querySelector('.recommend-header-toggle').textContent = '▸';
            return;
        }

        // 手风琴：折叠其他所有展开的分组
        var parent = section.closest('.category-content');
        if (parent) {
            parent.querySelectorAll('.recommend-section .recommend-body').forEach(function(otherBody) {
                if (otherBody !== body && otherBody.style.display !== 'none') {
                    otherBody.style.display = 'none';
                    var otherHdr = otherBody.closest('.recommend-section').querySelector('.recommend-header-toggle');
                    if (otherHdr) otherHdr.textContent = '▸';
                }
            });
        }

        body.style.display = 'block';
        header.querySelector('.recommend-header-toggle').textContent = '▾';
        var grid = body.querySelector('.category-grid');
        if (!grid) return;
        var secKey = grid.getAttribute('data-section');
        var data = _pagedData[secKey];
        if (!data || data.offset > 0) return; // 已有内容不重复渲染
        _renderPagedChunk(grid, secKey);
    };

    // 计算延迟分位阈值（33%/66%）
    function _getDelayThresholds() {
        var delays = (window.stations || []).map(function(s) { return s.delay_ms || 0; }).filter(function(d) { return d > 0; }).sort(function(a, b) { return a - b; });
        if (delays.length === 0) return { p33: 300, p66: 1000 };
        var p33 = delays[Math.floor(delays.length * 0.33)] || 300;
        var p66 = delays[Math.floor(delays.length * 0.66)] || 1000;
        return { p33: p33, p66: p66 };
    }

    function _renderPagedChunk(grid, secKey) {
        var data = _pagedData[secKey];
        if (!data) return;
        var thresholds = _getDelayThresholds();
        var start = data.offset;
        var end = Math.min(start + data.pageSize, data.stations.length);
        var chunk = data.stations.slice(start, end);
        if (chunk.length === 0) return;

        chunk.forEach(function(st) {
            var name = st.name || '??';
            var escName = _escapeHtml(name);
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            var delayMs = st.delay_ms || 0;
            var delayCls = delayMs > 0 ? (delayMs <= thresholds.p33 ? 'dot-green' : delayMs <= thresholds.p66 ? 'dot-yellow' : 'dot-red') : 'dot-gray';
            var country = st.countrycode || '';
            var sid = st.id || st.station_uuid || '';
            var url = st.url_resolved || st.url || '';
            var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
            grid.innerHTML += '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid + '" data-station="' + _stationDataAttr(st) + '" onclick="window.playStationByEl(this);event.stopPropagation();">'
                + window._faviconImgTag(st.favicon, 'category-card-icon', '')
                + _buildTimeSegmentBar(st)
                + '<div class="category-card-name" title="' + escName + '">' + escName + '</div>'
                + '<div class="category-card-meta"><span class="category-card-country">' + country + '</span>' + _speechRateBadge(st) + '<span class="category-card-dot ' + delayCls + '"></span></div>'
                + '</div>';
        });
        _bindCategoryItemEvents(grid);

        data.offset = end;

        // 移除旧加载更多按钮
        var oldBtn = grid.parentNode.querySelector('.paged-load-more');
        if (oldBtn) oldBtn.remove();

        // 还有更多 → 加按钮
        if (end < data.stations.length) {
            var remaining = data.stations.length - end;
            var btn = document.createElement('button');
            btn.className = 'paged-load-more';
            btn.textContent = '加载更多 (' + remaining + ' 台)';
            btn.onclick = function() { _renderPagedChunk(grid, secKey); };
            grid.parentNode.appendChild(btn);
        }
    }

    /**
     * 启用手风琴折叠：所有分组一次只展开一个，状态保存到 localStorage
     * @param {HTMLElement} container - 包含 .recommend-section 的容器
     * @param {string} storageKey - localStorage 键名
     */
    function _enableAccordion(container, storageKey, alwaysFold) {
        // 统计页面电台总数
        var totalStations = 0;
        container.querySelectorAll('.category-grid').forEach(function(grid) {
            totalStations += grid.children.length;
        });

        // ≤ 40 台 → 全部展开，不启用折叠（推荐页 alwaysFold=true 跳过此判断）
        if (!alwaysFold && totalStations <= 40) {
            container.querySelectorAll('.recommend-section').forEach(function(s) {
                s.classList.remove('collapsed', 'collapsible');
            });
            return;
        }

        // > 40 台 → 手风琴折叠
        // 给所有分组加上 collapsible 类
        container.querySelectorAll('.recommend-section').forEach(function(s) {
            if (!s.classList.contains('collapsible')) {
                s.classList.add('collapsible');
            }
        });
        // 从 localStorage 恢复折叠状态
        var saved = (function() { try { return JSON.parse(localStorage.getItem(storageKey) || '[]'); } catch(e) { return []; } })();
        // 如果 saved 包含了所有分组键，视为首次加载（防止上次全折叠导致全部折叠）
        var allKeys = [];
        container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
            var k = s.getAttribute('data-section-key') || '';
            if (k) allKeys.push(k);
        });
        if (saved.length >= allKeys.length) { saved = []; }

        // 初访默认展开项：优先标记 data-default-expand="1" 的分组，否则 DOM 中第一个可折叠分组
        var defaultExpandSection = container.querySelector('.recommend-section.collapsible[data-default-expand="1"]')
            || container.querySelector('.recommend-section.collapsible');
        container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
            var key = s.getAttribute('data-section-key') || '';
            // 初访时仅默认项展开，有保存状态时按保存的来
            var isCollapsed = saved.indexOf(key) >= 0 || (saved.length === 0 && s !== defaultExpandSection);
            if (isCollapsed) s.classList.add('collapsed');
        });
        // 点击标题：手风琴切换，并保存状态
        container.querySelectorAll('.recommend-section.collapsible .recommend-header').forEach(function(hdr) {
            hdr.addEventListener('click', function() {
                var section = hdr.parentNode;
                var willExpand = section.classList.contains('collapsed');
                // 先收拢所有
                container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
                    s.classList.add('collapsed');
                });
                if (willExpand) {
                    section.classList.remove('collapsed');
                    // 展开某栏目(板块)时，把该栏目完整电台列表写入播放列表，供耳机/蓝牙 next/prev 换台遍历
                    var _sk = section.getAttribute('data-section-key') || '';
                    var _sl = (_sectionStationsMap[_sk] || _peekStations[_sk] || null);
                    if (_sl && _sl.length) {
                        window._currentDisplayList = _sl;
                        window._playlistLockedByClick = true;
                    }
                }
                // 保存状态
                var collapsed = [];
                container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
                    if (s.classList.contains('collapsed')) {
                        var key = s.getAttribute('data-section-key') || '';
                        if (key) collapsed.push(key);
                    }
                });
                try { localStorage.setItem(storageKey, JSON.stringify(collapsed)); } catch(e) {}
            });
        });
    }

    // ============ 其他（非新闻非音乐） ============

    function _renderOthersPage(container) {
        var _t = window.t || function(k) { return k; };
        var cNames = _t('countryNames') || {};
        var sNames = _t('stateNames') || {};

        // 等待电台数据加载完成
        if (!window.stations || window.stations.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>' + _buildConnectivityHTML();
            if (!container._retryOthers) {
                container._retryOthers = true;
                var self = container;
                setTimeout(function() { _renderOthersPage(self); }, 500);
            }
            return;
        }
        // 检查数据是否完整（内置 200 个备用电台无标签/语种，需等 API 数据）
        var hasUsefulData = window.stations.some(function(s) { return s.tags || s.language; });
        if (!hasUsefulData) {
            container.innerHTML = '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>' + _buildConnectivityHTML();
            if (!container._retryOthersFull) {
                container._retryOthersFull = true;
                var self = container;
                setTimeout(function() { _renderOthersPage(self); }, 2000);
            }
            return;
        }

        // 非新闻、非音乐电台（语言由 window.stations 数据层筛选，不再重复过滤）
        var others = (window.stations || [])
            .filter(function(s) {
                var tags = (s.tags || '').toLowerCase();
                var isNews = /news|talk|information|current/i.test(tags) && !/crosstalk|comed(?:y|ian)/i.test(tags);
                var isMusic = /pop|top.?40|hit|contemporary|rock|metal|punk|alternative|indie|jazz|swing|blues|soul|classical|classic|symphony|orchestra|opera|electronic|edm|dance|house|techno|trance|ambient|chill|relax|lounge|meditation|country|folk|americana|latin|salsa|bachata|reggaeton|cumbia|hip.?hop|rap|trap|rnb|r&b|music/i.test(tags);
                return !isNews && !isMusic;
            });

        if (others.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (_t('noOthersStation') || '暂无其他电台') + '</div>' + _buildConnectivityHTML();
            return;
        }

        // 按国家+州分组（同新闻页）
        var grouped = {};
        others.forEach(function(station) {
            var state = station.state || '';
            var countrycode = station.countrycode || '';
            var country = station.country || '';
            var groupKey = state ? countrycode + '|' + state : countrycode + '|__';
            if (!grouped[groupKey]) {
                grouped[groupKey] = { key: groupKey, countrycode: countrycode, state: state, country: country, stations: [] };
            }
            grouped[groupKey].stations.push(station);
        });

        // 各组内按延迟低优先排序
        Object.keys(grouped).forEach(function(k) {
            grouped[k].stations.sort(function(a, b) {
                var da = (a.delay_ms > 0) ? a.delay_ms : Infinity;
                var db = (b.delay_ms > 0) ? b.delay_ms : Infinity;
                if (da !== db) return da - db;
                return (b.clickcount || 0) - (a.clickcount || 0);
            });
        });

        var html = '<div class="category-content">';
        function _sortState(a, b) {
            if (a === 'National') return -1;
            if (b === 'National') return 1;
            return (a || 'zzz').localeCompare(b || 'zzz');
        }
        // 统计各国电台总数
        var countryTotals = {};
        Object.values(grouped).forEach(function(g) {
            countryTotals[g.countrycode] = (countryTotals[g.countrycode] || 0) + g.stations.length;
        });

        var groups = Object.values(grouped).sort(function(a, b) {
            // 第一顺序：国家电台总数（降序）
            var totalA = countryTotals[a.countrycode] || 0;
            var totalB = countryTotals[b.countrycode] || 0;
            if (totalA !== totalB) return totalB - totalA;
            // 第二顺序：组内电台数（降序），国家级优先，其他排最后
            // 判断是否是"国家级"
            var aNational = a.state === 'National' || a.state === '';
            var bNational = b.state === 'National' || b.state === '';
            if (aNational !== bNational) return aNational ? -1 : 1;
            // "其他"排最后
            var aOther = a.state === 'Others' || (a.country || '').indexOf('其他') >= 0;
            var bOther = b.state === 'Others' || (b.country || '').indexOf('其他') >= 0;
            if (aOther !== bOther) return aOther ? 1 : -1;
            return b.stations.length - a.stations.length;
        });

        groups.forEach(function(g, idx) {
            var title = cNames[g.countrycode] || g.countrycode;
            if (g.state) {
                var _stateKey = g.state || '';
                var _stateTranslated = sNames[_stateKey] || sNames[_stateKey.toLowerCase()] || _stateKey;
                title += ' — ' + _stateTranslated;
            } else {
                title += ' — ' + (_t('favOther') || '其他');
            }
            var sectionKey = 'other-' + g.key.replace(/\|/g, '-');
            var s = _buildGroupSection(title, '📡', g.stations, sectionKey);
            html += s;
        });

        html += '</div>';
        container.innerHTML = html;
        _enableAccordion(container, 'brOthersCollapsed');
        _bindCategoryItemEvents(container);
    }

    // ============ 发现频道 ============

    function _renderDiscoveryPage(container) {
        var _t = window.t || function(k) { return k; };
        var html = '<div class="category-content">';

        // ---- 场景歌单（智能推荐） ----
        var playlistsData = window.PLAYLISTS_DATA;
        if (playlistsData && playlistsData.playlists && playlistsData.playlists.length) {
            var slotKey = _getCurrentSceneSlotKey();
            var activePlaylist = null;
            for (var i = 0; i < playlistsData.playlists.length; i++) {
                if (playlistsData.playlists[i].key === slotKey) {
                    activePlaylist = playlistsData.playlists[i];
                    break;
                }
            }
            if (!activePlaylist && playlistsData.playlists.length > 0) activePlaylist = playlistsData.playlists[0];

            html += '<div class="playlist-hero-section" data-slot="' + slotKey + '">';
            html += '<div class="playlist-hero-header">';
            html += '<span class="playlist-hero-icon">' + (activePlaylist ? activePlaylist.label.split(' ')[0] : '') + '</span>';
            html += '<div class="playlist-hero-info">';
            var _plTitle2 = typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey) : (activePlaylist ? (window.currentLanguage !== 'chinese' && activePlaylist.label_en ? activePlaylist.label_en : activePlaylist.label).replace(/^[^\s]+\s/, '') : '');
            html += '<h3 class="playlist-hero-title">' + _plTitle2 + '</h3>';
            html += '<p class="playlist-hero-desc">' + (typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey + 'Desc') : (activePlaylist ? activePlaylist.description : '')) + '</p>';
            html += '</div></div>';
            html += '<div class="playlist-hero-grid">';
            if (activePlaylist && activePlaylist.stations) {
                _sortStationsByLang(activePlaylist.stations);
                for (var j = 0; j < Math.min(activePlaylist.stations.length, 12); j++) {
                    var ps = activePlaylist.stations[j];
                    html += _buildPlaylistCard(ps);
                }
            }
            html += '</div>';
            html += '<button type="button" class="playlist-hero-more-btn" onclick="showAllPlaylists()">'
                 + '查看全部' + (_t('showMore') || '更多') + ' ▸</button>';
            html += '</div>';
        }

        // ---- 发现频道话题分类 ----
        var data = window.DISCOVERY_DATA;
        if (!data || typeof data !== 'object') {
            container.innerHTML = html + '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>';
            var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1');
            (typeof window.apiFetch === 'function' ? window.apiFetch(apiBase + '/discovery', {}, 10000) : fetch(apiBase + '/discovery', typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(10000) } : {}))
                .then(function(r) { return r.json(); })
                .then(function(d) { if (d && !d.error) { window.DISCOVERY_DATA = d; _renderDiscoveryPage(container); } })
                .catch(function() { container.innerHTML = html + '<div class="category-empty">' + (_t('noStations') || '暂无数据') + '</div>'; });
            return;
        }
        var savedGroup = '';
        try { savedGroup = localStorage.getItem('brDiscoveryGroup') || ''; } catch(e) {}
        var groupOrder = ['news', 'talk', 'music_all', 'economy', 'technology', 'culture', 'sports', 'entertainment', 'religious', 'general'];
        html += '<div class="discovery-container">';
        groupOrder.forEach(function(gid, idx) {
            var group = data[gid];
            if (!group || !group.stations || !group.stations.length) return;
            var isFirst = (idx === 0);
            var isExpanded = savedGroup ? (savedGroup === gid) : isFirst;
            var stations = group.stations;
            var total = group.count || stations.length;
            html += '<div class="discovery-group' + (isExpanded ? ' expanded' : '') + '" data-group="' + gid + '">';
            html += '<div class="discovery-group-header" onclick="toggleDiscoveryGroup(\'' + gid + '\', this)">';
            html += '<span class="discovery-group-toggle">' + (isExpanded ? '▾' : '▸') + '</span>';
            var tKey = 'grp' + gid.replace(/_([a-z])/g, function(m, c) { return c.toUpperCase(); }).replace(/^[a-z]/, function(c) { return c.toUpperCase(); });
            html += '<span class="discovery-group-name">' + ((window.t || function(k){return k;})(tKey) || group.name || gid) + '</span>';
            html += '<span class="discovery-group-count">' + total + (_t('stationUnit') || '台') + '</span></div>';
            html += '<div class="discovery-group-body"' + (isExpanded ? '' : ' style="display:none"') + '>';
            html += '<div class="discovery-grid">';
            stations.forEach(function(s) { html += _buildDiscoveryCard(s); });
            html += '</div>';
            html += '<button type="button" class="discovery-more-btn" onclick="goDiscoveryToSearch(\'' + gid + '\')">'
                 + '🔍 搜索发现更多' + (_t('showMore') || '') + '</button>';
            html += '</div></div>';
        });
        html += _buildConnectivityHTML() + '</div></div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);
    }

    /**
     * 场景歌单电台排序：当前语言语种优先 → 英文 → 其它，同语言组内随机打乱
     */
    function _sortStationsByLang(stations) {
        if (!stations || stations.length < 2) return stations;
        var currentStationLang = window.currentLanguage || 'english';
        // 先随机打乱（Fisher-Yates）
        for (var i = stations.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var tmp = stations[i]; stations[i] = stations[j]; stations[j] = tmp;
        }
        // 再按语言分组排序（稳定排序，保持组内随机顺序）
        stations.sort(function(a, b) {
            var la = (a.language || '').toLowerCase();
            var lb = (b.language || '').toLowerCase();
            var pa = la === currentStationLang ? 0 : (la === 'english' ? 1 : 2);
            var pb = lb === currentStationLang ? 0 : (lb === 'english' ? 1 : 2);
            return pa - pb;
        });
        return stations;
    }

    /** 场景歌单卡片 */
    function _buildPlaylistCard(station) {
        var name = _escapeHtml(station.name || '电台');
        var flag = typeof countryToFlag === 'function' ? countryToFlag(station.countrycode || '') : '';
        var delayMs = station.delay_ms || 0;
        var delayCls = typeof delayClass === 'function' ? delayClass(delayMs) : '';
        var url = station.url_resolved || station.url || '';
        var sid = station.id || station.uuid || '';
        return '<button type="button" class="recommend-card playlist-card" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(station.favicon, 'recommend-card-icon', '')
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="recommend-card-dot ' + delayCls + '" title="延迟: ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + '</div>'
            + '</button>';
    }

    /** 显示所有场景歌单 */
    window.showAllPlaylists = function() {
        var playlistsData = window.PLAYLISTS_DATA;
        if (!playlistsData || !playlistsData.playlists) return;
        var existing = document.querySelector('.all-playlists-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'all-playlists-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
        var panel = document.createElement('div');
        panel.style.cssText = 'background:#fff;border-radius:16px;padding:20px;max-width:90vw;max-height:80vh;overflow-y:auto;width:400px;';
        var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">';
        html += '<h3 style="margin:0;font-size:18px;">' + (typeof window.t === 'function' ? window.t('allScenePlaylists') : '🎵 全部场景歌单') + '</h3>';
        html += '<button type="button" onclick="this.closest(\'.all-playlists-overlay\').remove()" style="border:none;background:none;font-size:24px;cursor:pointer;">✕</button>';
        html += '</div>';
        playlistsData.playlists.forEach(function(pl) {
            _sortStationsByLang(pl.stations);
            html += '<div style="margin-bottom:16px;">';
            html += '<h4 style="margin:0 0 8px 0;font-size:16px;">' + pl.label + ' <small style="color:#888;font-weight:normal;">(' + pl.slot + ')</small></h4>';
            html += '<p style="margin:0 0 8px 0;color:#666;font-size:13px;">' + pl.description + '</p>';
            html += '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">';
            pl.stations.forEach(function(st) {
                html += '<button type="button" class="recommend-card playlist-card" data-url="' + (st.url_resolved || st.url) + '" data-station-id="' + (st.id || st.uuid) + '" data-station="' + _stationDataAttr(st) + '" data-favicon="' + (st.favicon || '') + '" style="padding:8px;font-size:12px;">';
                html += '<div style="font-weight:bold;margin-bottom:4px;" title="' + _escapeHtml(st.name || '') + '">' + _escapeHtml(st.name || '') + '</div>';
                html += '<div style="color:#888;">' + (st.country || '') + '</div>';
                html += '</button>';
            });
            html += '</div></div>';
        });
        panel.innerHTML = html;
        overlay.appendChild(panel);
        overlay.addEventListener('click', function(e) { if (e.target === overlay) overlay.remove(); });
        document.body.appendChild(overlay);
    };

    /** 场景歌单"显示更多" — 追加12个电台，直至全部显示 */
    window.showMorePlaylistStations = function(btn) {
        if (!btn) return;
        var section = btn.closest('.playlist-hero-section');
        if (!section) return;
        var grid = section.querySelector('.playlist-hero-grid');
        if (!grid) return;
        var slotKey = section.getAttribute('data-slot');
        var playlistsData = window.PLAYLISTS_DATA;
        if (!playlistsData || !playlistsData.playlists) return;
        var pl = null;
        for (var i = 0; i < playlistsData.playlists.length; i++) {
            if (playlistsData.playlists[i].key === slotKey) { pl = playlistsData.playlists[i]; break; }
        }
        if (!pl) return;
        var total = pl.stations.length;
        var currentCount = grid.querySelectorAll('.playlist-card').length;
        var newCount = Math.min(currentCount + 12, total);
        for (var j = currentCount; j < newCount; j++) {
            grid.insertAdjacentHTML('beforeend', _buildPlaylistCard(pl.stations[j]));
        }
        // 事件委托：grid 上统一监听点击，新追加的卡片也能响应
        if (!grid._delegated) {
            grid._delegated = true;
            grid.addEventListener('click', function(e) {
                var card = e.target.closest('.recommend-card');
                if (!card) return;
                var url = card.getAttribute('data-url');
                var idx = -1;
                for (var si = 0; si < (window.stations || []).length; si++) {
                    var s = window.stations[si];
                    if (s && (s.url_resolved === url || s.url === url)) { idx = si; break; }
                }
                if (idx >= 0 && typeof window.playStation === 'function') {
                    window.playStation(idx);
                } else if (typeof window.playStationByUrl === 'function') {
                    var nameEl = card.querySelector('.recommend-card-name');
                    var name = nameEl ? nameEl.textContent : '';
                    var favicon = card.getAttribute('data-favicon') || '';
                    var stationId = card.getAttribute('data-station-id') || '';
                    var _dms = parseInt(card.getAttribute('data-delay-ms')) || 0;
                    var _cc = card.getAttribute('data-countrycode') || '';
                    window.playStationByUrl(url, name, favicon, stationId,
                        (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                }
            });
        }
        if (newCount >= total) {
            btn.remove();
        } else {
            var _t = window.t || function(k) { return k; };
            btn.textContent = (_t('showMore') || '显示更多') + ' (' + (total - newCount) + ')';
        }
    };


    window.toggleDiscoveryGroup = function(gid, header) {
        var group = header ? header.closest('.discovery-group') : null;
        if (!group) return;
        var exp = group.classList.contains('expanded');
        var body = group.querySelector('.discovery-group-body');
        var tog = group.querySelector('.discovery-group-toggle');
        if (exp) {
            group.classList.remove('expanded');
            if (body) body.style.display = 'none';
            if (tog) tog.textContent = '▸';
            try { localStorage.removeItem('brDiscoveryGroup'); } catch(e) {}
        } else {
            document.querySelectorAll('.discovery-group').forEach(function(g) {
                g.classList.remove('expanded');
                var b = g.querySelector('.discovery-group-body');
                var t = g.querySelector('.discovery-group-toggle');
                if (b) b.style.display = 'none';
                if (t) t.textContent = '▸';
            });
            group.classList.add('expanded');
            if (body) body.style.display = '';
            if (tog) tog.textContent = '▾';
            try { localStorage.setItem('brDiscoveryGroup', gid); } catch(e) {}
        }
    };

    /** 从发现频道跳转到搜索（预填搜索词） */
    window.goDiscoveryToSearch = function(gid) {
        var data = window.DISCOVERY_DATA;
        if (!data || !data[gid]) return;
        window._pendingSearchQuery = data[gid].search || gid;
        // 备用关键词：中英文OR合并搜索
        window._pendingSearchAltKeywords = data[gid].search_alt || [];
        if (typeof window.switchPage === 'function') {
            window.switchPage('search');
        }
    };

    /**
     * 显示分类全部电台（弹窗或页面）
     * @param {string} categoryKey - 分类键
     * @param {string} title - 显示标题
     */
    window.showCategoryAll = function(categoryKey) {
        var _t = window.t || function(k) { return k; };
        var titleMap = {
            hot: _t('catHot'), news: _t('catNews'),
            pop: _t('catPop'), classical: _t('catClassical'), jazz: _t('catJazz'),
            rock: _t('catRock'), electronic: _t('catElectronic'), ambient: _t('catAmbient'),
            oldies: _t('catOldies'), country: _t('genreCountry'), latin: _t('genreLatin'),
            hiphop: _t('genreHiphop'), nearby: _t('catNearbyStation')
        };
        var title = titleMap[categoryKey] || categoryKey;

        // 分类匹配规则
        var patterns = {
            'hot': null, // 特殊处理
            'local': null, // 特殊处理
            'news': /news|talk|information|current|headline/i,
            'pop': /pop|top.?40|hit|contemporary/i,
            'classical': /classical|classic|symphony|orchestra|opera|baroque/i,
            'jazz': /jazz|swing|blues|soul|rnb|r&b/i,
            'rock': /rock|metal|punk|alternative|indie|grunge/i,
            'electronic': /electronic|edm|dance|house|techno|trance|dnb|drum.?bass/i,
            'ambient': /ambient|chill|relax|lounge|meditation|sleep|spa|new.?age/i,
            'oldies': /oldies|classic.?hits|retro|60s|70s|80s|90s|vintage/i,
            'country': /country|folk|americana/i,
            'latin': /latin|salsa|bachata|reggaeton|cumbia/i,
            'hiphop': /hip.?hop|rap|trap|rnb|r&b/i
        };

        var filteredStations = [];

        if (categoryKey === 'hot' || categoryKey === 'localHot') {
            // 全球/本地热点：使用 TOP_DURATION_STATIONS
            var topData = window.TOP_DURATION_STATIONS || [];
            if (categoryKey === 'localHot') {
                var _geoCC2 = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
                if (_geoCC2) {
                    filteredStations = topData.filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoCC2.toUpperCase(); });
                } else {
                    filteredStations = topData;
                }
            } else {
                filteredStations = topData;
            }
            // 热播「查看全部」同样收敛到 HOT_MAX，与推荐页栏目数量保持一致
            filteredStations = filteredStations.slice(0, HOT_MAX);
        } else if (categoryKey === 'local') {
            var _geoCC3 = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
            if (_geoCC3) {
                filteredStations = (window.stations || [])
                    .filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoCC3.toUpperCase(); })
                    .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
            } else {
                filteredStations = (window.stations || []);
            }
        } else if (categoryKey === 'nearby') {
            // 附近电台：使用 IP 定位查询缓存的全量结果
            filteredStations = (window.NEARBY_STATIONS || []).slice();
        } else if (patterns[categoryKey]) {
            var pattern = patterns[categoryKey];
            filteredStations = (window.stations || [])
                .filter(function(s) {
                    var tags = (s.tags || '').toLowerCase();
                    return pattern.test(tags);
                })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
        }

        if (filteredStations.length === 0) {
            if (window.showToast) {
                window.showToast('暂无' + title + '电台', 'info', 2000);
            }
            return;
        }

        // 创建全屏弹窗显示
        var overlay = document.createElement('div');
        overlay.className = 'category-all-overlay';
        overlay.innerHTML = '<div class="category-all-panel">'
            + '<div class="category-all-header">'
            + '<button class="category-all-close" onclick="this.closest(\'.category-all-overlay\').remove()">✕</button>'
            + '<h3>' + title + '</h3>'
            + '<span class="category-all-count">' + filteredStations.length + '个电台</span>'
            + '</div>'
            + '<div class="category-all-list">'
            + filteredStations.map(function(station, idx) {
                var name = station.name || '电台';
                var flag = countryToFlag(station.countrycode || '');
                var language = station.language || '';
                var delayMs = station.delay_ms || 0;
                var delayCls = delayClass(delayMs);

                return '<div class="category-all-item" data-url="' + (station.url_resolved || station.url || '') + '" data-station-id="' + (station.id || station.station_uuid || station.station_id || '') + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
                    + window._faviconImgTag(station.favicon, 'category-all-icon', '')
                    + '<div class="category-all-info">'
                    + '<div class="category-all-name">' + name + '</div>'
                    + '<div class="category-all-meta">'
                    + (flag ? '<span>' + flag + '</span> ' : '')
                    + (language ? '<span>' + language + '</span> ' : '')
                    + '<span class="' + delayCls + '">⏱' + (delayMs > 0 ? delayMs + 'ms' : '--ms') + '</span>'
                    + '</div></div></div>';
            }).join('')
            + '</div></div>';

        document.body.appendChild(overlay);

        // 绑定点击事件
        overlay.querySelectorAll('.category-all-item').forEach(function(item) {
            item.addEventListener('click', function() {
                var url = item.getAttribute('data-url');
                if (!url) return;

                var idx = -1;
                for (var i = 0; i < (window.stations || []).length; i++) {
                    var s = window.stations[i];
                    if (s && (s.url_resolved === url || s.url === url)) {
                        idx = i;
                        break;
                    }
                }

                if (idx >= 0 && typeof window.playStation === 'function') {
                    window.playStation(idx);
                    setTimeout(function() {
                        if (window.stations[idx]) window.openStationPlayerPage(window.stations[idx], idx);
                    }, 350);
                } else if (typeof window.playStationByUrl === 'function') {
                    var nameEl = item.querySelector('.category-all-name');
                    var name = nameEl ? nameEl.textContent : '';
                    var favicon = item.getAttribute('data-favicon') || '';
                    var catStationId = item.getAttribute('data-station-id') || '';
                    var _dms = parseInt(item.getAttribute('data-delay-ms')) || 0;
                    var _cc = item.getAttribute('data-countrycode') || '';
                    window.playStationByUrl(url, name, favicon, catStationId,
                        (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                    setTimeout(function() { overlay.remove(); }, 100);
                    return;
                }
                overlay.remove();
            });
        });

        // 点击背景关闭
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) {
                overlay.remove();
            }
        });
    };

    // ============ 探索页（更多） ============

    function _renderExplorePage(container) {
        if (!container) return;
        var _t = window.t || function(k) { return k; };
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';

        // 进入探索页：清空所有预设筛选条件（语言/地区/分类/关键词）
        _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '' };

        // 构建筛选 UI
        var html = '<div class="explore-container">'
            + '<div class="explore-section">'
            + '  <div class="explore-row"><span class="explore-label">' + _t('exploreLanguage') + '</span>'
            + '    <button class="explore-btn" id="exploreLangBtn" onclick="_openLangPicker()">' + _t('exploreAll') + '</button>'
            + '  </div>'
            + '  <div class="explore-row"><span class="explore-label">' + _t('exploreRegion') + '</span>'
            + '    <button class="explore-btn" id="exploreCountryBtn" onclick="_openCountryPicker()">' + _t('exploreAll') + '</button>'
            + '    <button class="explore-btn explore-btn-hidden" id="exploreStateBtn" onclick="_openStatePicker()">' + _t('exploreSelectState') + '</button>'
            + '  </div>'
            + '  <div class="explore-row"><span class="explore-label">' + _t('exploreCategory') + '</span>'
            + '    <button class="explore-btn" id="exploreCatBtn" onclick="_openCatPicker()">' + _t('exploreAll') + '</button>'
            + '  </div>'
            + '  <div class="explore-row"><span class="explore-label">' + _t('exploreKeyword') + '</span>'
            + '    <input class="explore-input" id="exploreKeyword" placeholder="' + _t('explorePlaceholder') + '" onkeypress="if(event.key===\'Enter\') _doExploreSearch()">'
            + '  </div>'
            + '  <div class="explore-btn-row">'
            + '    <button class="explore-search-btn" onclick="_doExploreSearch()">🔍 ' + _t('exploreSearch') + '</button>'
            + '    <button class="explore-reset-btn" id="exploreResetBtn" onclick="_resetExploreFilters()">' + _t('exploreReset') + '</button>'
            + '  </div>'
            + '</div>'
            + '<div class="explore-results" id="exploreResults"></div>'
            + '</div>';

        container.innerHTML = html + _buildConnectivityHTML();
    }

    // 供底部导航「搜索」页调用：渲染到独立的探索页容器
    window.renderExplorePage = function() {
        var container = document.getElementById('pageExplore');
        if (container) _renderExplorePage(container);
    };

    // 重置所有探索筛选条件（语言/地区/分类/关键词），并清空结果
    window._resetExploreFilters = function() {
        _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '' };
        var _t = window.t || function(k) { return k; };
        var langBtn = document.getElementById('exploreLangBtn');
        if (langBtn) langBtn.textContent = _t('exploreAll');
        var countryBtn = document.getElementById('exploreCountryBtn');
        if (countryBtn) countryBtn.textContent = _t('exploreAll');
        var stateBtn = document.getElementById('exploreStateBtn');
        if (stateBtn) {
            stateBtn.textContent = _t('exploreSelectState');
            stateBtn.classList.add('explore-btn-hidden');
        }
        var catBtn = document.getElementById('exploreCatBtn');
        if (catBtn) catBtn.textContent = _t('exploreAll');
        var kw = document.getElementById('exploreKeyword');
        if (kw) kw.value = '';
        var results = document.getElementById('exploreResults');
        if (results) results.innerHTML = '';
        var overlay = document.querySelector('.explore-overlay');
        if (overlay) overlay.remove();
        document.removeEventListener('click', _closeExplorePicker);
    };

    // ============ 探索页筛选状态 ============

    var _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '' };
    var _countryCache = null; // 国家列表缓存，避免搜索时重复请求

    
    // 语言列表（静态，不需要 API）
    var _LANG_LIST = [
        { code: '', name: 'exploreAll' },
        { code: 'chinese', name: '中文' },
        { code: 'english', name: 'English' },
        { code: 'japanese', name: '日本語' },
        { code: 'korean', name: '한국어' },
        { code: 'french', name: 'Français' },
        { code: 'german', name: 'Deutsch' },
        { code: 'spanish', name: 'Español' },
        { code: 'portuguese', name: 'Português' },
        { code: 'italian', name: 'Italiano' },
        { code: 'russian', name: 'Русский' },
        { code: 'arabic', name: 'العربية' },
        { code: 'persian', name: 'فارسی' },
        { code: 'vietnamese', name: 'Tiếng Việt' },
        { code: 'thai', name: 'ไทย' },
        // 2026-09-06 扩容：电台数 >100 的语种（与分类页语言组磁贴一一对应）
        { code: 'greek', name: 'Ελληνικά' },
        { code: 'dutch', name: 'Nederlands' },
        { code: 'polish', name: 'Polski' },
        { code: 'romanian', name: 'Română' },
        { code: 'hindi', name: 'हिन्दी' },
        { code: 'serbian', name: 'Српски' },
        { code: 'tamil', name: 'தமிழ்' },
        { code: 'turkish', name: 'Türkçe' },
        { code: 'ukrainian', name: 'Українська' },
        { code: 'hungarian', name: 'Magyar' },
        { code: 'indonesian', name: 'Bahasa Indonesia' },
        { code: 'czech', name: 'Čeština' },
        { code: 'croatian', name: 'Hrvatski' },
        { code: 'bulgarian', name: 'Български' },
        { code: 'bosnian', name: 'Bosanski' },
        { code: 'akan', name: 'Akan' },
        { code: 'swahili', name: 'Kiswahili' }
    ];

    // 分类列表（静态，不需要 API）
    var _CAT_LIST = [
        { code: '', icon: '', label: 'exploreAll' },
        { code: 'news', icon: '📰', label: 'exploreNews' },
        { code: 'talk', icon: '💬', label: 'exploreTalk' },
        { code: 'music_all', icon: '🎵', label: 'exploreMusic' },
        // 音乐细分小类（分类页音乐组 / 搜索页下拉共用）
        { code: 'lossless', icon: '💎', label: 'genreLossless' },
        { code: 'rock', icon: '🎸', label: 'genreRock' },
        { code: 'classical', icon: '🎻', label: 'genreClassical' },
        { code: 'pop', icon: '🎤', label: 'genrePop' },
        { code: 'blues', icon: '🎷', label: 'genreBlues' },
        { code: 'oldies', icon: '📻', label: 'genreOldies' },
        { code: 'instrumental', icon: '🎹', label: 'genreInstrumental' },
        { code: 'jazz', icon: '🎺', label: 'genreJazz' },
        // 场景细分（分类页置顶场景组 / 搜索页下拉共用）
        { code: 'chill', icon: '🎧', label: 'sceneChill' },
        { code: 'ambient', icon: '🌙', label: 'sceneAmbient' },
        { code: 'romantic', icon: '💞', label: 'sceneRomance' },
        { code: 'vacation', icon: '🏖️', label: 'sceneVacation' },
        { code: 'party', icon: '🎉', label: 'sceneParty' },
        { code: 'holiday', icon: '🎄', label: 'sceneHoliday' },
        { code: 'workout', icon: '🏃', label: 'sceneWorkout' },
        { code: 'soft', icon: '🌸', label: 'sceneSoft' },
        { code: 'meditation', icon: '🧘', label: 'sceneMeditation' },
        { code: 'whitenoise', icon: '🌊', label: 'sceneWhiteNoise' },
        { code: 'sleep', icon: '😴', label: 'sceneSleep' },
        { code: 'relax', icon: '🌿', label: 'genreRelax' },
        { code: 'economy', icon: '💰', label: 'exploreEconomy' },
        { code: 'technology', icon: '💻', label: 'exploreTech' },
        { code: 'culture', icon: '🎭', label: 'exploreCulture' },
        { code: 'sports', icon: '⚽', label: 'exploreSports' },
        { code: 'entertainment', icon: '🎬', label: 'exploreEntertainment' },
        { code: 'religious', icon: '🙏', label: 'exploreReligious' },
        { code: 'general', icon: '📡', label: 'exploreGeneral' }
    ];

    window._openLangPicker = function() {
        var _t = window.t || function(k) { return k; };
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreLanguage') + '<button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreLangList"></div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var langBtn = document.getElementById('exploreLangBtn');
        var row = langBtn ? langBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        _renderLangList();
    };

    function _renderLangList() {
        var list = document.getElementById('exploreLangList');
        if (!list) return;
        var _t = window.t || function(k) { return k; };
        list.innerHTML = _LANG_LIST.map(function(l) {
            var displayName = l.code === '' ? _t('exploreAll') : l.name;
            var activeClass = _exploreState.language === l.code ? ' explore-picker-item-active' : '';
            return '<div class="explore-picker-item' + activeClass + '" onclick="_selectLang(\'' + l.code + '\',\'' + l.name + '\')"><span class="explore-picker-name">' + displayName + '</span></div>';
        }).join('');
    }

    window._selectLang = function(code, name) {
        _exploreState.language = code;
        var btn = document.getElementById('exploreLangBtn');
        var _t = window.t || function(k) { return k; };
        if (btn) btn.textContent = code ? name : _t('exploreAll');
        _closeExplorePicker();
    };
    window._openCatPicker = function() {
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreCategory') + '<button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreCatList"></div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方
        var catBtn = document.getElementById('exploreCatBtn');
        var row = catBtn ? catBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        _renderCatList();
    };

    function _renderCatList() {
        var list = document.getElementById('exploreCatList');
        if (!list) return;
        var _t = window.t || function(k) { return k; };
        list.innerHTML = _CAT_LIST.map(function(c) {
            var displayName = _t(c.label);
            var activeClass = _exploreState.category === c.code ? ' explore-picker-item-active' : '';
            var icon = c.icon ? c.icon + ' ' : '';
            return '<div class="explore-picker-item' + activeClass + '" onclick="_selectCat(\'' + c.code + '\')"><span class="explore-picker-name">' + icon + displayName + '</span></div>';
        }).join('');
    }

    window._selectCat = function(cat) {
        _exploreState.category = cat;
        var btn = document.getElementById('exploreCatBtn');
        var _t = window.t || function(k) { return k; };
        if (btn) {
            var item = null;
            for (var i = 0; i < _CAT_LIST.length; i++) { if (_CAT_LIST[i].code === cat) { item = _CAT_LIST[i]; break; } }
            var display = item ? (item.icon ? item.icon + ' ' : '') + _t(item.label) : _t('exploreAll');
            btn.textContent = display;
        }
        _closeExplorePicker();
    };

    window._openCountryPicker = function() {
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreSelectCountry') + '<input class="explore-picker-search" id="exploreCountrySearch" placeholder="' + _t('exploreSelectCountry') + '..." oninput="_filterCountryList(this.value)"><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreCountryList">' + _t('exploreLoading') + '</div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var countryBtn = document.getElementById('exploreCountryBtn');
        var row = countryBtn ? countryBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        // 点击外部关闭
        setTimeout(function() {
            document.addEventListener('click', _closeExplorePicker);
        }, 0);
        // 加载国家列表（有缓存则直接渲染，避免重复请求）
        if (_countryCache) {
            _renderCountryList(_countryCache, '');
        } else {
            fetch(apiBase + '/countries')
                .then(function(r) { return r.json(); })
                .then(function(j) {
                    _countryCache = j.data || [];
                    _renderCountryList(_countryCache, '');
                })
                .catch(function() {
                    var el = document.getElementById('exploreCountryList');
                    if (el) el.innerHTML = '<div class="explore-picker-empty">' + (window.t || function(k){return k;})('exploreFailed') + '</div>';
                });
        }
    };

    function _renderCountryList(data, filter) {
        var list = document.getElementById('exploreCountryList');
        if (!list) return;
        var f = filter.toLowerCase();
        // 按国家名（字母）排序，便于查找；排序 key 与显示一致（country || countrycode），完全空则排最后
        var sorted = data.slice().sort(function(a, b) {
            var na = (a.country || a.countrycode || '').trim();
            var nb = (b.country || b.countrycode || '').trim();
            if (!na && !nb) return 0;
            if (!na) return 1;
            if (!nb) return -1;
            return na.localeCompare(nb, 'en');
        });
        var filtered = sorted.filter(function(c) { return (c.country || '').toLowerCase().indexOf(f) >= 0 || (c.countrycode || '').toLowerCase().indexOf(f) >= 0; });
        if (!filtered.length) {
            list.innerHTML = '<div class=\"explore-picker-empty\">' + (window.t || function(k){return k;})('exploreNoResults') + '</div>';
            return;
        }
        list.innerHTML = '<div class="explore-picker-item" onclick="_selectCountry(\'\',\'\')"><span class="explore-picker-name">' + (window.t || function(k){return k;})('exploreAll') + '</span><span class="explore-picker-count"></span></div>'
            + filtered.map(function(c) {
            var name = _escapeHtml(c.country || c.countrycode || '??');
            var code = c.countrycode || '';
            var total = c.total || 0;
            // 用原始国家名编码（encodeURIComponent 不编码单引号，需强制转 %27，保证 onclick 属性安全且显示无实体污染）
            var encName = encodeURIComponent(c.country || c.countrycode || '??').replace(/'/g, '%27');
            return '<div class="explore-picker-item" onclick="_selectCountry(\'' + code + '\',\'' + encName + '\')">'
                + '<span class="explore-picker-name">' + name + '</span>'
                + '<span class="explore-picker-count">' + total + '台</span></div>';
        }).join('');
    }

    window._filterCountryList = function(val) {
        // 优先用缓存本地过滤（同步、零延迟），避免每次按键重新请求造成卡顿
        if (_countryCache && _countryCache.length) {
            _renderCountryList(_countryCache, val);
            return;
        }
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        fetch(apiBase + '/countries')
            .then(function(r) { return r.json(); })
            .then(function(j) {
                _countryCache = j.data || [];
                _renderCountryList(_countryCache, val);
            })
            .catch(function() {});
    };

    window._selectCountry = function(code, name) {
        _exploreState.country = code || null;
        _exploreState.countryName = name ? decodeURIComponent(name) : null;
        _exploreState.state = null;
        var btn = document.getElementById('exploreCountryBtn');
        if (btn) btn.textContent = _exploreState.countryName || (window.t || function(k){return k;})('exploreAll');
        // 关闭 picker
        _closeExplorePicker();
        // 加载省/州
        var stateBtn = document.getElementById('exploreStateBtn');
        if (stateBtn) {
            stateBtn.textContent = (window.t || function(k){return k;})('exploreStateUnlimited');
            stateBtn.classList.remove('explore-btn-hidden');
            stateBtn.onclick = function() { _openStatePicker(); };
        }
    };

    // 关闭下拉选择器（点击弹层内部如搜索框时不关闭，避免焦点丢失无法输入）
    function _closeExplorePicker(e) {
        var overlay = document.querySelector('.explore-overlay');
        if (e && e.target && overlay && overlay.contains(e.target)) {
            return;
        }
        if (overlay) overlay.remove();
        document.removeEventListener('click', _closeExplorePicker);
    }

    window._openStatePicker = function() {
        if (!_exploreState.country) return;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header"><span>' + _escapeHtml(_exploreState.countryName || '') + '</span><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreStateList">' + _t('exploreLoading') + '</div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var stateBtn = document.getElementById('exploreStateBtn');
        var row = stateBtn ? stateBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        fetch(apiBase + '/states?country=' + _exploreState.country)
            .then(function(r) { return r.json(); })
            .then(function(j) {
                var data = j.data || [];
                var list = document.getElementById('exploreStateList');
                if (!list) return;
                var _t = window.t || function(k) { return k; };
                list.innerHTML = '<div class="explore-picker-item" onclick="_selectState(\'\')"><span class="explore-picker-name">' + _t('exploreStateUnlimited') + '</span><span class="explore-picker-count"></span></div>'
                    + data.map(function(s) {
                        var name = _escapeHtml(s.state || '');
                        var total = s.total || 0;
                        var encName = encodeURIComponent(s.state || '').replace(/'/g, '%27');
                        // 翻译省份名称
                        var sNames = _t('stateNames') || {};
                        var _stateKey = s.state || '';
                        var _translated = sNames[_stateKey] || sNames[_stateKey.toLowerCase()] || _stateKey;
                        var displayName = _translated ? _escapeHtml(_translated) : name;
                        return '<div class="explore-picker-item" onclick="_selectState(\'' + encName + '\')">'
                            + '<span class="explore-picker-name">' + displayName + '</span>'
                            + '<span class="explore-picker-count">' + total + '台</span></div>';
                    }).join('');
            })
            .catch(function() {
                var _t = window.t || function(k) { return k; };
                var list = document.getElementById('exploreStateList');
                if (list) list.innerHTML = '<div class="explore-picker-empty">' + _t('exploreFailed') + '</div>';
            });
    };

    window._selectState = function(name) {
        _exploreState.state = name ? decodeURIComponent(name) : null;
        var btn = document.getElementById('exploreStateBtn');
        if (btn) btn.textContent = _exploreState.state || '省/州（不限）';
        var overlay = document.querySelector('.explore-overlay');
        if (overlay) overlay.remove();
    };

    // ============ 探索搜索 ============

    var _exploreResultsData = null;

    function _renderExploreChunk(resultsEl) {
        var data = _exploreResultsData;
        if (!data || !data.stations || data.stations.length === 0) return;

        var start = data.offset;
        var end = Math.min(start + data.pageSize, data.stations.length);
        var chunk = data.stations.slice(start, end);
        if (chunk.length === 0) return;

        var _t = window.t || function(k) { return k; };
        var grid = resultsEl.querySelector('.category-grid');
        if (!grid) return;

        chunk.forEach(function(st) {
            var name = _escapeHtml(st.name || '??');
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            var country = st.countrycode || '';
            var delayMs = st.delay_ms || 0;
            var thresholds = _getDelayThresholds();
            var delayCls = delayMs > 0 ? (delayMs <= thresholds.p33 ? 'dot-green' : delayMs <= thresholds.p66 ? 'dot-yellow' : 'dot-red') : 'dot-gray';
            var sid = st.id || st.station_uuid || '';
            var url = st.url_resolved || st.url || '';
            var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
            grid.innerHTML += '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid + '" data-station="' + _stationDataAttr(st) + '" onclick="window.playStationByEl(this);event.stopPropagation();">'
                + window._faviconImgTag(st.favicon, 'category-card-icon', '')
                + _buildTimeSegmentBar(st)
                + '<div class="category-card-name" title="' + name + '">' + name + '</div>'
                + '<div class="category-card-meta"><span class="category-card-country">' + country + _speechRateBadge(st) + '<span class="category-card-dot ' + delayCls + '"></span></span>'
                + '</div>'
                + '</div>';
        });
        if (typeof window._bindCategoryItemEvents === 'function') {
            window._bindCategoryItemEvents(grid);
        }

        data.offset = end;

        // 管理"加载更多"按钮
        var oldBtn = resultsEl.querySelector('.explore-load-more');
        if (end < data.stations.length) {
            var remaining = data.stations.length - end;
            if (oldBtn) {
                oldBtn.textContent = '加载更多 (' + remaining + ' 台)';
            } else {
                var btn = document.createElement('button');
                btn.className = 'explore-load-more paged-load-more';
                btn.textContent = '加载更多 (' + remaining + ' 台)';
                btn.onclick = function() { _renderExploreChunk(resultsEl); };
                resultsEl.appendChild(btn);
            }
        } else if (oldBtn) {
            oldBtn.remove();
        }
    }

    var _exploreReqSeq = 0;
    window._doExploreSearch = function() {
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var resultsEl = document.getElementById('exploreResults');
        if (!resultsEl) return;

        var keyword = document.getElementById('exploreKeyword');
        var kw = keyword ? keyword.value.trim() : '';
        _exploreState.keyword = kw;

        // 构建 URL
        var params = [];
        if (_exploreState.continent) params.push('continent=' + _exploreState.continent);
        if (_exploreState.country) params.push('country=' + _exploreState.country);
        if (_exploreState.state) params.push('state=' + encodeURIComponent(_exploreState.state));
        if (_exploreState.category) params.push('category=' + _exploreState.category);
        if (_exploreState.language) params.push('language=' + _exploreState.language);
        if (kw) params.push('keyword=' + encodeURIComponent(kw));
        params.push('limit=100');

        var url = apiBase + '/explore?' + params.join('&');

        var _t = window.t || function(k) { return k; };
        // 竞态保护：只有最新一次搜索的响应才渲染
        var seq = ++_exploreReqSeq;
        var el = resultsEl;
        el.innerHTML = '<div class="explore-loading">' + _t('exploreLoading') + '</div>';

        fetch(url)
            .then(function(r) { return r.json(); })
            .then(function(j) {
                if (seq !== _exploreReqSeq) return;
                var data = j.data || [];
                if (!data.length) {
                    el.innerHTML = '<div class="explore-empty">' + _t('exploreNoResults') + '</div>';
                    return;
                }
                // 保存完整数据集，初始化分页状态
                _exploreResultsData = { stations: data, offset: 0, pageSize: 24 };
                el.innerHTML = '<div class="explore-result-header">' + _t('exploreResultCount').replace('{0}', data.length) + '</div>'
                    + '<div class="category-grid"></div>';
                _renderExploreChunk(el);
            })
            .catch(function() {
                if (seq !== _exploreReqSeq) return;
                el.innerHTML = '<div class="explore-empty">' + _t('exploreFailed') + '</div>';
            });
    };

    /**
     * 分类页「查看更多」→ 跳转搜索页并自动带筛选条件搜索
     * @param {string} tileType - 'language' | 'category' | 'continent' | 'region'
     * @param {string|object} tileValue - 磁贴值，如 'chinese' / 'news' / 'asia'；
     *        tileType='region' 时传 { country, countryName, state }
     */
    window.goExploreWithFilter = function(tileType, tileValue) {
        var _t = window.t || function(k) { return k; };

        // 保存筛选参数（_renderExplorePage 会清空 _exploreState，需在 setTimeout 中重新设置）
        var _pendingFilter = { type: tileType, value: tileValue };

        // 切换到搜索（探索）页（会触发 _renderExplorePage 清空 _exploreState）
        if (typeof window.switchPage === 'function') {
            window.switchPage('explore');
        } else if (typeof window.renderExplorePage === 'function') {
            window.renderExplorePage();
        }

        // 渲染完成后重新设置筛选条件、同步按钮文本并自动搜索
        setTimeout(function() {
            // 重置筛选状态
            _exploreState.language = '';
            _exploreState.category = '';
            _exploreState.continent = '';
            _exploreState.country = null;
            _exploreState.countryName = null;
            _exploreState.state = null;
            _exploreState.keyword = '';

            // 根据磁贴类型设置对应筛选
            if (_pendingFilter.type === 'language') {
                _exploreState.language = _pendingFilter.value;
                var langBtn = document.getElementById('exploreLangBtn');
                if (langBtn) {
                    var langItem = _LANG_LIST.filter(function(l) { return l.code === _pendingFilter.value; })[0];
                    langBtn.textContent = langItem ? langItem.name : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'category') {
                _exploreState.category = _pendingFilter.value;
                var catBtn = document.getElementById('exploreCatBtn');
                if (catBtn) {
                    var catItem = _CAT_LIST.filter(function(c) { return c.code === _pendingFilter.value; })[0];
                    catBtn.textContent = catItem ? (catItem.icon ? catItem.icon + ' ' : '') + _t(catItem.label) : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'continent') {
                _exploreState.continent = _pendingFilter.value;
                var contNames = {
                    'asia': _t('contAsia'),
                    'europe': _t('contEurope'),
                    'africa': _t('contAfrica'),
                    'north_america': _t('contNorthAmerica'),
                    'south_america': _t('contSouthAmerica'),
                    'oceania': _t('contOceania')
                };
                _exploreState.countryName = contNames[_pendingFilter.value] || _pendingFilter.value;
                var countryBtn = document.getElementById('exploreCountryBtn');
                if (countryBtn) countryBtn.textContent = _exploreState.countryName || _t('exploreAll');
            } else if (_pendingFilter.type === 'region') {
                var rv = _pendingFilter.value || {};
                _exploreState.country = rv.country || null;
                _exploreState.countryName = rv.countryName || rv.country || null;
                _exploreState.state = rv.state || null;
                var regionBtn = document.getElementById('exploreCountryBtn');
                if (regionBtn) regionBtn.textContent = _exploreState.countryName || _t('exploreAll');
                var regionStateBtn = document.getElementById('exploreStateBtn');
                if (regionStateBtn) {
                    regionStateBtn.textContent = _exploreState.state || _t('exploreStateUnlimited');
                    regionStateBtn.classList.toggle('explore-btn-hidden', !_exploreState.state);
                }
            }
            if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
        }, 60);
    };

    /**
     * 附近电台「查看全部」→ 打开搜索页（地区已按当前定位预填并直接检索）
     * 定位尚未就绪时退回原浮层，至少能看到已缓存的附近电台
     */
    window.goNearbyToSearch = function() {
        var loc = window.USER_LOCATION || {};
        var cc = String(loc.country || '').toUpperCase();
        if (!cc) {
            if (typeof window.showCategoryAll === 'function') window.showCategoryAll('nearby');
            return;
        }
        // 翻译省份名（英文 → 中文）
        var _t = window.t || function(k) { return k; };
        var _sNames = (_t('stateNames') || {});
        var _rawState = loc.state_name || loc.state || '';
        var _translatedState = _sNames[_rawState] || _sNames[_rawState.toLowerCase()] || _rawState;
        window.goExploreWithFilter('region', {
            country: cc,
            countryName: loc.country_name || cc,
            state: _translatedState
        });
    };

    /**
     * 构建分类行（横向滚动）
     * @param {string} icon - 图标
     * @param {Array} stationsList - 电台列表
     * @param {string} categoryKey - 分类键（也用于查找翻译标题+查看全部）
     */
    function _buildCategoryRow(icon, stationsList, categoryKey) {
        if (!stationsList || stationsList.length === 0) return '';
        var _t = window.t || function(k) { return k; };
        var titleMap = {
            hot: 'catHot', localHot: 'catLocalHot', news: 'catNews',
            pop: 'catPop', classical: 'catClassical', jazz: 'catJazz',
            rock: 'catRock', electronic: 'catElectronic', ambient: 'catAmbient',
            oldies: 'catOldies', country: 'genreCountry', latin: 'genreLatin',
            hiphop: 'genreHiphop'
        };
        var title = _t(titleMap[categoryKey] || categoryKey) || title;

        var html = '<div class="category-row" data-cat="' + categoryKey + '">'
            + '<div class="category-row-header">'
            + '<span class="category-row-icon">' + icon + '</span>'
            + '<span class="category-row-title">' + title + '</span>'
            + '<span class="category-row-count">' + stationsList.length + '个</span>';

        // "查看全部" 按钮
        if (categoryKey && stationsList.length >= 10) {
            html += '<button class="category-row-more" onclick="showCategoryAll(\'' + categoryKey + '\')">' + _t('viewAll') + '</button>';
        }

        html += '</div>'
            + '<div class="category-row-scroll">';

        stationsList.forEach(function(station, idx) {
            var name = _escapeHtml(station.name || '电台');
            var flag = countryToFlag(station.countrycode || '');
            var delayMs = station.delay_ms || 0;
            var delayCls = delayClass(delayMs);
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : (station.favicon || 'app-icon.png');
            var url = station.url_resolved || station.url || '';
            var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
            var isPlaying = window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex] && (window.stations[window.currentStationIndex].url_resolved === url || window.stations[window.currentStationIndex].url === url);
            var cardCls = 'category-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
            var sid = station.id || station.station_uuid || station.station_id || '';

            html += '<button type="button" class="' + cardCls + '" data-url="' + url + '" data-station-id="' + sid
                + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
                + window._faviconImgTag(station.favicon, 'category-card-icon', '')
                + _buildTimeSegmentBar(station)
                + '<div class="category-card-name" title="' + name + '">' + name + '</div>'
                + '<div class="category-card-meta">'
                + (flag ? '<span class="category-card-flag">' + flag + '</span>' : '')
                + _speechRateBadge(station)
                + '<span class="category-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                + '</div>'
                + '</button>';
        });

        html += '</div></div>';
        return html;
    }

    /**
     * 构建电台卡片（网格布局）
     */
    function _buildStationCard(station, idx, prefix) {
        var name = _escapeHtml(station.name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        // 与 renderStationItemHTML 对齐：favicon 需先过 isValidFavicon 校验，无效时直接使用默认图标，
        // 避免收藏缓存中的无效 favicon（如 'null'/失效链接）发起无效请求后才回退
        var faviconOk = station.favicon && (typeof window.isValidFavicon !== 'function' || window.isValidFavicon(station.favicon));
        var fav = faviconOk ? ((typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : station.favicon) : '';
        var url = station.url_resolved || station.url || '';
        var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
        // 播放态判定改用权威的 playingStationRef()（与 setCardPlayState / 推荐页同源），
        // 不再只比对 window.stations[currentStationIndex]——否则「从分类/API 收藏、不在 stations(240) 内」
        // 的电台经 playStationByUrl 播放后，收藏页点击触发的整页重绘(_renderFavoritesPage)会把 .playing 擦掉，
        // 导致收藏页正在播放的卡片失去主题色环（其它 .station-card 页面同理）。
        var _brPlaying = (typeof window.playingStationRef === 'function') ? window.playingStationRef() : null;
        var isPlaying = !!(_brPlaying && url && (_brPlaying.url_resolved === url || _brPlaying.url === url));
        var cardCls = 'station-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        // 收藏卡补回 station-item-fav-{idx} id（favorites 数组下标），供 updateStationHighlight / cache-system 定位
        var cardId = (prefix === 'fav') ? ' id="station-item-fav-' + idx + '"' : '';

        return '<button type="button" class="' + cardCls + '"' + cardId + ' data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(faviconOk ? station.favicon : '', 'station-card-icon', '')
            + _buildTimeSegmentBar(station)
            + '<div class="station-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="station-card-meta">'
            + (flag ? '<span class="station-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="station-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                        + '</div>'
                        + '</button>';
    }

    /**
     * 绑定分类项目点击事件
     */
    function _bindCategoryItemEvents(container) {
        function _findStationIndex(url) {
            if (!url) return -1;
            for (var i = 0; i < (window.stations || []).length; i++) {
                var s = window.stations[i];
                if (s && (s.url_resolved === url || s.url === url)) return i;
            }
            return -1;
        }

        container.querySelectorAll('.category-card, .station-card, .recommend-card').forEach(function(btn) {
            // === 单击：播放 ===
            // 统一走 playStationByEl：卡片内嵌 data-station 完整 JSON 时与收藏路径同源还原，
            // 保证不在 stations(240) 内的站播放后仍持有完整字段（图标/语言/延迟等）
            btn.addEventListener('click', function() {
                if (typeof window.playStationByEl === 'function') {
                    window.playStationByEl(btn);
                } else {
                    // 兜底：纯 data-* 属性路径（老版本）
                    var url = btn.getAttribute('data-url');
                    var idx = _findStationIndex(url);
                    if (idx >= 0 && typeof window.playStation === 'function') {
                        window.playStation(idx);
                    } else if (typeof window.playStationByUrl === 'function') {
                        var nameEl = btn.querySelector('.category-card-name, .station-card-name, .recommend-card-name, .search-result-name');
                        var name = nameEl ? nameEl.textContent : '';
                        var favicon = btn.getAttribute('data-favicon') || '';
                        var stationId = btn.getAttribute('data-station-id') || '';
                        var _dms = parseInt(btn.getAttribute('data-delay-ms')) || 0;
                        var _cc = btn.getAttribute('data-countrycode') || '';
                        window.playStationByUrl(url, name, favicon, stationId,
                            (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                    }
                }
                // 播放列表按栏目(板块)替换的逻辑已下沉到 playStationByEl → _applyColumnFromEl（统一覆盖推荐/分类/发现等所有卡片）
                // 跑马灯：点到非焦点卡起播后，立刻把这张卡转到焦点中心。
                // 不等起播结果（乐观执行），否则要等起播确认才转动，谈不上「迅速」。
                _focusPeekCard(btn);
            });
        });
    }

    /**
     * 跑马灯卡片起播后把它转到焦点中心（仅推荐页 .peek-card 生效，其它卡片直接忽略）。
     * 只负责视图转动，播放由调用方先行完成；卡上的 data-peek-idx 是逻辑索引（0 基，
     * 3 份副本共用），与 PeekCarousel 的 index() 同源，可直接写进 _peekIdxMap 供重挂载恢复。
     */
    function _focusPeekCard(btn) {
        if (!btn || !btn.classList || !btn.classList.contains('peek-card')) return;
        var sec = btn.closest ? btn.closest('.recommend-section[data-section-key]') : null;
        if (!sec) return;
        var key = sec.getAttribute('data-section-key');
        var inst = key ? _peekInstances[key] : null;
        if (!inst || typeof inst.animateTo !== 'function') return;
        var idx = parseInt(btn.getAttribute('data-peek-idx'), 10);
        if (isNaN(idx)) return;
        try { _peekIdxMap[key] = window.PeekCarousel.wrapIdx(idx, inst.total()); } catch (e) {}
        try { inst.animateTo(idx); } catch (e) {}
    }

    // ============ 搜索页功能 ============
    var _searchPageQuery = '';
    var _searchPageDebounce = null;
    var _searchPageMode = 'local'; // 'local' | 'ai'

    /**
     * 搜索页输入事件（带防抖）
     */
    window.onSearchPageInput = function() {
        var input = document.getElementById('searchPageInput');
        var query = (input ? input.value : '').trim();

        // 输入为空时显示建议
        if (query.length === 0) {
            _showSearchSuggestions();
            return;
        }

        // 立即执行本地模糊搜索
        if (query.length >= 1) {
            window.searchPageStations();
        }

        // 防抖：为 AI 搜索节流
        clearTimeout(_searchPageDebounce);
        _searchPageDebounce = setTimeout(function() {
            window.searchPageStations();
        }, 200);
    };

    /**
     * 清除搜索页输入
     */
    window.clearSearchPage = function() {
        var input = document.getElementById('searchPageInput');
        var clearBtn = document.getElementById('searchPageClearBtn');
        var results = document.getElementById('searchPageResults');
        if (input) input.value = '';
        if (clearBtn) clearBtn.style.display = 'none';
        if (results) results.innerHTML = '';
        _searchPageQuery = '';
        _searchPageResults = [];
        _searchPageOffset = 0;
        _showSearchSuggestions();
    };

    /**
     * 搜索页搜索（支持本地 + AI）
     */
    window.searchPageStations = function(forceDB) {
        var input = document.getElementById('searchPageInput');
        if (!input) return;

        var query = input.value.trim();
        if (!query) {
            _showSearchSuggestions();
            return;
        }

        _searchPageQuery = query;
        var container = document.getElementById('searchPageResults');
        if (!container) return;

        // 1. 立即本地模糊搜索
        _searchPageMode = 'local';
        _performLocalSearch(query, container);

        // 2. AI 搜索异步补充 — 直接调用 API，不污染全局 stations
        var isAIEnabled = typeof window.isAISearchEnabled === 'function' ? window.isAISearchEnabled() : true;
        if (isAIEnabled) {
            var apiUrl = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1') + '/ai/search?q=' + encodeURIComponent(query) + '&limit=8';
            (typeof window.apiFetch === 'function' ? window.apiFetch(apiUrl, {}, 30000) : fetch(apiUrl, { signal: AbortSignal.timeout(30000) }))
                .then(function(r) { return r.json(); })
                .then(function(json) {
                    var aiResults = json.data || [];
                    if (!aiResults || aiResults.length === 0) return;
                    var existing = {};
                    _searchPageResults.forEach(function(s) {
                        var k = s.url_resolved || s.url || s.name;
                        if (k) existing[k] = true;
                    });
                    var added = [];
                    aiResults.forEach(function(s) {
                        var k = s.url_resolved || s.url || s.name;
                        if (k && !existing[k]) {
                            existing[k] = true;
                            added.push(s);
                        }
                    });
                    if (added.length > 0) {
                        _searchPageResults = _searchPageResults.concat(added);
                        _searchPageMode = 'ai';
                        _renderSearchResults(container, _searchPageResults, false);
                    }
                }).catch(function() {});
        }

        // 3. 用户点击"搜索"按钮或按 Enter → 强制启动服务器查询
        if (forceDB && query) {
            var _t = window.t || function(k) { return k; };
            if (_searchPageResults.length === 0) {
                container.innerHTML = '<div class="search-empty"><div class="search-empty-icon">🔍</div><div class="search-empty-text">' + _t('searchServerSearching') + '</div></div>';
            }
            _fetchMoreFromDB(query, container, true);
        }
    };

    /**
     * 执行本地搜索
     */
    function _performLocalSearch(query, container) {
        var queryLower = query.toLowerCase();
        var altKeywords = window._pendingSearchAltKeywords || [];
        var allTerms = [queryLower];
        altKeywords.forEach(function(kw) {
            if (kw && kw.toLowerCase().indexOf(allTerms[0]) < 0) {
                allTerms.push(kw.toLowerCase());
            }
        });
        var localResults = (window.stations || []).filter(function(s) {
            var name = (s.name || '').toLowerCase();
            var country = (s.country || '').toLowerCase();
            var language = (s.language || '').toLowerCase();
            var tags = (s.tags || '').toLowerCase();
            var state = (s.state || '').toLowerCase();
            var queryLower = allTerms[0]; // 主查询词
            // OR 匹配：任一 alt 术语匹配即可
            for (var i = 0; i < allTerms.length; i++) {
                if (name.indexOf(allTerms[i]) >= 0 ||
                    country.indexOf(allTerms[i]) >= 0 ||
                    language.indexOf(allTerms[i]) >= 0 ||
                    tags.indexOf(allTerms[i]) >= 0 ||
                    state.indexOf(allTerms[i]) >= 0) {
                    return true;
                }
            }
            return false;
        }).sort(function(a, b) {
            // 名称匹配优先
            var aName = (a.name || '').toLowerCase().indexOf(queryLower) >= 0;
            var bName = (b.name || '').toLowerCase().indexOf(queryLower) >= 0;
            if (aName && !bName) return -1;
            if (!aName && bName) return 1;
            return (b.clickcount || 0) - (a.clickcount || 0);
        }).slice(0, 50);
        _renderSearchResults(container, localResults);
    }

    /**
     * 执行数据库搜索（先本地匹配，再异步请求全库，取并集去重）
     */
    var _searchPageOffset = 0;
    var _searchPageResults = [];

    function _performLocalSearch(query, container) {
        var queryLower = query.toLowerCase();
        var localResults = (window.stations || []).filter(function(s) {
            var name = (s.name || '').toLowerCase();
            var country = (s.country || '').toLowerCase();
            var language = (s.language || '').toLowerCase();
            var tags = (s.tags || '').toLowerCase();
            var state = (s.state || '').toLowerCase();
            return name.indexOf(queryLower) >= 0 ||
                   country.indexOf(queryLower) >= 0 ||
                   language.indexOf(queryLower) >= 0 ||
                   tags.indexOf(queryLower) >= 0 ||
                   state.indexOf(queryLower) >= 0;
        }).sort(function(a, b) {
            var aName = (a.name || '').toLowerCase().indexOf(queryLower) >= 0;
            var bName = (b.name || '').toLowerCase().indexOf(queryLower) >= 0;
            if (aName && !bName) return -1;
            if (!aName && bName) return 1;
            return (b.clickcount || 0) - (a.clickcount || 0);
        });

        // 去重
        var seen = {};
        _searchPageResults = localResults.filter(function(s) {
            var key = s.url_resolved || s.url || s.name;
            if (seen[key]) return false;
            seen[key] = true;
            return true;
        });
        _searchPageOffset = 50;

        // 立即显示本地结果
        _renderSearchResults(container, _searchPageResults, true);

        // 本地无结果时显示"点击搜索服务器"提示
        var _t = window.t || function(k) { return k; };
        if (_searchPageResults.length === 0) {
            container.innerHTML = '<div class="search-empty">'
                + '<div class="search-empty-icon">🔍</div>'
                + '<div class="search-empty-text">' + _t('searchLocalNoMatch') + '</div>'
                + '<button class="search-server-btn" onclick="window._searchPageDBSearch(\'' + query.replace(/'/g, "\\'") + '\')">' + _t('searchBtn') + '</button>'
                + '</div>';
        }

        // 不再自动搜索服务器，等待用户点击按钮
    }

    // 搜索页点击"搜索服务器"按钮触发
    window._searchPageDBSearch = function(query) {
        var container = document.getElementById('searchPageResults');
        if (!container) return;
        var _t = window.t || function(k) { return k; };
        container.innerHTML = '<div class="search-empty"><div class="search-empty-icon">🔍</div><div class="search-empty-text">' + _t('searchServerSearching') + '</div></div>';
        _fetchMoreFromDB(query, container, true);
    };

    async function _fetchMoreFromDB(query, container, replace) {
        try {
            var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
            // 多关键词 OR 搜索：中文 + 英文备用关键词
            var keywords = [query];
            var altKeywords = window._pendingSearchAltKeywords || [];
            altKeywords.forEach(function(kw) {
                if (kw && keywords.indexOf(kw) < 0) {
                    keywords.push(kw);
                }
            });
            // 并行搜索每一个关键词
            var results = await Promise.all(keywords.map(function(kw) {
                var params = new URLSearchParams({
                    keyword: kw,
                    limit: 50,
                    offset: replace ? 0 : _searchPageOffset,
                    sort: 'clickcount',
                    order: 'desc'
                });
                return (typeof window.apiFetch === 'function' ? window.apiFetch(apiBase + '/stations?' + params.toString(), {}, 30000) : fetch(apiBase + '/stations?' + params.toString(), { signal: AbortSignal.timeout(30000) }))
                    .then(function(r) { return r.ok ? r.json() : { data: [] }; })
                    .then(function(j) { return j.data || j || []; })
                    .catch(function() { return []; });
            }));
            // 合并去重
            var merged = [];
            var seen = {};
            results.forEach(function(arr) {
                (arr || []).forEach(function(s) {
                    var k = s.url_resolved || s.url || s.name || '';
                    if (k && !seen[k]) {
                        seen[k] = true;
                        merged.push(s);
                    }
                });
            });
            if (merged.length === 0) { _showFinalEmpty(container); return; }
            var existingUrls = {};
            _searchPageResults.forEach(function(s) {
                var k = s.url_resolved || s.url || s.name;
                if (k) existingUrls[k] = true;
            });
            var added = 0;
            merged.forEach(function(s) {
                var k = s.url_resolved || s.url || s.name;
                if (k && !existingUrls[k]) {
                    _searchPageResults.push(s);
                    existingUrls[k] = true;
                    added++;
                }
            });
            _searchPageOffset += merged.length;
            if (added > 0) {
                _renderSearchResults(container, _searchPageResults, false);
            }
            if (merged.length >= 50) {
                _appendLoadMoreBtn(container, query);
            }
        } catch (e) { _showFinalEmpty(container); }
    }

    function _showFinalEmpty(container) {
        if (_searchPageResults.length === 0) {
            var _t = window.t || function(k) { return k; };
            container.innerHTML = '<div class="search-empty">'
                + '<div class="search-empty-icon">🔍</div>'
                + '<div class="search-empty-text">' + _t('noSearchResults') + '</div>'
                + '<div class="search-empty-hint">' + _t('searchEmptyHint') + '</div>'
                + '</div>';
        }
    }

    function _appendLoadMoreBtn(container, query) {
        var old = document.getElementById('searchLoadMoreBtn');
        if (old) old.remove();
        var btn = document.createElement('button');
        btn.id = 'searchLoadMoreBtn';
        btn.className = 'search-load-more';
        btn.textContent = '加载更多…';
        btn.onclick = function() {
            btn.textContent = '加载中…';
            btn.disabled = true;
            _fetchMoreFromDB(query, container, false).then(function() {
                btn.remove();
            }).catch(function() {
                btn.textContent = '加载失败，点击重试';
                btn.disabled = false;
            });
        };
        container.appendChild(btn);
    }

    /**
     * 执行 AI 搜索
     */
    async function _performAISearch(query, container) {
        try {
            var aiResults = await window.aiSearchStations(query);
            if (aiResults && aiResults.length > 0) {
                _renderSearchResults(container, aiResults);
            } else {
                _performLocalSearch(query, container);
            }
        } catch (e) {
            console.warn('[search-page] AI 搜索失败，降级到本地:', e);
            _performLocalSearch(query, container);
        }
    }

    /**
     * 显示搜索建议（输入框为空时）
     */
    function _showSearchSuggestions() {
        var container = document.getElementById('searchPageResults');
        if (!container) return;

        var html = '<div class="search-suggestions">';

        // 热门搜索标签
        var _t = window.t || function(k) { return k; };
        html += '<div class="search-section-title">' + _t('searchHotTags') + '</div>';
        html += '<div class="search-tags">';
        var hotTags = ['新闻', '音乐', '古典', '爵士', '摇滚', '电子', '流行', '华语', '英语', '日语'];
        hotTags.forEach(function(tag) {
            html += '<button class="search-tag" onclick="document.getElementById(\'searchPageInput\').value=\'' + tag + '\';searchPageStations();">' + tag + '</button>';
        });
        html += '</div>';

        // 分类快捷入口
        html += '<div class="search-section-title">' + _t('searchCategories') + '</div>';
        html += '<div class="search-categories">';
        var categories = [
            { icon: '📰', name: '新闻资讯', key: 'news' },
            { icon: '🎤', name: '流行音乐', key: 'pop' },
            { icon: '🎻', name: '古典音乐', key: 'classical' },
            { icon: '🎷', name: '爵士蓝调', key: 'jazz' },
            { icon: '🎸', name: '摇滚音乐', key: 'rock' },
            { icon: '🎧', name: '电子舞曲', key: 'electronic' },
            { icon: '🌙', name: '轻松氛围', key: 'ambient' },
            { icon: '🤠', name: '乡村音乐', key: 'country' },
            { icon: '💃', name: '拉丁音乐', key: 'latin' },
            { icon: '📻', name: '经典怀旧', key: 'oldies' }
        ];
        categories.forEach(function(cat) {
            html += '<button class="search-category-btn" onclick="showCategoryAll(\'' + cat.key + '\', \'' + cat.name + '\')">'
                + '<span class="search-category-icon">' + cat.icon + '</span>'
                + '<span class="search-category-name">' + cat.name + '</span>'
                + '</button>';
        });
        html += '</div>';

        html += '</div>';
        container.innerHTML = html;
    }

    /**
     * 渲染搜索结果
     */
    function _renderSearchResults(container, results) {
        var _t = window.t || function(k) { return k; };
        if (!results || results.length === 0) {
            container.innerHTML = '<div class="search-empty">'
                + '<div class="search-empty-icon">🔍</div>'
                + '<div class="search-empty-text">' + _t('noSearchResults') + '</div>'
                + '<div class="search-empty-hint">' + _t('searchEmptyHint') + '</div>'
                + '</div>';
            return;
        }

        var html = '<div class="search-results-header">'
            + '<span class="search-results-title">' + _t('searchResults') + '</span>'
            + '<span class="search-results-count">' + _t('searchStationCount').replace('{0}', results.length) + '</span>'
            + '</div>';

        results.forEach(function(station, idx) {
            var name = station.name || '电台';
            var country = station.country || '';
            var language = station.language || '';
            var tags = station.tags || '';
            var delayMs = station.delay_ms || 0;
            var delayCls = delayClass(delayMs);
            var flag = countryToFlag(station.countrycode || '');
            var url = station.url_resolved || station.url || '';
            var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) { return f.url === url || f.url_resolved === url; });
            var isPlaying = window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex] && (window.stations[window.currentStationIndex].url_resolved === url || window.stations[window.currentStationIndex].url === url);
            var itemCls = 'search-result-item' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
            var sid = station.id || station.station_uuid || station.station_id || '';

            // 高亮匹配的标签
            var tagsDisplay = tags.substring(0, 40);
            if (_searchPageQuery && tagsDisplay) {
                var queryLower = _searchPageQuery.toLowerCase();
                var tagsLower = tagsDisplay.toLowerCase();
                var matchIdx = tagsLower.indexOf(queryLower);
                if (matchIdx >= 0) {
                    var before = tagsDisplay.substring(0, matchIdx);
                    var match = tagsDisplay.substring(matchIdx, matchIdx + _searchPageQuery.length);
                    var after = tagsDisplay.substring(matchIdx + _searchPageQuery.length);
                    tagsDisplay = before + '<mark>' + match + '</mark>' + after;
                }
            }

            html += '<div class="' + itemCls + '" data-url="' + url + '" data-station-id="' + sid
                + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
                + window._faviconImgTag(station.favicon, 'search-result-icon', '')
                + '<div class="search-result-info">'
                + '<div class="search-result-name">' + name + '</div>'
                + '<div class="search-result-meta">'
                + (flag ? '<span class="search-result-flag">' + flag + '</span>' : '')
                + (country ? '<span>' + country + '</span>' : '')
                + (language ? '<span>' + language + '</span>' : '')
                + '<span class="search-result-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                + '</div>'
                + (tagsDisplay ? '<div class="search-result-tags">' + tagsDisplay + '</div>' : '')
                + _buildTimeSegmentBar(station)
                + '</div>'
                + '</div>';
        });

        container.innerHTML = html;

        // 绑定点击事件
        container.querySelectorAll('.search-result-item').forEach(function(item, si) {
            item.addEventListener('click', function() {
                var url = item.getAttribute('data-url');
                if (!url) return;

                var idx = -1;
                for (var i = 0; i < (window.stations || []).length; i++) {
                    var s = window.stations[i];
                    if (s && (s.url_resolved === url || s.url === url)) {
                        idx = i;
                        break;
                    }
                }

                // 原始结果对象（含完整 favicon/delay_ms 等），随播放传给 playStationByUrl 补全
                var st = results[si] || null;

                if (idx >= 0 && typeof window.playStation === 'function') {
                    // 命中的 station 可能残缺（历史直连对象），用原始结果补全后播放
                    if (st && typeof window._mergeStationFields === 'function') {
                        window._mergeStationFields(stations[idx], st);
                    }
                    window.playStation(idx);
                } else if (typeof window.playStationByUrl === 'function') {
                    var nameEl = item.querySelector('.search-result-name');
                    var name = nameEl ? nameEl.textContent : '';
                    var favicon = (st && st.favicon) || item.getAttribute('data-favicon') || '';
                    var stationId = (st && (st.id || st.station_uuid || st.station_id)) || item.getAttribute('data-station-id') || '';
                    window.playStationByUrl(url, name, favicon, stationId, st);
                }
            });
        });
    }

    // ============ 我的页功能 ============
    /**
     * 更新"收听历史"标题行右侧的总时长显示
     * 本地累计 + 云端累计合并显示（本地为匿名时期累计，云端为登录后 /me/stats 服务端累计）
     */
    function _updateListenStatsSpan(statsSpan, data) {
        if (!statsSpan) return;
        var localSec = (typeof window.getLocalListenTotalSec === 'function' ? (window.getLocalListenTotalSec() || 0) : 0);
        var cloudSec = (data && data.total_listen_duration != null) ? (data.total_listen_duration || 0) : 0;
        var totalHours = (localSec + cloudSec) / 3600;
        if (totalHours > 0) {
            statsSpan.textContent = '累计收听' + totalHours.toFixed(1) + '小时';
        } else {
            // 已登录但 data 为 null（如 token 过期）：保持上次显示，不覆盖为空
            var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
            if (loggedIn && statsSpan.textContent && statsSpan.textContent.indexOf('累计收听') === 0) {
                return;
            }
            statsSpan.textContent = '';
        }
    }

    /** 每 5 分钟刷新收听总时长（登录拉接口 / 匿名读本地），全局常驻 */
    function _refreshListenStats() {
        var statsSpan = document.getElementById('mineListeningStats');
        if (!statsSpan) return;
        var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
        if (!loggedIn) {
            _updateListenStatsSpan(statsSpan, null);
            return;
        }
        // 走 authGetV2：token 过期返回 401 时由 _handleAuthError 清除 token 并重新登录，
        // 避免静默显示空（此时退化为本地累计时长）
        window.authGetV2('/me/stats')
            .then(function(resp) {
                if (resp && resp.data) _updateListenStatsSpan(statsSpan, resp.data);
            })
            .catch(function() {});
    }
    setInterval(_refreshListenStats, 5 * 60 * 1000);

    /**
     * 刷新我的页面
     */
    window.refreshMinePage = function() {
        var _t = window.t || function(k) { return k; };

        // ======== 1. 账号信息 ========
        var accountInfo = document.getElementById('mineAccountInfo');
        if (accountInfo) {
            var loggedIn = window.isLoggedIn && window.isLoggedIn();
            if (loggedIn) {
                var userInfo = window.getUserInfo ? window.getUserInfo() : null;
                var name = userInfo ? (userInfo.name || '用户') : '用户';
                var email = userInfo ? (userInfo.email || '') : '';
                var createdStr = _formatDate(userInfo ? userInfo.createdAt : null);
                var lastStr = _formatDate(userInfo ? userInfo.lastLoginAt : null);
                accountInfo.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">'
                    + '<span style="font-size:32px;">👤</span>'
                    + '<button onclick="window.logout&&window.logout()" style="padding:4px 12px;font-size:12px;border-radius:8px;background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);cursor:pointer;">退出登录</button>'
                    + '</div>'
                    + '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:var(--gray-600);">'
                    + '<span>✉️</span><span>' + _escapeHtml(email) + '</span></div>'
                    + '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:var(--gray-600);">'
                    + '<span>👤</span><span style="color:var(--gray-500);">昵称:</span><span style="color:var(--gray-700);">' + _escapeHtml(name) + '</span></div>'
                    + '<div style="display:flex;flex-wrap:wrap;gap:8px;padding:3px 0;font-size:12px;color:var(--gray-500);">'
                    + '<span>📅 首次登录: ' + createdStr + '</span>'
                    + '<span>📅 上次登录: ' + lastStr + '</span></div>';
            } else {
                accountInfo.innerHTML = '<div style="text-align:center;padding:8px 0;">'
                    + '<div style="font-size:14px;color:var(--gray-500);margin-bottom:10px;">未登录</div>'
                    + '<button onclick="window.showLogin&&window.showLogin()" style="padding:8px 24px;background:var(--primary);color:#fff;border:none;border-radius:10px;cursor:pointer;font-size:14px;">登录 / 注册</button>'
                    + '</div>';
            }
        }

        // ======== 3. 同步收藏夹（可展开） ========
        (function() {
            var header = document.getElementById('mineSyncHeader');
            var body = document.getElementById('mineSyncBody');
            var arrow = document.getElementById('mineSyncArrow');
            var statusEl = document.getElementById('mineSyncStatus');
            var tabsEl = document.getElementById('mineSyncModeTabs');
            if (!header || !body || !arrow) return;

            var syncModeKey = 'brSyncMode';
            var getSyncMode = function() {
                try { var m = localStorage.getItem(syncModeKey); if (m) return m; } catch(e) {}
                return 'both';
            };
            var currentSyncMode = getSyncMode();
            var syncExpanded = false;

            // 构建模式选项卡
            var modes = [
                { key: 'upload', label: '上传', desc: '本地上传至云端' },
                { key: 'download', label: '下载', desc: '云端下载至本地' },
                { key: 'both', label: '双向', desc: '双向合并同步' },
            ];
            var modeTabs = {};
            if (tabsEl) {
                tabsEl.innerHTML = '<div style="font-size:12px;color:var(--gray-500);margin-bottom:6px;">同步模式</div>'
                    + '<div id="mineSyncModeTabContainer" style="display:flex;border-bottom:1px solid rgba(0,0,0,0.08);margin-bottom:8px;"></div>';
                var tabContainer = document.getElementById('mineSyncModeTabContainer');
                modes.forEach(function(m) {
                    var active = m.key === currentSyncMode;
                    var tab = document.createElement('button');
                    tab.style.cssText = 'flex:1;padding:8px 4px;font-size:12px;border:none;border-bottom:2px solid ' + (active ? 'var(--primary)' : 'transparent') + ';background:transparent;color:' + (active ? 'var(--primary)' : 'var(--gray-500)') + ';cursor:pointer;text-align:center;line-height:1.3;transition:color 0.15s,border-color 0.15s;';
                    tab.textContent = m.label;
                    tab.title = m.desc;
                    tab.onclick = function() {
                        currentSyncMode = m.key;
                        try { localStorage.setItem(syncModeKey, currentSyncMode); } catch(e) {}
                        modes.forEach(function(m2) {
                            var t = modeTabs[m2.key];
                            if (t) {
                                var act = m2.key === currentSyncMode;
                                t.style.borderBottomColor = act ? 'var(--primary)' : 'transparent';
                                t.style.color = act ? 'var(--primary)' : 'var(--gray-500)';
                            }
                        });
                    };
                    modeTabs[m.key] = tab;
                    tabContainer.appendChild(tab);
                });
            }

            // 点击标题展开/收起
            var toggleSync = function() {
                syncExpanded = !syncExpanded;
                arrow.textContent = syncExpanded ? '▾' : '▸';
                arrow.classList.toggle('open', syncExpanded);
                body.style.maxHeight = syncExpanded ? '300px' : '0';
            };
            header.onclick = toggleSync;
        })();

        // ======== 4. 收听历史（累计时长 Top 10） ========
        (function() {
            var header = document.getElementById('mineListeningHeader');
            var body = document.getElementById('mineListeningBody');
            var arrow = document.getElementById('mineListeningArrow');
            var content = document.getElementById('mineListeningContent');
            if (!header || !body || !arrow || !content) return;

            var expanded = false;
            var loaded = false;

            header.onclick = function() {
                expanded = !expanded;
                arrow.textContent = expanded ? '▾' : '▸';
                arrow.classList.toggle('open', expanded);
                body.style.maxHeight = expanded ? '420px' : '0';
                if (expanded && !loaded) {
                    loaded = true;
                    content.innerHTML = '<div style="text-align:center;font-size:13px;color:var(--gray-400);padding:16px 0;">加载中...</div>';
                    _loadListeningStats(content);
                }
            };
        })();

        /** 按累计收听时长降序（纯数值比较，杜绝字符串/权重口径导致的错序） */
        function _sortByTotalDuration(list) {
            if (!Array.isArray(list) || list.length < 2) return list;
            list.sort(function(a, b) {
                return (Number(b && b.total_duration) || 0) - (Number(a && a.total_duration) || 0);
            });
            return list;
        }

        function _loadListeningStats(content) {
            // 优先使用服务端聚合接口，降级到客户端聚合
            var promise;
            if (typeof window.fetchTopStations === 'function' && window.isLoggedIn()) {
                // 'total'：本卡片展示的是「累计收听时长」，排序必须是全时段累计降序。
                // 服务端默认是「常听」衰减权重口径，与显示口径不一致会出现
                // 11h37m 排在 89h48m 之前；且 decay 段取满名额时 total 段不查，
                // 近一年之外的大时长台不会返回，前端重排也补不回来。
                promise = window.fetchTopStations(10, 'total').then(function(resp) {
                    return (resp && resp.data) ? resp.data : (Array.isArray(resp) ? resp : []);
                }).catch(function() { return []; });
            } else {
                // 未登录：拉取本地+服务端历史，客户端聚合
                promise = (typeof window.fetchListeningHistory === 'function'
                    ? window.fetchListeningHistory(200, 0)
                    : Promise.resolve([])
                ).then(function(resp) {
                    var list = resp && resp.data ? resp.data : (Array.isArray(resp) ? resp : []);
                    return _aggregateStations(list, 10);
                });
            }

            promise.then(function(topStations) {
                // 兜底重排：服务端尚未支持 mode 参数时返回的仍是「常听」衰减顺序，
                // 这里按累计时长降序再排一次，保证「显示什么就按什么排」。
                _sortByTotalDuration(topStations);
                if (!topStations || !topStations.length) {
                    content.innerHTML = '<div style="text-align:center;font-size:13px;color:var(--gray-500);padding:24px 0;">暂无收听记录</div>';
                    return;
                }
                _renderTopStations(content, topStations);
            }).catch(function() {
                content.innerHTML = '<div style="text-align:center;font-size:13px;color:#ef4444;padding:16px 0;">加载失败</div>';
            });
        }

        // 暴露给全局，用于登录后刷新
        window._refreshListeningStats = function() {
            var content = document.getElementById('mineListeningContent');
            if (content) {
                _loadListeningStats(content);
            }
        };

        /** 客户端聚合：按 station_id 合并累计时长，取前 N */
        function _aggregateStations(list, topN) {
            var map = {};
            list.forEach(function(r) {
                var sid = String(r.station_id || '');
                if (!sid) return;
                if (!map[sid]) {
                    map[sid] = {
                        station_id: sid,
                        station_name: r.station_name || '',
                        total_duration: 0,
                        favicon: r.favicon || '',
                        url: r.url || r.url_resolved || '',
                    };
                }
                map[sid].total_duration += (r.duration || 0);
                // 优先用有名字的记录
                if (!map[sid].station_name && r.station_name) map[sid].station_name = r.station_name;
                if (!map[sid].favicon && r.favicon) map[sid].favicon = r.favicon;
            });
            var arr = Object.values(map);
            arr.sort(function(a, b) { return b.total_duration - a.total_duration; });
            return arr.slice(0, topN);
        }

        /** 渲染 Top 电台列表 */
        function _renderTopStations(content, list) {
            var html = '<div style="max-height:370px;overflow-y:auto;">';
            list.forEach(function(r, idx) {
                var name = r.station_name || r.name || '未知电台';
                var duration = r.total_duration || r.duration || 0;
                var durationStr = _fmtDuration(duration);
                // 走统一 favicon 渲染：CF 挑战/挂起源自动回退 app-icon.png（原实现仅 display:none 会留空白）
                var favicon = r.favicon
                    ? window._faviconImgTag(r.favicon, '', '', 'width:24px;height:24px;border-radius:50%;object-fit:cover;flex-shrink:0;')
                    : '<span style="font-size:18px;flex-shrink:0;">📻</span>';
                var rUrl = r.url || r.url_resolved || '';
                var onClick = rUrl
                    ? 'window.playStationByUrl(decodeURIComponent(\'' + encodeURIComponent(rUrl) + '\'),decodeURIComponent(\'' + encodeURIComponent(name) + '\'),decodeURIComponent(\'' + encodeURIComponent(r.favicon || '') + '\'),\'' + (String(r.station_id || '').replace(/'/g,"\\'")) + '\')'
                    : '';
                var rankBadge = idx < 3
                    ? '<span style="font-weight:700;color:' + ['#f59e0b','#94a3b8','#cd7f32'][idx] + ';margin-right:6px;">' + (idx+1) + '</span>'
                    : '<span style="color:var(--gray-400);margin-right:6px;font-size:12px;">' + (idx+1) + '</span>';

                html += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid rgba(0,0,0,0.05);' + (rUrl?'cursor:pointer;':'') + '" onclick="' + onClick + '">'
                    + rankBadge
                    + favicon
                    + '<div style="flex:1;min-width:0;">'
                    + '<div style="font-size:13px;font-weight:500;color:var(--gray-700);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + name + '</div>'
                    + '</div>'
                    + '<div style="font-size:12px;font-weight:600;color:var(--primary);flex-shrink:0;">' + durationStr + '</div>'
                    + '</div>';
            });
            html += '</div>';
            content.innerHTML = html;
        }

        /** 格式化时长 */
        function _fmtDuration(seconds) {
            if (seconds >= 3600) {
                var h = Math.floor(seconds / 3600);
                var m = Math.floor((seconds % 3600) / 60);
                return h + 'h ' + (m > 0 ? m + 'm' : '');
            } else if (seconds >= 60) {
                return Math.floor(seconds / 60) + 'm';
            }
            return seconds + 's';
        }

        // ======== 5. 定时关闭 ========
        var timerInfo = document.getElementById('mineTimerInfo');
        if (timerInfo) {
            timerInfo.innerHTML = '<div style="display:flex;gap:6px;">'
                + '<button onclick="window.startTimer(15*60*1000)" style="flex:1;padding:10px 6px;font-size:12px;background:transparent;border:none;border-radius:8px;cursor:pointer;color:var(--gray-700);transition:background 0.2s ease;" onmouseover="this.style.background=\'rgba(213,67,47,0.08)\'" onmouseout="this.style.background=\'transparent\'">' + t('mineTimer15') + '</button>'
                + '<button onclick="window.startTimer(30*60*1000)" style="flex:1;padding:10px 6px;font-size:12px;background:transparent;border:none;border-radius:8px;cursor:pointer;color:var(--gray-700);transition:background 0.2s ease;" onmouseover="this.style.background=\'rgba(213,67,47,0.08)\'" onmouseout="this.style.background=\'transparent\'">' + t('mineTimer30') + '</button>'
                + '<button onclick="window.startTimer(45*60*1000)" style="flex:1;padding:10px 6px;font-size:12px;background:transparent;border:none;border-radius:8px;cursor:pointer;color:var(--gray-700);transition:background 0.2s ease;" onmouseover="this.style.background=\'rgba(213,67,47,0.08)\'" onmouseout="this.style.background=\'transparent\'">' + t('mineTimer45') + '</button>'
                + '<button onclick="window.startTimer(60*60*1000)" style="flex:1;padding:10px 6px;font-size:12px;background:transparent;border:none;border-radius:8px;cursor:pointer;color:var(--gray-700);transition:background 0.2s ease;" onmouseover="this.style.background=\'rgba(213,67,47,0.08)\'" onmouseout="this.style.background=\'transparent\'">' + t('mineTimer60') + '</button>'
                + '</div>';
        }

        // ======== 5.5 自动播放开关 ========
        (function() {
            var apInfo = document.getElementById('mineAutoPlayInfo');
            if (!apInfo) return;
            apInfo.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">'
                + '<div style="font-size:12px;color:var(--gray-500);line-height:1.5;">' + t('settingsAutoPlayDesc') + '</div>'
                + '<label class="br-toggle" style="flex-shrink:0;">'
                + '<input type="checkbox" id="mineAutoPlayToggle">'
                + '<span class="br-toggle-slider"></span>'
                + '</label>'
                + '</div>';
            var apToggle = document.getElementById('mineAutoPlayToggle');
            if (apToggle) {
                var apVal = localStorage.getItem('radioAutoPlay');
                apToggle.checked = apVal !== null ? apVal === 'true' : true;
                apToggle.onchange = function() {
                    localStorage.setItem('radioAutoPlay', this.checked ? 'true' : 'false');
                    if (window.showToast) window.showToast(t('settingsAutoPlay') + (this.checked ? ' ✓' : ' ✕'), 2000);
                };
            }
        })();

        // 兜底：确保系统自动播放开关函数始终可用（settings.js 为隐藏入口面板）
        if (typeof window.isAutoPlayEnabled !== 'function') {
            window.isAutoPlayEnabled = function() {
                var v = localStorage.getItem('radioAutoPlay');
                return v !== null ? v === 'true' : true;
            };
        }

        // ======== 6. 版本更新（查更新 + 自动下载 + 安装/下载APK） ========
        (function() {
            var row = document.getElementById('mineUpdateRow');
            var statusEl = document.getElementById('mineUpdateStatus');
            var descEl = document.getElementById('mineUpdateRowDesc');
            if (!row) return;

            var _t = window.t || function(k) { return k; };
            var checking = false;
            var _apkUrl = '/breezeradio.apk?v=' + (window.CURRENT_APP_VER || '4.4.17');

            // —— 网页访客分支（无 Capacitor 原生容器 = 普通浏览器访问网站）——
            // 网页用户没有"已安装 App"概念，这张「版本更新」卡对它们语义应为
            // 「下载安卓 App 安装包」：整行点击直接下载最新 APK，不走 App 内的
            // 检查/热更流程；APK（含 Capacitor）内保持原有逻辑完全不变。
            var _isWebGuest = !(window.Capacitor && window.RadioPlayer);
            var _guestBusy = false;
            var _isIOS = /iP(hone|ad|od)/i.test(navigator.userAgent || '');

            // 网页端下载地址：优先线上 app-version.json 的 apkUrl（确保最新正式包）
            function _guestMetaUrl(_m) {
                var _url = (_m && _m.apkUrl) || _apkUrl;
                return 'https://breezeradio.com.cn' + _url;
            }
            // 拉取线上元信息并缓存（成功后 window._appUpdate 供后续直接复用）
            function _guestFetchMeta() {
                if (window._appUpdate && window._appUpdate.apkUrl) {
                    return Promise.resolve(window._appUpdate);
                }
                return fetch('https://breezeradio.com.cn/app-version.json?v=' + Date.now(), { cache: 'no-store' })
                    .then(function(r) { return r.ok ? r.json() : null; })
                    .catch(function() { return null; })
                    .then(function(_d) {
                        if (_d && _d.apkUrl) window._appUpdate = _d;
                        return _d;
                    });
            }
            // 触发系统下载：隐藏 <a download> 同源下载，页面不跳转、不弹窗拦截
            function _guestStartDl(_d) {
                var _a = document.createElement('a');
                _a.href = _guestMetaUrl(_d);
                _a.setAttribute('download', '');
                _a.style.display = 'none';
                document.body.appendChild(_a);
                _a.click();
                document.body.removeChild(_a);
            }
            // 网页端本卡渲染：主标题 + 副文案均改为下载引导（已知版本时带「最新 vX」）
            var _mainEl = document.getElementById('mineUpdateMain');
            function _renderWebGuestView() {
                if (_mainEl) {
                    _mainEl.textContent = (_t('aboutDownloadApk') || '📲 下载安卓 App');
                    _mainEl.style.color = '#22c55e';
                }
                if (!descEl) return;
                var _vn = (window._appUpdate && window._appUpdate.versionName) ? window._appUpdate.versionName : '';
                if (_vn) {
                    descEl.textContent = (_t('mineUpdateApkDlNew') || '📲 下载安卓安装包（最新 v{0}）').replace('{0}', _vn);
                } else {
                    descEl.textContent = (_t('mineUpdateApkDl') || '📲 点击下载安卓 App 安装包');
                }
                descEl.style.opacity = '';
                if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
            }
            // 网页端点击：拉取最新版本 → 直接下载 APK
            function _webGuestDownload() {
                if (_guestBusy) return;
                if (_isIOS) {
                    if (window.showToast) window.showToast(_t('mineUpdateApkIos') || '该 App 仅支持安卓手机，请用安卓手机打开本页下载', 2500);
                    return;
                }
                _guestBusy = true;
                if (statusEl) { statusEl.textContent = (_t('mineUpdateApkWait') || '正在获取最新版本...'); statusEl.style.color = '#f0764f'; }
                _guestFetchMeta().then(function(_d) {
                    _guestBusy = false;
                    _renderWebGuestView();
                    if (window.showToast) window.showToast((_t('mineUpdateApkStart') || '已开始下载，请留意浏览器下载提示'), 2200);
                    _guestStartDl(_d);
                });
            }

            // 幂等标记是否已"陈旧"：距上次发起热更超 3 分钟仍未见结果（下载中 done/error 均会
            // 很快回调），视为下载已失败/进程已结束，允许点击重试；无时间戳的老标记也视为陈旧。
            function _markStale() {
                try {
                    var ts = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                    if (!ts) return true;
                    return (Date.now() - ts) > 180000;
                } catch (e) { return true; }
            }
            // 热更是否已下载完成、仅差重启：done 回调记录完成时间戳（5 分钟内且晚于发起时间戳），
            // 用于切页/再点卡时把"下载完成待重启"与"仍在下载中"区分开，避免误导文案。
            function _hotDonePending(_code) {
                try {
                    if (!(window._brHotTriggered && window._brHotTriggered(_code))) return false;
                    var _doneTs = parseInt(localStorage.getItem('_autoHotDoneTs') || '0', 10) || 0;
                    var _startTs = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                    return !!_doneTs && _doneTs >= _startTs && (Date.now() - _doneTs) < 300000;
                } catch (e) { return false; }
            }

            // _upd 可选：显式传入某份服务器元信息（如"已是最新"时用最近一次检测结果）；
            // 缺省回退 window._appUpdate，再回退内置 _apkUrl（带当前版本号），保证永远有可用地址
            function _getFullApkUrl(_upd) {
                var _src = _upd || window._appUpdate;
                if (_src && _src.apkUrl) {
                    return 'https://breezeradio.com.cn' + _src.apkUrl;
                }
                return 'https://breezeradio.com.cn' + _apkUrl;
            }

            // 原生热更桥是否可用（仅 APK 内存在，浏览器/旧版 APK 为 false）
            function _bridgeOk() {
                return !!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function');
            }
            // 尝试热更新：返回 true 表示已启动后台热更下载
            function _tryHot(_upd) {
                if (!_upd || !_upd.zipUrl || !_bridgeOk()) return false;
                var _zipFull = 'https://breezeradio.com.cn' + _upd.zipUrl;
                try {
                    window.RadioPlayer.downloadUpdate(_zipFull, parseInt(_upd.versionCode, 10) || 0, _upd.versionName || '');
                    return true;
                } catch (e) { return false; }
            }
            function _markHot(_upd) {
                if (statusEl) {
                    statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _upd.versionName);
                    statusEl.style.color = '#22c55e';
                }
                if (descEl) descEl.textContent = _t('settingsHotUpdateDownloading') || '后台下载中，完成后将提示重启更新...';
            }
            // 启动热更并临时锁定点击（防连点；8 秒后解锁允许失败重试）
            function _startHotFlow(_upd) {
                if (!_tryHot(_upd)) return false;
                checking = true;
                _markHot(_upd);
                setTimeout(function() { checking = false; }, 8000);
                return true;
            }
            // 下载 APK 安装包。window.open(url, '_system') 在 Capacitor WebView 下必然
            // 静默失败（BridgeWebChromeClient 未实现 onCreateWindow + 未开启
            // setSupportMultipleWindows，window.open 返回 null 且无跳转）。
            // 故优先走原生下载桥（DownloadManager，通知栏可见进度），
            // 无桥时用 <a> 导航触发 Bridge.launchIntent 打开系统浏览器；
            // 切勿加 download 属性，否则会绕过 shouldOverrideUrlLoading。
            function _openApk(_upd) {
                var _u = _upd || window._appUpdate;
                var _fullUrl = _getFullApkUrl(_upd);
                var _vn = (_u && _u.versionName) ? _u.versionName : (window.CURRENT_APP_VER || '');
                // 文件名保持纯 ASCII（DownloadManager 对非 ASCII subPath 的
                // percent-encode 行为跨 ROM 不一致，且失败静默不可观测）
                var _fname = 'breezeradio' + (_vn ? '-' + _vn : '') + '.apk';
                if (window.RadioPlayer && typeof window.RadioPlayer.download === 'function') {
                    try {
                        window.RadioPlayer.download(_fullUrl, _fname);
                        return;
                    } catch (e) { /* 桥调用异常 → 降级外部浏览器 */ }
                }
                var _a = document.createElement('a');
                _a.href = _fullUrl;
                _a.rel = 'noopener';
                _a.style.display = 'none';
                document.body.appendChild(_a);
                _a.click();
                setTimeout(function() { if (_a.parentNode) _a.parentNode.removeChild(_a); }, 0);
            }

            // ===== 卡内"更新方式选择"按钮（App 内检测到新版 APK 时渲染） =====
            function _hideChoices() {
                var _c = document.getElementById('mineUpdateChoices');
                if (_c) { _c.style.display = 'none'; _c.innerHTML = ''; }
            }
            // 组装单个选项行并绑定点击（不传播到整行 onclick，避免重复触发）
            function _mkChoice(_emoji, _title, _desc, _color, _fn) {
                var _r = document.createElement('div');
                _r.style.cssText = 'display:flex;align-items:center;gap:10px;padding:9px 12px;margin-top:8px;'
                    + 'border-radius:10px;cursor:pointer;border:1px solid ' + _color + '55;background:' + _color + '14;';
                var _e = document.createElement('span');
                _e.textContent = _emoji;
                _e.style.fontSize = '16px';
                var _m = document.createElement('div');
                _m.style.cssText = 'flex:1;min-width:0;';
                var _t = document.createElement('div');
                _t.textContent = _title;
                _t.style.cssText = 'font-size:13px;font-weight:600;color:' + _color + ';line-height:1.3;';
                var _d = document.createElement('div');
                _d.textContent = _desc;
                _d.style.cssText = 'font-size:11px;color:var(--gray-500);margin-top:2px;line-height:1.35;';
                _m.appendChild(_t);
                _m.appendChild(_d);
                var _ar = document.createElement('span');
                _ar.textContent = '\u203A';
                _ar.style.cssText = 'color:' + _color + ';font-size:18px;flex-shrink:0;font-weight:700;';
                _r.appendChild(_e);
                _r.appendChild(_m);
                _r.appendChild(_ar);
                _r.onclick = function(ev) {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    if (_fn) _fn();
                };
                return _r;
            }
            // 用户点选"热更新"：清残留标记 → 发下载；若已下载中或热更不可用则引导 APK
            function _pickHot(_data) {
                var _code = parseInt(_data.versionCode, 10) || 0;
                if (window._brHotTriggered && window._brHotTriggered(_code) && !_markStale()) {
                    if (descEl) descEl.textContent = (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                    _hideChoices(); // 下载已在进行中（如设置面板刚触发过）→ 收起选择按钮，进度条接管
                    return;
                }
                if (window._brClearHotMark) window._brClearHotMark();
                if (_startHotFlow(_data)) {
                    if (window._brMarkHot) window._brMarkHot(_code);
                    _hideChoices(); // 下载中隐藏选项，进度条接管
                } else {
                    _hideChoices();
                    _doApkChoose(_data);
                }
            }
            // 用户点选"下载新 APK"：隐藏选项 → 系统浏览器下载完整安装包
            function _doApkChoose(_data) {
                _hideChoices();
                if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                if (descEl) descEl.textContent = (_t('mineUpdateDownloading') || '正在下载 v{0}...').replace('{0}', _data.versionName);
                _openApk(_data);
            }
            /**
             * 卡内渲染更新方式选择：
             * - 服务器确有新版 APK（needApk）→ 必显示「下载新 APK」；
             *   若本地 JS 同时可热更（needHot）→ 追加「热更新」第二选项，用户按需选择
             * - 仅 JS 热更（needHot 且无新版 APK）→ 不渲染（沿用自动热更，不打扰用户）
             */
            function _renderChoices(_data, _updInfo) {
                if (_isWebGuest) return; // 网页端整卡即下载 APK，不出选项
                var _c = document.getElementById('mineUpdateChoices');
                if (!_c || !_data) return;
                if (!_updInfo) {
                    _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_data) : null;
                }
                var _ver = _data.versionName || '';
                var _needApk = !!(_updInfo && _updInfo.needApk);
                // 热更作为第二选项：仅当同时需要装新版 APK、且本地 JS 落后可热更时才出现
                var _needHot = _needApk && !!(_updInfo && _updInfo.needHot) && _bridgeOk() && !!_data.zipUrl;
                _c.innerHTML = '';
                if (_needApk) {
                    _c.appendChild(_mkChoice('\uD83D\uDCF2',
                        (_t('mineUpdateOptionApk') || '下载新 APK') + (_ver ? ' v' + _ver : ''),
                        _t('mineUpdateOptionApkDesc') || '完整安装包（含原生更新），下载后安装',
                        '#22c55e',
                        function() { _doApkChoose(_data); }));
                }
                if (_needHot) {
                    _c.appendChild(_mkChoice('\uD83D\uDD25',
                        (_t('mineUpdateOptionHot') || '热更新（免安装）') + (_ver ? ' v' + _ver : ''),
                        _t('mineUpdateOptionHotDesc') || '下载新版前端资源，完成后自动重启生效',
                        '#f59e0b',
                        function() { _pickHot(_data); }));
                }
                _c.style.display = (_needApk || _needHot) ? 'block' : 'none';
            }
            /**
             * "已是最新"时的常驻兜底入口：重新下载安装包（覆盖安装）。
             * 背景：APK 已是最新版时 needApk/needHot 均为 false，此前直接 _hideChoices()，
             * 导致「下载 APK」入口整卡消失——用户换机重装、误删安装包后无法自助获取安装包，
             * 且看起来像"下载功能坏了"。此处改为常驻一项，使入口永不消失。
             * 元信息比已装 APK 旧（陈旧清单）时不用它，避免展示/下载到更老的包。
             */
            function _renderReDownload(_data) {
                if (_isWebGuest) return; // 网页端整卡即下载入口，无需选项
                var _c = document.getElementById('mineUpdateChoices');
                if (!_c) return;
                var _code = (_data && _data.versionCode) ? (parseInt(_data.versionCode, 10) || 0) : 0;
                var _native = (typeof window.getNativeAppVersionCode === 'function') ? window.getNativeAppVersionCode() : 0;
                var _safe = (_code && _native && _code >= _native) ? _data : null;
                var _vn = _safe ? String(_safe.versionName || '') : String(window.CURRENT_APP_VER || '');
                _c.innerHTML = '';
                _c.appendChild(_mkChoice('\uD83D\uDCF2',
                    (_t('mineUpdateReDownload') || '重新下载安装包') + (_vn ? ' v' + _vn : ''),
                    _t('mineUpdateReDownloadDesc') || '当前已是最新，可重新下载覆盖安装',
                    '#64748b',
                    function() { _openApk(_safe); }));
                _c.style.display = 'block';
            }

            // 网页访客：本卡从启动起即呈现「下载安卓 App」引导（静默预取最新版本号）
            if (_isWebGuest) {
                _renderWebGuestView();
                _guestFetchMeta().then(function(_d) {
                    if (_d) _renderWebGuestView();
                });
            } else if (window._appUpdate && statusEl) {
                // 切页回来后恢复更新状态（并补一次自动热更）
                var _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(window._appUpdate) : null;
                var _needApk = !!(_updInfo && _updInfo.needApk);
                var _needHot = !!(_updInfo && _updInfo.needHot);
                // 无可用更新时状态应显示"已是最新"，不能一律显示"新版本 vX"（会与副文案自相矛盾）
                statusEl.textContent = (_needApk || _needHot)
                    ? (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', window._appUpdate.versionName)
                    : (_t('mineUpdateLatest') || '已是最新版本');
                statusEl.style.color = '#22c55e';
                if (descEl) {
                    if (_needApk) {
                        // 用户此前已选热更且仍在下载中 → 保持进度提示，不重复渲染选项
                        var _hotBusy = !!(window._brHotTriggered && window._brHotTriggered(window._appUpdate.versionCode)) && !_markStale();
                        if (_hotBusy) {
                            // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                            var _doneCode = parseInt(window._appUpdate.versionCode, 10) || 0;
                            descEl.textContent = _hotDonePending(_doneCode)
                                ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                                : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                            _hideChoices();
                        } else {
                            // 服务器确有新版 APK → 卡内给出「下载新 APK / 热更新」选择
                            descEl.textContent = (_t('mineUpdateNeedChoose') || '发现新版 v{0}，请选择更新方式').replace('{0}', window._appUpdate.versionName);
                            _renderChoices(window._appUpdate, _updInfo);
                        }
                    } else if (_needHot) {
                        descEl.textContent = (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                    } else {
                        descEl.textContent = (_t('mineInstallClick') || '点击检查新版本');
                        _renderReDownload(window._appUpdate);
                    }
                }
                // 仅 JS 热更（无新版 APK）→ 自动下载（切页回来可补触发；幂等防重复）
                if (_needHot && !_needApk && window._brAutoHotUpdate) {
                    window._brAutoHotUpdate();
                }
            }

            // 检查结果分流：APK 有新版 → 只引导下载新版 APK（不热更）；仅 JS 热更 → 自动热更
            function _applyUpdate(_data) {
                var _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_data) : null;
                if (!_updInfo) {
                    checking = false;
                    if (statusEl) { statusEl.textContent = _t('mineUpdateLatest') || '已是最新版本'; statusEl.style.color = '#22c55e'; }
                    if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                    _renderReDownload(_data);
                    return;
                }
                if (_updInfo.needApk) {
                    // 服务器确有新版 APK：不再自动打开下载，改为在卡内渲染
                    // 「下载新 APK / 热更新」选项由用户按需选择（热更可用时才显示第二项）
                    checking = false;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                    // 用户此前已选热更且仍在下载中 → 保持进度提示，不重复渲染选项
                    var _hotBusy = !!(window._brHotTriggered && window._brHotTriggered(_data.versionCode)) && !_markStale();
                    if (_hotBusy) {
                        // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                        if (descEl) descEl.textContent = _hotDonePending(parseInt(_data.versionCode, 10) || 0)
                            ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                            : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                        _hideChoices();
                        return;
                    }
                    if (descEl) descEl.textContent = (_t('mineUpdateNeedChoose') || '发现新版 v{0}，请选择更新方式').replace('{0}', _data.versionName);
                    _renderChoices(_data, _updInfo);
                    return;
                }
                if (_updInfo.needHot) {
                    // 纯 JS 热更（无新版 APK）：沿用自动热更，隐藏可能残留的选项按钮
                    _hideChoices();
                    // 已自动触发过：90s 内视为下载中 → 提示等待；超时无果视为失败残留标记 → 清标重试
                    // （此前失败残留标记会令此处永远提示"下载中"，点击无反应 = 更新死锁）
                    var _wasTriggered = !!(window._brHotTriggered && window._brHotTriggered(_data.versionCode));
                    if (_wasTriggered && !_markStale()) {
                        checking = false;
                        if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                        // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                        if (descEl) descEl.textContent = _hotDonePending(parseInt(_data.versionCode, 10) || 0)
                            ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                            : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                        return;
                    }
                    if (_wasTriggered) {
                        if (window._brClearHotMark) window._brClearHotMark(); // 陈旧失败标记 → 放行重试
                    }
                    if (_startHotFlow(_data)) {
                        if (window._brMarkHot) window._brMarkHot(_data.versionCode);
                        return; // _startHotFlow 已置状态并锁定 8 秒防重复触发
                    }
                    // 热更不可用（无桥/无 zip）→ 降级下载 APK
                    checking = false;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                    if (descEl) descEl.textContent = (_t('mineInstallNewVer') || '📲 安装新版本 v{0}').replace('{0}', _data.versionName);
                    _openApk();
                    return;
                }
                // 无可用更新 → 保留常驻「重新下载安装包」入口（入口不因无更新而消失）
                checking = false;
                if (statusEl) { statusEl.textContent = _t('mineUpdateLatest') || '已是最新版本'; statusEl.style.color = '#22c55e'; }
                if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                _renderReDownload(_data);
            }

            row.onclick = function() {
                // 网页访客：整行 = 下载安卓 App（不走 App 内检查/热更流程）
                if (_isWebGuest) { _webGuestDownload(); return; }
                if (checking) return;
                // 已有更新信息 → 直接分流处理（无需重新拉取）
                if (window._appUpdate) { _applyUpdate(window._appUpdate); return; }
                checking = true;
                if (statusEl) { statusEl.textContent = _t('mineUpdateChecking') || '正在检查...'; statusEl.style.color = '#f0764f'; }
                if (descEl) descEl.style.opacity = '0.5';

                if (typeof window.checkForAppUpdate === 'function') {
                    window.checkForAppUpdate().then(function(result) {
                        if (result.error) {
                            checking = false;
                            _hideChoices();
                            if (descEl) descEl.style.opacity = '';
                            if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                            return;
                        }
                        if (result.hasUpdate) {
                            window._appUpdate = result.data;
                            _applyUpdate(result.data);
                            return;
                        }
                        checking = false;
                        if (statusEl) { statusEl.textContent = _t('mineUpdateLatest') || '已是最新版本'; statusEl.style.color = '#22c55e'; }
                        if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                        _renderReDownload(result.data);
                    }).catch(function() {
                        checking = false;
                        _hideChoices();
                        if (descEl) descEl.style.opacity = '';
                        if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                    });
                } else {
                    checking = false;
                    _hideChoices();
                    if (descEl) descEl.style.opacity = '';
                    if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                }
            };

            // ====== 热更下载进度反馈（原生 UpdateManager 经桥回调，mine 卡 + 设置面板同步） ======
            function _fmtKB(kb) {
                if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
                return Math.max(0, kb) + ' KB';
            }
            function _setMineHotBar(pct, visible) {
                var wrap = document.getElementById('mineHotBarWrap');
                if (!wrap) return;
                wrap.style.display = visible ? 'flex' : 'none';
                if (!visible) return;
                var fill = document.getElementById('mineHotBarFill');
                var pctEl = document.getElementById('mineHotPct');
                var p = Math.max(0, Math.min(100, pct));
                if (fill) fill.style.width = p + '%';
                if (pctEl) pctEl.textContent = p + '%';
            }
            // 设置面板若打开，同步更新其下载/检查行
            function _syncSettingsDl(text) {
                var el = document.getElementById('settingsDownloadApkDesc');
                if (el) el.textContent = text;
            }
            window._onHotUpdateProgress = function(pct, loadedKB, totalKB) {
                var _ver = (window._appUpdate && window._appUpdate.versionName) ? ('v' + window._appUpdate.versionName + ' ') : '';
                var _pctNum = (typeof pct === 'number' && pct >= 0) ? pct : -1;
                var _suffix = totalKB > 0
                    ? ((_pctNum >= 0 ? _pctNum + '%' : '') + ' (' + _fmtKB(loadedKB) + '/' + _fmtKB(totalKB) + ')').trim()
                    : (_pctNum >= 0 ? _pctNum + '%' : _fmtKB(loadedKB));
                var _txt = (_t('settingsHotDlProgress') || '⬇ 热更下载中 {0}').replace('{0}', _ver + _suffix).trim();
                if (descEl) { descEl.textContent = _txt; descEl.style.opacity = ''; }
                if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
                _setMineHotBar(_pctNum >= 0 ? _pctNum : 0, true);
                _syncSettingsDl(_txt);
            };
            window._onHotUpdateState = function(state) {
                if (state === 'unzip') {
                    var _u = (_t('settingsHotDlUnzip') || '📦 解压中，请稍候...');
                    if (descEl) descEl.textContent = _u;
                    _setMineHotBar(100, true);
                    _syncSettingsDl(_u);
                } else if (state === 'done') {
                    var _done = (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效');
                    if (window._brHotRetryReset) window._brHotRetryReset(); // 成功即重置自动补发计数
                    try { localStorage.setItem('_autoHotDoneTs', String(Date.now())); } catch (e) {}
                    if (descEl) descEl.textContent = _done;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', window._appUpdate ? window._appUpdate.versionName : ''); statusEl.style.color = '#22c55e'; }
                    _setMineHotBar(100, false);
                    _hideChoices(); // 下载完成重启即生效，不再需要选择按钮
                    _syncSettingsDl(_done);
                    var _chip = document.getElementById('settingsCheckUpdateStatus');
                    if (_chip) { _chip.textContent = _done; _chip.style.color = '#22c55e'; }
                } else if (state === 'error') {
                    var _err = (_t('settingsHotDlError') || '下载失败，点此重试');
                    if (descEl) { descEl.textContent = _err; descEl.style.opacity = ''; }
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateFailed') || '检查失败'); statusEl.style.color = '#ef4444'; }
                    _setMineHotBar(0, false);
                    _syncSettingsDl(_err);
                    // 清除幂等标记：失败后允许自动/手动重试（否则残留标记 → 更新永久死锁）
                    if (window._brClearHotMark) window._brClearHotMark();
                    checking = false; // 解锁，允许用户立即重试
                    var _chip = document.getElementById('settingsCheckUpdateStatus');
                    if (_chip) { _chip.textContent = (_t('settingsCheckUpdateError') || '检查失败'); _chip.style.color = '#ef4444'; }
                    var _cd = document.getElementById('settingsCheckUpdateDesc');
                    if (_cd) _cd.style.opacity = '';
                    // 60s 后自动补发一次（弱网自愈；有计数上限，超过后交回用户手动重试）
                    if (window._brScheduleHotRetry) window._brScheduleHotRetry();
                    // 若服务器同时提供新版 APK，失败后恢复选项供用户改选「下载新 APK」
                    if (window._appUpdate && !_isWebGuest) _renderChoices(window._appUpdate);
                }
            };
        })();

        // ======== 8. 加载统计信息（本地收藏数 + 收听总时长） ========
        (function() {
            function _loadStats() {
                // 本地收藏数
                var localCount = 0;
                try {
                    var favStr = localStorage.getItem('radioFavorites');
                    if (favStr) {
                        var favArr = JSON.parse(favStr);
                        localCount = Array.isArray(favArr) ? favArr.length : 0;
                    }
                } catch(e) {}

                // 标题后显示本地统计
                var syncTitle = document.getElementById('mineSyncTitle');
                if (syncTitle) {
                    var oldSpan = document.getElementById('mineSyncStats');
                    if (oldSpan) oldSpan.remove();
                    var span = document.createElement('span');
                    span.id = 'mineSyncStats';
                    span.style.cssText = 'font-size:11px;color:var(--gray-400);margin-left:4px;font-weight:400;';
                    span.textContent = '本地: ' + localCount + '台';
                    syncTitle.parentNode.insertBefore(span, syncTitle.nextSibling);
                }

                // 云端统计（带5分钟缓存）
                var cacheKey = 'brStatsCache';
                var cached = null;
                try {
                    var c = localStorage.getItem(cacheKey);
                    if (c) {
                        var parsed = JSON.parse(c);
                        if (parsed && parsed._ts && Date.now() - parsed._ts < 300000) {
                            cached = parsed.data;
                        }
                    }
                } catch(e) {}
                // 如果已登录但缓存是未登录时的数据，清除缓存
                var token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : '';
                if (token && cached && cached.found === false) {
                    try { localStorage.removeItem(cacheKey); } catch(e) {}
                    cached = null;
                }
                if (cached) {
                    _updateStatsUI(cached, localCount);
                    return;
                }

                if (!token) {
                    _updateStatsUI(null, localCount);
                    return;
                }
                // 走 authGetV2：token 过期返回 401 时由 _handleAuthError 清除 token 并重新登录，
                // catch 后回退到本地累计时长，避免误显示空
                window.authGetV2('/me/stats').then(function(resp) {
                    if (resp && resp.found && resp.data) {
                        try {
                            localStorage.setItem(cacheKey, JSON.stringify({ _ts: Date.now(), data: resp.data }));
                        } catch(e) {}
                        _updateStatsUI(resp.data, localCount);
                    } else {
                        _updateStatsUI(null, localCount);
                    }
                }).catch(function() {
                    _updateStatsUI(null, localCount);
                });
            }

            function _updateStatsUI(data, localCount) {
                // 同步收藏夹：云端数
                var syncTitle = document.getElementById('mineSyncTitle');
                if (syncTitle) {
                    var span = document.getElementById('mineSyncStats') || (function() {
                        var s = document.createElement('span');
                        s.id = 'mineSyncStats';
                        s.style.cssText = 'font-size:12px;color:var(--gray-600);margin-left:4px;font-weight:400;';
                        syncTitle.parentNode.insertBefore(s, syncTitle.nextSibling);
                        return s;
                    })();
                    var cloudStr = (data && data.current_favorites_count != null) ? data.current_favorites_count : '--';
                    span.textContent = '📱' + localCount + ' ☁️' + cloudStr;
                }

                // 收听历史：总时长（标题行右端）
                var statsSpan = document.getElementById('mineListeningStats');
                if (!statsSpan) {
                    var syncStats = document.getElementById('mineSyncStats');
                    if (syncStats) {
                        statsSpan = document.createElement('span');
                        statsSpan.id = 'mineListeningStats';
                        statsSpan.style.cssText = 'font-size:12px;color:var(--gray-600);margin-left:8px;font-weight:400;';
                        syncStats.parentNode.insertBefore(statsSpan, syncStats.nextSibling);
                    }
                }

                _updateListenStatsSpan(statsSpan, data);
            }

            _loadStats();
        })();
    };

    /**
     * 同步收藏夹（我的页面）
     */
    window.mineSyncFavorites = function() {
        var _t = window.t || function(k) { return k; };
        var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
        var statusEl = document.getElementById('mineSyncStatus');
        if (!loggedIn) {
            if (statusEl) statusEl.textContent = _t('mineSyncLoginFirst') || '请先登录';
            return;
        }
        if (typeof window.syncFavorites !== 'function') {
            if (statusEl) statusEl.textContent = _t('mineSyncUnavailable') || '同步功能暂不可用';
            return;
        }
        var syncModeKey = 'brSyncMode';
        var mode = 'both';
        try { var m = localStorage.getItem(syncModeKey); if (m) mode = m; } catch(e) {}
        if (statusEl) statusEl.textContent = _t('mineSyncInProgress') || '同步中...';
        window.syncFavorites(mode).then(function(result) {
            var parts = [];
            if (result.uploaded > 0) parts.push((_t('mineSyncUploaded') || '上传 {0} 个').replace('{0}', result.uploaded));
            if (result.merged > 0) parts.push((_t('mineSyncMerged') || '合并 {0} 个').replace('{0}', result.merged));
            if (result.downloaded > 0 && result.merged === 0) parts.push(_t('mineSyncUpToDate') || '已是最新');
            if (parts.length === 0) parts.push(_t('mineSyncUpToDate') || '已是最新');
            if (statusEl) statusEl.textContent = parts.join('、');
        }).catch(function(err) {
            console.error('[sync] 同步收藏失败:', err);
            if (statusEl) statusEl.textContent = _t('mineSyncFailed') || '同步失败';
        });
    };

    /**
     * 格式化日期辅助函数
     */
    function _formatDate(ts) {
        if (!ts) return '未知';
        var d = new Date(ts);
        if (isNaN(d.getTime())) return '未知';
        return d.getFullYear() + '/' + (d.getMonth()+1) + '/' + d.getDate();
    }

    /**
     * HTML 转义辅助
     */
    function _escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }

    /**
     * 序列化电台对象为 data-station 属性值（内嵌完整 JSON，播放/收藏路径同源，杜绝瘦对象）。
     * 只转义 & " < > —— 浏览器解析 HTML 属性时会自动解码实体，getAttribute 拿回原始 JSON。
     */
    function _stationDataAttr(st) {
        if (!st) return '';
        try {
            return JSON.stringify(st)
                .replace(/&/g, '&amp;')
                .replace(/"/g, '&quot;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
        } catch (e) { return ''; }
    }

    /** 从卡片内嵌的 data-station JSON 还原完整电台对象；无/损坏返回 null */
    function _stationFromDataAttr(item) {
        if (!item || !item.getAttribute) return null;
        var raw = item.getAttribute('data-station');
        if (!raw) return null;
        try {
            var st = JSON.parse(raw);
            return (st && typeof st === 'object' && (st.url || st.url_resolved)) ? st : null;
        } catch (e) { return null; }
    }
    window._stationDataAttr = _stationDataAttr;
    window._stationFromDataAttr = _stationFromDataAttr;
    window._buildStationCard = _buildStationCard;
    window._renderFavoritesPage = _renderFavoritesPage;

    // ============ 帮助指南 ============
    window.showHelpGuide = function() {
        // 如果已有弹窗，移除重建（确保语言最新）
        var existing = document.getElementById('helpGuideOverlay');
        if (existing) { existing.remove(); }

        var _t = window.t || function(k) { return k; };
        var overlay = document.createElement('div');
        overlay.id = 'helpGuideOverlay';
        overlay.className = 'help-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;';
        overlay.onclick = function(e) { if (e.target === overlay) overlay.style.display = 'none'; };
        var box = document.createElement('div');
        box.style.cssText = 'background:var(--gray-100);border-radius:12px;width:88%;max-width:520px;max-height:85vh;overflow-y:auto;padding:20px 24px;position:relative;';
        // 左右边缘滑动关闭（附着在 box 上，检测触摸起始位置在边缘）
        (function() {
            var startX = 0, startY = 0, scrollTop = 0;
            box.addEventListener('touchstart', function(e) {
                startX = e.touches[0].clientX;
                startY = e.touches[0].clientY;
                scrollTop = box.scrollTop;
            }, {passive: true});
            box.addEventListener('touchend', function(e) {
                var dx = e.changedTouches[0].clientX - startX;
                var dy = e.changedTouches[0].clientY - startY;
                // 仅在触摸起点在边缘 50px 内且横向滑动为主时触发
                if (startX < 50 || startX > window.innerWidth - 50) {
                    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                        overlay.style.display = 'none';
                    }
                }
            }, {passive: true});
        })();
        var close = document.createElement('button');
        close.textContent = '✕';
        close.style.cssText = 'position:sticky;top:0;float:right;border:none;background:none;font-size:20px;cursor:pointer;color:var(--gray-500);';
        close.onclick = function() { overlay.style.display = 'none'; };
        var content = document.createElement('div');
        content.style.cssText = 'font-size:14px;line-height:1.7;color:var(--gray-700);';
        // 使用 i18n 翻译构建内容
        function q(n) { return '<b>' + (_t('helpQ' + n) || 'Q' + n) + '</b><br>' + (_t('helpA' + n) || ''); }
        content.innerHTML = '<h2 style="margin-top:0;font-size:18px;color:var(--gray-700);">' + (_t('helpGuideTitle') || '使用指南') + '</h2>'
            + '<p style="font-size:13px;color:var(--gray-600);margin-bottom:16px;">' + (_t('helpGuideSubtitle') || '全球电台聚合收听工具，完全免费无广告') + '</p>'
            + '<hr style="border:none;border-top:1px solid var(--gray-300);">'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec1') || '一、基础操作') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(1) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(2) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(3) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec2') || '二、电台播放') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(4) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(5) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(6) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(7) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(8) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec3') || '三、收藏管理') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(9) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(10) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec4') || '四、录音与文件') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(11) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(12) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(13) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(14) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec5') || '五、推荐与历史') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(15) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(16) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(17) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec6') || '六、界面操作') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(18) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(19) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(20) + '</p>'
            + '<h3 style="color:var(--gray-700);">' + (_t('helpSec7') || '七、设置') + '</h3>'
            + '<p style="color:var(--gray-700);">' + q(21) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(22) + '</p>'
            + '<p style="color:var(--gray-700);">' + q(23) + '</p>'
            + '<p style="font-size:11px;color:var(--gray-500);text-align:center;margin-top:20px;">' + (_t('helpUpdated') || '更新日期：2026-07-17') + '</p>';
        box.appendChild(close);
        box.appendChild(content);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
    };

    // ============ 暗色模式设置 ============

    var DARK_MODE_KEY = 'brDarkModePreference'; // system | light | dark
    var COLOR_THEME_KEY = 'brColorTheme'; // default | tianbi | zhusha | zhuqing | qiuxiang | xuance

    // 各主题配色映射（primary, primaryDark, primaryLight, primaryLightest）
    var COLOR_THEMES = {
        default:  { primary: '#d5432f', primaryDark: '#a02e1f', primaryLight: '#e8897a', primaryLightest: '#f5cbc3', rgb: '213,67,47' },
        tianbi:   { primary: '#7cb9a8', primaryDark: '#4a8776', primaryLight: '#aeebda', primaryLightest: '#ccfff8', rgb: '124,185,168' },
        zhusha:   { primary: '#c23a2b', primaryDark: '#900800', primaryLight: '#f46c5d', primaryLightest: '#ff8a7b', rgb: '194,58,43' },
        zhuqing:  { primary: '#5b8c72', primaryDark: '#295a40', primaryLight: '#8dbea4', primaryLightest: '#abdcc2', rgb: '91,140,114' },
        qiuxiang: { primary: '#b8860b', primaryDark: '#865400', primaryLight: '#eab83d', primaryLightest: '#ffd65b', rgb: '184,134,11' },
        xuance:   { primary: '#1a1a2e', primaryDark: '#000000', primaryLight: '#4c4c60', primaryLightest: '#6a6a7e', rgb: '26,26,46' },
        trust:    { primary: '#2563eb', primaryDark: '#1d4ed8', primaryLight: '#60a5fa', primaryLightest: '#dbeafe', rgb: '37,99,235' },
        klein:    { primary: '#002FA7', primaryDark: '#001a5c', primaryLight: '#3366cc', primaryLightest: '#b3ccff', rgb: '0,47,167' },
        electric: { primary: '#0ea5e9', primaryDark: '#0369a1', primaryLight: '#7dd3fc', primaryLightest: '#e0f2fe', rgb: '14,165,233' },
        royal:    { primary: '#2563eb', primaryDark: '#1e3a8a', primaryLight: '#93c5fd', primaryLightest: '#dbeafe', rgb: '37,99,235' },
    };

    window.getColorTheme = function() {
        return localStorage.getItem(COLOR_THEME_KEY) || 'default';
    };

    window.setColorTheme = function(theme) {
        if (!COLOR_THEMES[theme]) return;
        localStorage.setItem(COLOR_THEME_KEY, theme);
        _applyColorTheme();
        _updateColorThemeButtons(theme);
    };

    function _applyColorTheme() {
        var theme = window.getColorTheme();
        var c = COLOR_THEMES[theme] || COLOR_THEMES['default'];
        var root = document.documentElement;
        root.style.setProperty('--primary', c.primary);
        root.style.setProperty('--primary-dark', c.primaryDark);
        root.style.setProperty('--primary-light', c.primaryLight);
        root.style.setProperty('--primary-lightest', c.primaryLightest);
        root.style.setProperty('--primary-rgb', c.rgb);
        // 动态切换 meta theme-color
        var metaTheme = document.getElementById('metaThemeColor');
        if (metaTheme) {
            metaTheme.setAttribute('content', c.primary);
        }
        // 更新 playing 状态的 accent 色（硬编码的 rgba 也需要跟着变）
        var playingGrads = document.querySelectorAll('.station-item.playing, .station-list.card-view .station-item.playing');
        for (var i = 0; i < playingGrads.length; i++) {
            playingGrads[i].style.background = 'linear-gradient(135deg, rgba(' + c.rgb + ',0.08), rgba(' + c.rgb + ',0.03))';
            playingGrads[i].style.borderColor = c.primary;
            playingGrads[i].style.boxShadow = '0 2px 8px rgba(' + c.rgb + ',0.15)';
        }
    }

    function _updateColorThemeButtons(theme) {
        var items = document.querySelectorAll('.color-theme-item');
        for (var i = 0; i < items.length; i++) {
            items[i].classList.toggle('selected', items[i].getAttribute('data-theme') === theme);
        }
    }

    window.getDarkModePreference = function() {
        return localStorage.getItem(DARK_MODE_KEY) || 'system';
    };

    window.setDarkModePreference = function(mode) {
        localStorage.setItem(DARK_MODE_KEY, mode);
        _applyDarkMode();
        _updateThemeButtons(mode);
    };

    function _applyDarkMode() {
        var mode = window.getDarkModePreference();
        var isDark = false;
        if (mode === 'dark') {
            isDark = true;
        } else if (mode === 'light') {
            isDark = false;
        } else {
            // system: 跟随系统
            isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        }

        if (isDark) {
            document.documentElement.classList.add('br-dark-mode');
            document.documentElement.classList.remove('br-light-mode');
        } else {
            document.documentElement.classList.add('br-light-mode');
            document.documentElement.classList.remove('br-dark-mode');
        }
        // 动态切换 theme-color（浏览器顶部状态栏/地址栏颜色）
        var metaTheme = document.getElementById('metaThemeColor');
        if (metaTheme) {
            var ct = window.getColorTheme();
            var tc = COLOR_THEMES[ct] || COLOR_THEMES['default'];
            metaTheme.setAttribute('content', isDark ? '#171717' : tc.primary);
        }
        _updateThemeButtons(mode);
        // 强制横排（绕过SW CSS缓存）
        var opts = document.getElementById('mineThemeOptions');
        if (opts && opts.style.flexDirection !== 'row') {
            opts.style.flexDirection = 'row';
        }
        // 应用颜色主题
        _applyColorTheme();
    }

    function _updateThemeButtons(mode) {
        var radios = document.querySelectorAll('input[name="themeMode"]');
        for (var i = 0; i < radios.length; i++) {
            radios[i].checked = (radios[i].value === mode);
        }
    }

    // 监听系统主题变化
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function() {
        if (window.getDarkModePreference() === 'system') {
            _applyDarkMode();
        }
    });

    // 页面加载时初始化
    (function() {
        _applyDarkMode();
        _applyColorTheme();
        _updateColorThemeButtons(window.getColorTheme());
        // 强制配色方案选项横排（绕过SW缓存）
        var opts = document.getElementById('mineThemeOptions');
        if (opts) opts.style.flexDirection = 'row';
    })();

    // ============ 长按电台卡片 → 切换收藏 ============
    const LP_THRESHOLD = 500; // ms
    let _lpState = { item: null, time: 0 };

    document.addEventListener('touchstart', function(e) {
        // 排除星标按钮、缓存按钮、分组拖动按钮等已有独立事件处理的区域
        if (e.target.closest('.fav-btn, .favorite-btn, .cache-btn, .download-btn, .star-icon, .fav-drag-handle')) {
            _lpState.item = null;
            return;
        }
        var item = e.target.closest('.station-item, .station-card, .recommend-card, .ranking-card, .category-card, .category-all-item, .search-result-item');
        if (!item) { _lpState.item = null; return; }
        _lpState.item = item;
        _lpState.time = Date.now();
    }, { passive: true });

    document.addEventListener('touchmove', function() {
        _lpState.item = null;
    }, { passive: true });

    document.addEventListener('touchend', function(e) {
        var item = _lpState.item;
        if (!item) return;
        var elapsed = Date.now() - _lpState.time;
        _lpState.item = null;

        if (elapsed >= LP_THRESHOLD) {
            _lpSkipClick = 1;
            setTimeout(function() { _lpSkipClick = 0; }, 500);

            var id = item.id || '';
            var match = id.match(/-(\d+)$/);

            // 方案A：有 id → 直接调用对应 toggle 函数
            if (match) {
                var idx = parseInt(match[1]);
                if (id.startsWith('station-item-rec-') && typeof window.toggleRecommendFavorite === 'function') {
                    window.toggleRecommendFavorite(idx);
                } else if (id.startsWith('station-item-rank-') && typeof window.toggleRankingFavorite === 'function') {
                    window.toggleRankingFavorite(idx);
                } else if (id.startsWith('station-item-fav-')) {
                    // 收藏页（全部电台）长按 = 取消收藏：移除后整页重绘，使该台从「全部电台」与所有分组中消失。
                    var _furl = item.getAttribute('data-url');
                    var _fstation = (typeof _stationFromDataAttr === 'function') ? _stationFromDataAttr(item) : null;
                    if (!_fstation && _furl && Array.isArray(favorites)) {
                        for (var _fi = 0; _fi < favorites.length; _fi++) {
                            var _fs = favorites[_fi];
                            if (_fs && (_fs.url_resolved === _furl || _fs.url === _furl)) { _fstation = _fs; break; }
                        }
                    }
                    if (_fstation && typeof window._toggleStationFavorite === 'function') {
                        window._toggleStationFavorite(_fstation, null);
                        // 取消收藏后整页重绘：_pruneOrphans 会把该台从所有分组清除，分组卡片随之消失。
                        var _ph = document.getElementById('pageHome');
                        if (_ph && typeof window._renderFavoritesPage === 'function') window._renderFavoritesPage(_ph);
                    }
                    e.preventDefault();
                    return;
                } else if (typeof window.toggleFavorite === 'function') {
                    window.toggleFavorite(idx);
                }
                e.preventDefault();
                return;
            }

            // 方案B：无 id（recommend-card / station-card 等）→ data-url 查找 station
            var url = item.getAttribute('data-url');
            if (!url || typeof window._toggleStationFavorite !== 'function') return;

            var station = null;
            var matchUrl = function(s) {
                return s && (s.url === url || s.url_resolved === url);
            };
            // 与播放路径同源：卡片渲染时已内嵌完整 data-station JSON，优先还原。
            // 搜索/分类/磁贴等不在本地 stations(240) 内的电台，数组查找必然落空，
            // 之前会走 data-* 属性兜底构造出 7 字段瘦对象收藏，导致收藏卡缺 favicon/语言/延迟等。
            station = (typeof _stationFromDataAttr === 'function') ? _stationFromDataAttr(item) : null;
            // 无内嵌 JSON（老页面）时，依次在 stations / 搜索结果 / _recommendData / _rankingData / favorites 中查找完整对象
            if (!station) {
                var _srcs = [];
                if (Array.isArray(window.stations)) _srcs.push(window.stations);
                if (typeof _searchPageResults !== 'undefined' && Array.isArray(_searchPageResults)) _srcs.push(_searchPageResults);
                if (Array.isArray(window._recommendData)) _srcs.push(window._recommendData);
                if (Array.isArray(window._rankingData)) _srcs.push(window._rankingData);
                if (Array.isArray(favorites)) _srcs.push(favorites);
                for (var _si2 = 0; _si2 < _srcs.length && !station; _si2++) {
                    var _arr = _srcs[_si2];
                    for (var si = 0; si < _arr.length; si++) {
                        if (matchUrl(_arr[si])) { station = _arr[si]; break; }
                    }
                }
            }
            // 最后的兜底：仅老版本/无内嵌 JSON 时从元素属性构造 station
            if (!station) {
                var nameEl = item.querySelector('.station-card-name, .recommend-card-name, .category-card-name, .category-all-name, .search-result-name');
                var name = nameEl ? nameEl.textContent : '';
                var stationId = item.getAttribute('data-station-id') || '';
                var favicon = item.getAttribute('data-favicon') || '';
                var _dms = parseInt(item.getAttribute('data-delay-ms')) || 0;
                var _cc = item.getAttribute('data-countrycode') || '';
                station = {
                    url: url, url_resolved: url, name: name, favicon: favicon,
                    id: stationId, station_id: stationId,
                    delay_ms: _dms, countrycode: _cc
                };
            }
            if (station) {
                window._toggleStationFavorite(station, null);
                // 收藏页长按取消收藏：整页重绘，使该台从「全部电台」与所有分组中消失。
                if (window._currentPage === 'favorites') {
                    var _ph2 = document.getElementById('pageHome');
                    if (_ph2 && typeof window._renderFavoritesPage === 'function') window._renderFavoritesPage(_ph2);
                }
            }
            e.preventDefault();
        }
    }, { passive: false });

    // 捕获阶段拦截 click（兜底，防止某些浏览器 touchend preventDefault 不生效）
    document.addEventListener('click', function(e) {
        if (_lpSkipClick) {
            _lpSkipClick = 0;
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);

    console.log('[station-manager.js] 分类/搜索/我的页功能已注册');
