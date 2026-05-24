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
        appTitle: '寰宇听风', appDesc: '倾听世界的声音', nowPlaying: '正在播放：', noStation: '未选择电台',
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
        loadMore: '📻 更多', searchMore: '🔍 搜索更多',
        download: '下载电台', downloadDuration: '下载时长：', confirmDownload: '开始下载', cancel: '取消', close: '关闭',
        playCached: '▶ 播放下载版本', refreshCache: '🔄 重新下载', deleteCache: '🗑 删除下载',
        noCache: '📭 暂无下载的音频片段', noCacheHint: '点击电台卡片上的 💾 按钮开始下载',
        segments: '段', cached: '已下载',
        dur15: '15 分钟', dur30: '30 分钟', dur1h: '1 小时',
        mb: 'MB'
    },
    en: {
        appTitle: 'BreezeRadio', appDesc: 'Hear the World', nowPlaying: 'Now Playing: ',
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
        loadMore: '📻 More', searchMore: '🔍 Search More',
        download: 'Download Station', downloadDuration: 'Download duration: ', confirmDownload: 'Start Download', cancel: 'Cancel', close: 'Close',
        playCached: '▶ Play Cached', refreshCache: '🔄 Refresh', deleteCache: '🗑 Delete',
        noCache: '📭 No cached audio', noCacheHint: 'Click 💾 on station card to download',
        segments: 'seg', cached: 'Cached',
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
    return (translations[lang] && translations[lang][key]) || translations['zh'][key] || key;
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
            el.textContent = t.nowPlaying + window.stations[window.currentStationIndex].name;
        }
    }
    
    // HTML lang 属性
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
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
