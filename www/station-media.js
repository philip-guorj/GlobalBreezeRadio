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
    const _MAX_AUTO_RESUME_RETRIES = 10;    // 自动续播最多重试 10 次（约 45s，配合看门狗持续重连）
    const _NETWORK_STABLE_DELAY = 1500;     // 网络稳定等待窗口 1.5s
    // 导出给 player-core 的 _tryAutoResume 读取（它读 window.*，与这里的常量保持同一口径）
    try {
        window._MAX_AUTO_RESUME_RETRIES = _MAX_AUTO_RESUME_RETRIES;
        window._NETWORK_STABLE_DELAY = _NETWORK_STABLE_DELAY;
    } catch (e) { /* ignore */ }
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
    let favorites = [];
    let savedVolume = 1.0;
    if (typeof window.applyVolumeStabilization === 'function') {
        window.applyVolumeStabilization();
    } else if (typeof window.canUseVolumeStabilization === 'function') {
        window.isStabilized = window.canUseVolumeStabilization();
    } else {
        window.isStabilized = true;
    }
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
        /* 当前时段段用主题色（--primary 随明暗主题自动翻色；浅色 #b0472f） */
        var activeStyle = 'background:var(--primary)';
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
    // 语速档位（slow/medium/fast）：卡片不再渲染语速徽章后，详情抽屉改由本函数直接算档位
    function _speechRateTier(st) {
        if (!st || typeof st.audio_speech_rate !== 'number' || !(st.audio_speech_rate > 0)) return null;
        var thr = _getSpeechRateThresholds();
        if (st.audio_speech_rate < thr.p40) return 'slow';
        if (st.audio_speech_rate < thr.p70) return 'medium';
        return 'fast';
    }
    function _getSpeechRateThresholds() {
        var d = window._stationStats;
        if (d && typeof d.speech_rate_p40 === 'number' && typeof d.speech_rate_p70 === 'number'
            && d.speech_rate_p40 > 0 && d.speech_rate_p70 > d.speech_rate_p40) {
            return { p40: d.speech_rate_p40, p70: d.speech_rate_p70 };
        }
        return _speechRateThresholds;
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
    // 原实现用 eval(name) 动态取闭包变量，是强代码异味且无法静态追踪。
    // 现改为显式、非 eval 的访问器（每个属性一对 get/set 闭包），行为完全一致。
    window.__BR = window.__BR || {};
    function _defBR(name, get, set) {
        Object.defineProperty(window.__BR, name, {
            get: get,
            set: set,
            configurable: true
        });
    }
    _defBR('playStationLock', function(){ return playStationLock; }, function(v){ playStationLock = v; });
    _defBR('_lpSkipClick', function(){ return _lpSkipClick; }, function(v){ _lpSkipClick = v; });
    _defBR('_currentListenStation', function(){ return _currentListenStation; }, function(v){ _currentListenStation = v; });
    _defBR('_currentListenStartTime', function(){ return _currentListenStartTime; }, function(v){ _currentListenStartTime = v; });
    _defBR('_currentSessionId', function(){ return _currentSessionId; }, function(v){ _currentSessionId = v; });
    _defBR('_autoReportTimer', function(){ return _autoReportTimer; }, function(v){ _autoReportTimer = v; });
    _defBR('_autoDelayTimer', function(){ return _autoDelayTimer; }, function(v){ _autoDelayTimer = v; });
    _defBR('_listenAccumulatedMs', function(){ return _listenAccumulatedMs; }, function(v){ _listenAccumulatedMs = v; });
    _defBR('_wasPlayingBeforeOffline', function(){ return _wasPlayingBeforeOffline; }, function(v){ _wasPlayingBeforeOffline = v; });
    _defBR('_wasPlayingStationUrl', function(){ return _wasPlayingStationUrl; }, function(v){ _wasPlayingStationUrl = v; });
    _defBR('_autoResumeRetries', function(){ return _autoResumeRetries; }, function(v){ _autoResumeRetries = v; });
    _defBR('_lastRecommendTime', function(){ return _lastRecommendTime; }, function(v){ _lastRecommendTime = v; });
    _defBR('_hasLocalRecommend', function(){ return _hasLocalRecommend; }, function(v){ _hasLocalRecommend = v; });
    _defBR('hasShownError', function(){ return hasShownError; }, function(v){ hasShownError = v; });
    _defBR('currentExoPlayerUrl', function(){ return currentExoPlayerUrl; }, function(v){ currentExoPlayerUrl = v; });
    _defBR('isUsingExoPlayer', function(){ return isUsingExoPlayer; }, function(v){ isUsingExoPlayer = v; });
    _defBR('_currentPlayingStation', function(){ return _currentPlayingStation; }, function(v){ _currentPlayingStation = v; });
    _defBR('playbackStartTime', function(){ return playbackStartTime; }, function(v){ playbackStartTime = v; });
    _defBR('_exoPlayingGen', function(){ return _exoPlayingGen; }, function(v){ _exoPlayingGen = v; });
    _defBR('_exoPlaybackTimer', function(){ return _exoPlaybackTimer; }, function(v){ _exoPlaybackTimer = v; });
    _defBR('_recommendCheckInterval', function(){ return _recommendCheckInterval; }, function(v){ _recommendCheckInterval = v; });
    _defBR('savedVolume', function(){ return savedVolume; }, function(v){ savedVolume = v; });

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
                var hurl = resolveStreamUrl(h) || '';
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
                    if (!e.url) e.url = resolveStreamUrl(h) || '';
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
    // 对外暴露（供 player-core.js 的 startListenSession / 停止播放调用）
    // 注意：这三行原先被误放进已删除的 _resetRecommendTimer() 函数体内（该函数无任何调用点），
    //   导致 window._startRecommendTimer/_stopRecommendTimer 始终 undefined，
    //   player-core.js 调用时抛 TypeError 并中断后续 startMarquee / trackPlay / NowPlaying.start。
    window._startRecommendTimer = _startRecommendTimer;
    window._stopRecommendTimer = _stopRecommendTimer;
    window._tryLocalRecommend = _tryLocalRecommend;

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
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';
        
        // 加载策略：启动时直接显示内置电台（BUILTIN_STATIONS，200个），8分钟后尝试从服务器更新
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
                // 将压缩字段展开为全名（stations_data.js 用 n/c/l/t 等，但描述/相似推荐需要全名）
                // 播听语言偏好过滤：只滤语言类节目（新闻/访谈等），音乐台保留（language-prefs.js）
                var _lp = (typeof window.LanguagePrefs !== 'undefined') ? window.LanguagePrefs : null;
                try { window._lpBasicRaw = BUILTIN_STATIONS.slice(); } catch (e) {}
                var _lpFiltered = _lp ? _lp.filterList(BUILTIN_STATIONS) : BUILTIN_STATIONS;
                if (window.SafeSources) _lpFiltered = window.SafeSources.filterList(_lpFiltered);
                _lpFiltered.length !== BUILTIN_STATIONS.length && console.log('[LP] 内置电台按播听语言偏好过滤: ' + BUILTIN_STATIONS.length + ' → ' + _lpFiltered.length);
                BRState.setStations(_lpFiltered);
                displayStations(stations, false);
                updateHeaderPlaceholder();
                console.log('已显示内置电台（' + stations.length + '个），8分钟后尝试从服务器更新...');
            } else {
                // 降级：使用备份的5个电台
                BRState.setStations(getBackupStations());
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
                        let batch = j.data || j;
                        if (batch && window.SafeSources) batch = window.SafeSources.filterList(batch);
                        if (!batch || batch.length === 0) break;
                        const matching = batch.filter(s =>
                            s && s.language && s.language.toLowerCase().indexOf(langLower) !== -1
                        );
                        matching.forEach(s => {
                            const key = resolveStreamUrl(s);
                            const exists = collected.some(c => (resolveStreamUrl(c)) === key);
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
                        const existingUrls = new Set(stations.map(s => resolveStreamUrl(s)));
                        collected.forEach(s => {
                            const key = resolveStreamUrl(s);
                            if (!existingUrls.has(key)) {
                                stations.push(s);
                            }
                        });
                    } else {
                        BRState.setStations(collected);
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
            let validStations = (window.SafeSources ? window.SafeSources.filterList(apiStations) : apiStations);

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
                // 新闻类语言偏好：留存过滤前的原始镜像（供偏好变更时重滤恢复）
                try {
                    if (!isLoadMore && window._dataIsLangFiltered !== true && validStations.length >= 100) {
                        window._lpBasicRaw = validStations.slice();
                    }
                } catch (e) {}
                // 播听语言偏好过滤（guard：语言磁贴模式 _dataIsLangFiltered=true 时 filterList 原样返回）
                if (typeof window.LanguagePrefs !== 'undefined') validStations = window.LanguagePrefs.filterList(validStations);
                if (isLoadMore) {
                    // 追加模式：合并去重
                    const existingUrls = new Set(stations.map(s => resolveStreamUrl(s)));
                    validStations.forEach(s => {
                        const urlKey = resolveStreamUrl(s);
                        if (!existingUrls.has(urlKey)) {
                            stations.push(s);
                            existingUrls.add(urlKey);
                        }
                    });
                } else {
                    BRState.setStations(validStations);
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
            let newStations = json.data || json;
            if (window.SafeSources) newStations = window.SafeSources.filterList(newStations);
            if (newStations.length > 0) {
                if (typeof window.LanguagePrefs !== 'undefined') newStations = window.LanguagePrefs.filterList(newStations);
                BRState.setStations(newStations);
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

        // ===== 方案B：iOS/Web 非会员停止继续加载 =====
        // 同时覆盖「加载更多」按钮与触底无限滚动（两者都走本函数）
        // fail-closed：Entitlement 缺失时同样拦截，避免非会员绕过
        if (!window.Entitlement || !window.Entitlement.canLoadMore()) {
            if (window.Entitlement) window.Entitlement.showVipPrompt('查看更多电台');
            return;
        }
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
        {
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

    function reportPlayback(station, delayMs, success) { return window.PlayerCore.reportPlayback(station, delayMs, success); }

    // —— 新闻类语言偏好变更：重滤主列表 + 重渲染当前分类页 ——
    // 用启动/换源时留存的原始镜像（_lpBasicRaw）重算，保证「取消语言限制」时被滤掉的台能恢复。
    window.addEventListener('br:audible-langs-changed', function () {
        try {
            var lp = (typeof window.LanguagePrefs !== 'undefined') ? window.LanguagePrefs : null;
            if (!lp) return;
            var _isHome = (typeof window.getCurrentPage === 'function') ? window.getCurrentPage() === 'home' : true;

            // 磁贴模式（_dataIsLangFiltered=true）：主列表由服务端按磁贴语言筛过，不重算；
            // 但推荐页/新闻页等渲染层仍会按偏好过滤（filterListStrict）。
            if (window._dataIsLangFiltered !== true) {
                var raw = window._lpBasicRaw;
                var base = (raw && raw.length > 0) ? raw.slice() : stations.slice();
                // 合并原始镜像之后追加的电台（加载更多等），避免重滤后丢页
                try {
                    var seen = {};
                    base.forEach(function (s) { seen[(s.url_resolved || s.url || s.id || '')] = 1; });
                    stations.forEach(function (s) {
                        var k = (s.url_resolved || s.url || s.id || '');
                        if (k && !seen[k]) { seen[k] = 1; base.push(s); }
                    });
                } catch (e) {}
                if (base.length > 0) {
                    var prefs = lp.get();
                    var filtered = (prefs && prefs.length > 0) ? lp.filterList(base) : base;
                    BRState.setStations(filtered);
                    try { displayStations(stations, false); } catch (e) {}
                    console.log('[LP] 语言偏好变更，主列表重滤: ' + base.length + ' → ' + filtered.length);
                }
            }

            // 重渲染当前分类页（推荐页的全球热播/歌单/附近/猜你喜欢是独立数据流）
            if (_isHome) {
                try { window._refreshCategoryPages(); } catch (e) {}
            } else {
                window._lpPrefsDirty = true;   // 不在首页：回到首页时再刷新
            }
        } catch (e) {
            console.warn('[LP] 主列表重滤失败:', e && e.message);
        }
    });



// ============ P2（2026-11-07）卡片详情气泡 ============
// 卡片简化后专家数据（国家/语言/编码/延迟/质量档）不再常显，统一由
// 长按（触屏）/右键（桌面）弹出的轻量气泡兜底；数据直接读卡片 data-station。
function _hideStationDetailTip() {
    var old = document.querySelector('.station-detail-tip');
    if (old) old.remove();
}
window._hideStationDetailTip = _hideStationDetailTip;
window._showStationDetailTip = function(el, x, y) {
    var d = null;
    try { d = JSON.parse(el.getAttribute('data-station') || 'null'); } catch (e) {}
    if (!d || typeof d !== 'object') return;
    _hideStationDetailTip();
    var _t = function(k, fb) { var v = (window.t ? window.t(k) : null); return (v || fb); };
    var rows = [];
    var push = function(label, val) { if (val) rows.push('<div class="station-detail-row"><span>' + label + '</span><b>' + String(val).substring(0, 40) + '</b></div>'); };
    push(_t('country', '国家'), d.country || d.countrycode || '');
    push(_t('language', '语言'), d.language || d.language_code || '');
    var tech = (d.codec || '') + (d.bitrate ? ' · ' + d.bitrate + ' kbps' : '');
    if (d.stream_type) tech = String(d.stream_type) + (tech ? ' · ' + tech : '');
    push(_t('quality', '质量'), tech);
    push(_t('delay', '延迟'), (d.delay_ms > 0 ? d.delay_ms + ' ms' : '--'));
    var tip = document.createElement('div');
    tip.className = 'station-detail-tip';
    tip.innerHTML = '<div class="station-detail-name">' + String(d.name || '').substring(0, 40) + '</div>' + rows.join('');
    document.body.appendChild(tip);
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var left = Math.min(Math.max(8, (x || 0) - tw / 2), window.innerWidth - tw - 8);
    var top = (y || 0) + 12;
    if (top + th > window.innerHeight - 8) top = (y || 0) - th - 12;
    if (top < 8) top = 8;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    setTimeout(function() { if (document.body.contains(tip)) _hideStationDetailTip(); }, 4000);
};
document.addEventListener('contextmenu', function(e) {
    // 2026-11-07（1361）：触屏长按已无应用功能（用户指定移除）——长按期间派发的
    // contextmenu 不弹气泡；本处理器仅服务桌面右键（无触摸前序）。
    // 门槛标志由 station-categories-3.js 维护（未定义=长按语义未加载，放行保持旧行为）。
    if (typeof window._cardTouchActive !== 'undefined' && window._cardTouchActive) return;
    var el = (e.target && e.target.closest) ? e.target.closest('[data-station]') : null;
    if (!el) return;
    e.preventDefault();
    window._showStationDetailTip(el, e.clientX || 0, e.clientY || 0);
});
document.addEventListener('click', function(e) {
    if (e.target && e.target.closest && e.target.closest('.station-detail-tip')) return;
    _hideStationDetailTip();
});
window.addEventListener('scroll', function() { _hideStationDetailTip(); }, true);
