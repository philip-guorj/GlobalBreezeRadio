/**
 * BR i18n Manager — 多语言支持模块
 * 
 * 用法：
 *   import { t, setLanguage, getLanguage } from './i18n-manager.js';
 *   setLanguage('en');  // 切换到英文
 *   t('appTitle');    // 获取翻译
 */

// ============ 翻译数据 ============
const translations = {
    zh: {
        appTitle: '寰宇听风', appDesc: '倾听世界的声音', nowPlaying: '倾听世界：', noStation: '未选择电台',
        searchPlaceholder: '搜索电台名称、国家或语言...', searchClear: '✕',
        filterAll: '全部', filterChinese: '中文', filterEnglish: '英文', filterMore: '更多 ▾',
        moreLanguages: '更多语言',
        langJapanese: '日语', langKorean: '韩语', langFrench: '法语', langGerman: '德语',
        langRussian: '俄语', langSpanish: '西班牙语', langPortuguese: '葡萄牙语', langItalian: '意大利语',
        langDutch: '荷兰语', langArabic: '阿拉伯语', langHindi: '印地语', langThai: '泰语', langVietnamese: '越南语',
        loading: '正在加载电台列表...', loadingFilter: '加载中...', loadingSearch: '搜索中...',
        noStations: '未找到电台', filterFailed: '筛选失败：', searchFailed: '搜索失败：',
        timeout: '请求超时，请检查网络连接', networkError: '⚠️ 无法连接到电台服务，请检查网络',
        favoritesTitle: '我的收藏', langSwitch: 'EN', myFilter: '我的',
        resumePlay: '恢复播放', pause: '暂停', pausedMsg: '已暂停：', resumeMsg: '恢复播放：',
        loadMore: '📻 更多', searchMore: '🔍 搜索更多', viewToggle: '列表/卡片', noMoreStations: '未找到更多相关电台',
        download: '下载电台', downloadDuration: '下载时长：', confirmDownload: '开始下载', cancel: '取消', close: '关闭',
        playCached: '▶ 播放下载版本', refreshCache: '🔄 重新下载', deleteCache: '🗑 删除下载',
        noCache: '📭 暂无下载的音频片段', noCacheHint: '点击电台卡片上的 💾 按钮开始下载',
        segments: '段', cached: '已下载',
        dur15: '15 分钟', dur30: '30 分钟', dur1h: '1 小时',
        dur15Desc: '约 8-15 MB', dur30Desc: '约 15-30 MB', dur1hDesc: '约 30-60 MB',
        mb: 'MB',
        unknownStation: '未知电台',
        confirmDeletePrefix: '确定要删除「',
        confirmDeleteSuffix: '」的下载吗？',
        deleteWarning: '删除后需重新下载，无法恢复。',
        deleteBtn: '删除',
        stopBtn: '停止',
        confirmStopPrefix: '确定要停止下载「',
        confirmStopSuffix: '」吗？',
        deleteDownloadedData: '已下载的数据将被删除。',
        cacheManagerTitle: '💾 下载管理',
        stationCount: '{0} 个电台',
        totalSize: '共 {0} MB',
        cannotDownload: '此电台无法下载（无可用播放地址）',
        selectDuration: '选择下载时长',
        startDownload: '开始下载',
        downloadingPrefix: '💾 下载「',
        downloadingSuffix: '」',
        downloadedPrefix: '💾 已下载「',
        downloadedSuffix: '」',
        downloadedTitle: '💾 已下载「{0}」',
        reDownload: '🔄 重新下载',
        reDownloadDesc: '重新下载此电台',
        deleteDownload: '🗑 删除下载',
        cacheManager: '💾 下载管理',
        cacheManagerSub: '共 {0} 个已下载音频',
        playBtn: '▶ 播放',
        cacheNotFound: '⚠️ 未找到该缓存',
        networkTimeout: '⚠️ 网络超时，请检查连接',
        hlsCannotDownload: '此电台为 HLS 流，无法直接下载',
        downloadDataError: '⚠️ 下载数据异常，可能不是音频流',
        downloadFailed: '下载失败: ',
        downloadStopped: '⏹ 已停止下载',
        downloadComplete: '✅ 已下载: ',
        downloadTooFast: '⚠️ 下载过快或数据量异常，可能不是音频流',
        saveFailed: '保存到 IndexedDB 失败',
        hlsSublistFailed: '⚠️ HLS 子列表获取失败',
        hlsPlaylistEmpty: '⚠️ HLS 播放列表为空',
        saveDownloadFailed: '保存下载失败',
        clickToStop: '点击停止下载',
        downloadingTimeRange: '下载时间范围',
        exportFile: '导出文件',
        stationDefaultName: '电台',
        readingCache: '⏳ 正在读取缓存数据...',
        readCacheFailed: '⚠️ 读取缓存失败',
        cacheInvalid: '⚠️ 缓存数据无效，请重新下载',
        cachePlaying: '▶ 缓存播放: ',
        playFailed: '⚠️ 播放失败: ',
        networkErrorWithRetry: '⚠️ 无法连接电台服务器（{0}），当前显示备用电台。',
        retry: '重试',
        noCacheShort: '暂无下载',
        tenThousand: '万',
        cachedManage: '已下载，点击管理',
        downloadStationTitle: '下载此电台',
        downloadedLabel: '已下载',
        noFavorites: '暂无收藏',
        noFavoritesHint: '还没有收藏电台，长按电台可添加收藏',
        unfavorite: '取消收藏',
        cannotConnectRadio: '⚠️ 无法连接到电台服务，请检查网络',
        gotIt: '知道了',
        searchTitle: '搜索',
        appIconAlt: '寰宇听风图标',
        fileProtocolWarning: '⚠️ 请用 HTTP 服务器打开此应用（如 http://localhost:8080）\n\n直接双击 HTML 文件会导致 CORS 错误和功能异常。'
    },
    en: {
        appTitle: 'BreezeRadio', appDesc: 'Hear the World', nowPlaying: 'HEAR THE WORLD: ',
        noStation: 'No station selected', searchPlaceholder: 'Search station name, country or language...',
        searchClear: '✕', filterAll: 'All', filterChinese: 'Chinese', filterEnglish: 'English',
        filterMore: 'More ▾', moreLanguages: 'More Languages',
        langJapanese: 'Japanese', langKorean: 'Korean', langFrench: 'French', langGerman: 'German',
        langRussian: 'Russian', langSpanish: 'Spanish', langPortuguese: 'Portuguese', langItalian: 'Italian',
        langDutch: 'Dutch', langArabic: 'Arabic', langHindi: 'Hindi', langThai: 'Thai', langVietnamese: 'Vietnamese',
        loading: 'Loading station list...', loadingFilter: 'Loading...', loadingSearch: 'Searching...',
        noStations: 'No stations found', filterFailed: 'Filter failed: ', searchFailed: 'Search failed: ',
        timeout: 'Request timeout, please check network connection', networkError: '⚠️ Cannot connect to radio service, please check network',
        favoritesTitle: 'My Favorites', langSwitch: '中文', myFilter: 'My',
        resumePlay: 'Resume Play', pause: 'Pause', pausedMsg: 'Paused: ', resumeMsg: 'Resume: ',
        loadMore: '📻 More', searchMore: '🔍 Search More', viewToggle: 'List/Card', noMoreStations: 'No more related stations found',
        download: 'Download Station', downloadDuration: 'Download duration: ', confirmDownload: 'Start Download', cancel: 'Cancel', close: 'Close',
        playCached: '▶ Play Cached', refreshCache: '🔄 Refresh', deleteCache: '🗑 Delete',
        noCache: '📭 No cached audio', noCacheHint: 'Click 💾 on station card to download',
        segments: 'seg', cached: 'Cached',
        dur15: '15 min', dur30: '30 min', dur1h: '1 hour',
        dur15Desc: '~8-15 MB', dur30Desc: '~15-30 MB', dur1hDesc: '~30-60 MB',
        mb: 'MB',
        unknownStation: 'Unknown Station',
        confirmDeletePrefix: 'Confirm delete download for "',
        confirmDeleteSuffix: '"?',
        deleteWarning: 'After deletion, re-download is required and cannot be recovered.',
        deleteBtn: 'Delete',
        stopBtn: 'Stop',
        confirmStopPrefix: 'Stop downloading "',
        confirmStopSuffix: '"?',
        deleteDownloadedData: 'Downloaded data will be deleted.',
        cacheManagerTitle: '💾 Download Manager',
        stationCount: '{0} stations',
        totalSize: '{0} MB total',
        cannotDownload: 'This station cannot be downloaded (no available playback address)',
        selectDuration: 'Select download duration',
        startDownload: 'Start Download',
        downloadingPrefix: '💾 Downloading "',
        downloadingSuffix: '"',
        downloadedPrefix: '💾 Downloaded "',
        downloadedSuffix: '"',
        downloadedTitle: '💾 Downloaded "{0}"',
        reDownload: '🔄 Re-download',
        reDownloadDesc: 'Re-download this station',
        deleteDownload: '🗑 Delete Download',
        cacheManager: '💾 Download Manager',
        cacheManagerSub: '{0} downloaded audio(s) in total',
        playBtn: '▶ Play',
        cacheNotFound: '⚠️ Cache not found',
        networkTimeout: '⚠️ Network timeout, please check connection',
        hlsCannotDownload: 'This station is HLS stream, cannot be downloaded directly',
        downloadDataError: '⚠️ Download data abnormal, may not be audio stream',
        downloadFailed: 'Download failed: ',
        downloadStopped: '⏹ Download stopped',
        downloadComplete: '✅ Downloaded: ',
        downloadTooFast: '⚠️ Download too fast or data abnormal, may not be audio stream',
        saveFailed: 'Failed to save to IndexedDB',
        hlsSublistFailed: '⚠️ HLS sublist fetch failed',
        hlsPlaylistEmpty: '⚠️ HLS playlist is empty',
        saveDownloadFailed: 'Save download failed',
        clickToStop: 'Click to stop download',
        downloadingTimeRange: 'Download time range',
        exportFile: 'Export file',
        stationDefaultName: 'Station',
        readingCache: '⏳ Reading cache data...',
        readCacheFailed: '⚠️ Read cache failed',
        cacheInvalid: '⚠️ Cache data invalid, please re-download',
        cachePlaying: '▶ Cache playing: ',
        playFailed: '⚠️ Play failed: ',
        networkErrorWithRetry: '⚠️ Cannot connect to radio server ({0}), showing fallback stations.',
        retry: 'Retry',
        noCacheShort: 'No downloads',
        tenThousand: 'w',
        cachedManage: 'Downloaded, click to manage',
        downloadStationTitle: 'Download this station',
        downloadedLabel: 'Downloaded',
        noFavorites: 'No favorites',
        noFavoritesHint: 'No favorite stations yet. Long press a station to add.',
        unfavorite: 'Unfavorite',
        cannotConnectRadio: '⚠️ Cannot connect to radio service, please check network',
        gotIt: 'Got it',
        searchTitle: 'Search',
        appIconAlt: 'BreezeRadio icon',
        fileProtocolWarning: '⚠️ Please open this app via HTTP server (e.g. http://localhost:8080)\n\nOpening HTML file directly will cause CORS errors.'
    }
};

// ============ 语言管理 ============

function getLanguage() {
    return localStorage.getItem('radioLanguage') || 'zh';
}

function setLanguage(lang) {
    localStorage.setItem('radioLanguage', lang);
    applyTranslations(lang);
    // 通知原生端（如果有的话）
    if (window.RadioPlayer) {
        window.RadioPlayer.setAppName(t('appTitle'));
    }
    // 发射语言切换事件
    if (window.eventBus) {
        window.eventBus.emit('language-changed', lang);
    }
}

function toggleLanguage() {
    const current = getLanguage();
    const next = current === 'zh' ? 'en' : 'zh';
    setLanguage(next);
    // 更新按钮文字为"切换到某语言"
    const btn = document.getElementById('langSwitchBtn');
    if (btn) btn.textContent = t('langSwitch');
}

function t(key) {
    const lang = getLanguage();
    let text = (translations[lang] && translations[lang][key]) || translations['zh'][key] || key;
    // 支持占位符：t('key', arg1, arg2) → 替换 {0}, {1} ...
    for (let i = 1; i < arguments.length; i++) {
        text = text.replace('{' + (i-1) + '}', arguments[i]);
    }
    return text;
}

// ============ 应用翻译到 UI ============

function applyTranslations(lang) {
    const t = translations[lang] || translations['zh'];
    let el;
    
    // 应用标题
    el = document.querySelector('.header-title');
    if (el) { el.textContent = t.appTitle; el.style.fontSize = lang === 'en' ? '21px' : ''; }
    
    // 页面标题
    document.title = t.appTitle;

    // Meta 描述
    var metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.content = t.appTitle + ' - ' + t.appDesc;
    
    // 搜索框占位符
    el = document.getElementById('searchInput');
    if (el) el.placeholder = t.searchPlaceholder;
    
    // 筛选按钮
    el = document.querySelector('.filter-btn[data-lang="all"]');
    if (el) el.textContent = t.filterAll;
    
    el = document.querySelector('.filter-btn[data-lang="chinese"]');
    if (el) el.textContent = t.filterChinese;
    
    el = document.querySelector('.filter-btn[data-lang="english"]');
    if (el) el.textContent = t.filterEnglish;
    
    // 更多语言按钮
    el = document.getElementById('filterOverflowBtn');
    if (el) el.textContent = t.filterMore;
    
    el = document.querySelector('.filter-overflow-header');
    if (el) el.textContent = t.moreLanguages;
    
    // 更多语言菜单
    const langs = ['japanese','korean','french','german','russian','spanish','portuguese','italian','dutch','arabic','hindi','thai','vietnamese'];
    const langMap = {
        japanese: t.langJapanese, korean: t.langKorean, french: t.langFrench, german: t.langGerman,
        russian: t.langRussian, spanish: t.langSpanish, portuguese: t.langPortuguese, italian: t.langItalian,
        dutch: t.langDutch, arabic: t.langArabic, hindi: t.langHindi, thai: t.langThai, vietnamese: t.langVietnamese
    };
    for (let i = 0; i < langs.length; i++) {
        el = document.querySelector('.filter-overflow-menu .filter-btn[data-lang="' + langs[i] + '"]');
        if (el) el.textContent = langMap[langs[i]];
    }
    
    // 语言切换按钮
    el = document.getElementById('langSwitchBtn');
    if (el) el.textContent = t.langSwitch;
    
    // 我的收藏筛选按钮
    el = document.getElementById('favFilterBtn');
    if (el) el.textContent = t.myFilter;
    
    // 底部滚动文字
    el = document.getElementById('stationMarquee');
    if (el) {
        if (el.classList.contains('stopped')) {
            el.textContent = t.nowPlaying + t.noStation;
        } else if (window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex]) {
            // 重启滚动字幕，立即更新翻译并重新开始滚动动画
            if (window.startMarquee) {
                window.startMarquee(window.stations[window.currentStationIndex].name);
            }
        }
    }

    // 底部栏元素
    el = document.getElementById('bottomSearchInput');
    if (el) el.placeholder = t.searchPlaceholder;

    el = document.getElementById('bottomSearchBtn');
    if (el) el.title = t.searchTitle;

    el = document.getElementById('bottomLoadMoreBtn');
    if (el) el.textContent = t.loadMore;

    el = document.getElementById('bottomFilterOverflowBtn');
    if (el) el.textContent = t.moreLanguages + ' ▾';

    el = document.getElementById('bottomViewToggleBtn');
    if (el) el.textContent = t.viewToggle;

    el = document.getElementById('bottomCacheManagerBtn');
    if (el) el.textContent = t.cacheManager;

    el = document.getElementById('bottomFavFilterBtn');
    if (el) el.textContent = t.myFilter;

    el = document.querySelector('#bottomFilterOverflowMenu .filter-overflow-header');
    if (el) el.textContent = t.moreLanguages;

    // 加载状态文字
    el = document.querySelector('#stationList .loading p');
    if (el) el.textContent = t.loading;

    // 图标 alt 文字
    el = document.getElementById('playIcon');
    if (el) el.alt = t.appIconAlt;

    // HTML lang 属性
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';

    // 刷新语言按钮名称
    if (typeof renderLanguageSlots === 'function') renderLanguageSlots();
}

// ============ 导出接口 ============

// 暴露到全局（兼容现有代码，让 index.html 可以直接调用 t() 等函数）
window.t = t;
window.getLanguage = getLanguage;
window.setLanguage = setLanguage;
window.applyTranslations = applyTranslations;
window.toggleLanguage = toggleLanguage;

// 同时暴露为 window._i18n（供其他模块通过事件总线调用）
window._i18n = {
    t,
    getLanguage,
    setLanguage,
    applyTranslations
};

// ES6 模块导出（如果需要使用 import/export，需要添加 type="module" 到 script 标签）
// export { t, getLanguage, setLanguage, applyTranslations, translations };
