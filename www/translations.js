// translations.js - i18n 双语支持
// 支持：中文（zh）/ 英文（en）

const translations = {
    zh: {
        // 标题和描述
        appTitle: '寰宇听风',
        appDesc: '触摸世界的声音',
        nowPlaying: '触摸世界的声音：',
        noStation: '未选择电台',

        // 搜索
        searchPlaceholder: '搜索电台名称、国家或语言...',
        searchClear: '✕',

        // 筛选按钮
        filterAll: '全部',
        filterChinese: '中文',
        filterEnglish: '英文',
        filterMore: '更多 ▾',
        loadMore: '更多电台 ▾',
        moreLanguages: '更多语言',

        // 语言名称
        langJapanese: '日语',
        langKorean: '韩语',
        langFrench: '法语',
        langGerman: '德语',
        langRussian: '俄语',
        langSpanish: '西班牙语',
        langPortuguese: '葡萄牙语',
        langItalian: '意大利语',
        langDutch: '荷兰语',
        langArabic: '阿拉伯语',
        langHindi: '印地语',
        langThai: '泰语',
        langVietnamese: '越南语',

        // 状态消息
        loading: '正在加载电台列表...',
        loadingFilter: '加载中...',
        loadingSearch: '搜索中...',
        noStations: '未找到电台',
        filterFailed: '筛选失败：',
        searchFailed: '搜索失败：',
        timeout: '请求超时，请检查网络连接',
        networkError: '⚠️ 无法连接到电台服务，请检查网络',

        // 收藏
        favoritesTitle: '我的收藏',

        // 按钮
        langSwitch: 'EN',  // 切换到英文的按钮文字
    },

    en: {
        // Title and description
        appTitle: 'Global Radio',
        appDesc: 'Touch the Sound of the World',
        nowPlaying: 'Now Playing: ',
        noStation: 'No station selected',

        // Search
        searchPlaceholder: 'Search station name, country or language...',
        searchClear: '✕',

        // Filter buttons
        filterAll: 'All',
        filterChinese: 'Chinese',
        filterEnglish: 'English',
        filterMore: 'More ▾',
        loadMore: 'More Stations ▾',
        moreLanguages: 'More Languages',

        // Language names
        langJapanese: 'Japanese',
        langKorean: 'Korean',
        langFrench: 'French',
        langGerman: 'German',
        langRussian: 'Russian',
        langSpanish: 'Spanish',
        langPortuguese: 'Portuguese',
        langItalian: 'Italian',
        langDutch: 'Dutch',
        langArabic: 'Arabic',
        langHindi: 'Hindi',
        langThai: 'Thai',
        langVietnamese: 'Vietnamese',

        // Status messages
        loading: 'Loading station list...',
        loadingFilter: 'Loading...',
        loadingSearch: 'Searching...',
        noStations: 'No stations found',
        filterFailed: 'Filter failed: ',
        searchFailed: 'Search failed: ',
        timeout: 'Request timeout, please check network connection',
        networkError: '⚠️ Cannot connect to radio service, please check network',

        // Favorites
        favoritesTitle: 'My Favorites',

        // Button
        langSwitch: '中文',  // Switch to Chinese button text
    }
};

// 获取当前语言（默认中文）
function getLanguage() {
    return localStorage.getItem('radioLanguage') || 'zh';
}

// 设置语言
function setLanguage(lang) {
    localStorage.setItem('radioLanguage', lang);
    applyTranslations(lang);
}

// 获取翻译文本
function t(key) {
    const lang = getLanguage();
    return (translations[lang] && translations[lang][key]) || translations['zh'][key] || key;
}

// 应用翻译到页面
function applyTranslations(lang) {
    const t = translations[lang] || translations['zh'];

    // 标题
    const titleEl = document.querySelector('.header-title');
    if (titleEl) titleEl.textContent = t.appTitle;

    document.title = t.appTitle;

    const descEl = document.querySelector('meta[name="description"]');
    if (descEl) descEl.setAttribute('content', t.appTitle + ' - ' + t.appDesc);

    // 搜索框
    const searchInput = document.getElementById('searchInput');
    if (searchInput) searchInput.placeholder = t.searchPlaceholder;

    // 筛选按钮
    const allBtn = document.querySelector('.filter-btn[data-lang="all"]');
    if (allBtn) allBtn.textContent = t.filterAll;

    const zhBtn = document.querySelector('.filter-btn[data-lang="chinese"]');
    if (zhBtn) zhBtn.textContent = t.filterChinese;

    const enBtn = document.querySelector('.filter-btn[data-lang="english"]');
    if (enBtn) enBtn.textContent = t.filterEnglish;

    const moreBtn = document.getElementById('filterOverflowBtn');
    if (moreBtn) moreBtn.textContent = t.filterMore;

    const loadMoreBtn = document.getElementById('loadMoreBtn');
    if (loadMoreBtn) {
        const isDisabled = loadMoreBtn.disabled;
        loadMoreBtn.textContent = t.loadMore;
        loadMoreBtn.disabled = isDisabled;
    }

    // 下拉菜单标题
    const overflowHeader = document.querySelector('.filter-overflow-header');
    if (overflowHeader) overflowHeader.textContent = t.moreLanguages;

    // 语言选项
    const langMap = {
        'japanese': t.langJapanese,
        'korean': t.langKorean,
        'french': t.langFrench,
        'german': t.langGerman,
        'russian': t.langRussian,
        'spanish': t.langSpanish,
        'portuguese': t.langPortuguese,
        'italian': t.langItalian,
        'dutch': t.langDutch,
        'arabic': t.langArabic,
        'hindi': t.langHindi,
        'thai': t.langThai,
        'vietnamese': t.langVietnamese,
    };

    for (const [key, text] of Object.entries(langMap)) {
        const btn = document.querySelector(`.filter-overflow-menu .filter-btn[data-lang="${key}"]`);
        if (btn) btn.textContent = text;
    }

    // 收藏标题
    const favTitle = document.querySelector('.favorites-section .section-title');
    if (favTitle) favTitle.innerHTML = '★ ' + t.favoritesTitle;

    // 语言切换按钮
    const langSwitchBtn = document.getElementById('langSwitchBtn');
    if (langSwitchBtn) langSwitchBtn.textContent = t.langSwitch;

    // 更新 marquee 默认文本
    const marquee = document.getElementById('stationMarquee');
    if (marquee && marquee.classList.contains('stopped')) {
        marquee.textContent = t.nowPlaying + t.noStation;
    }

    // 更新 HTML lang 属性
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

// 语言切换按钮点击事件
function toggleLanguage() {
    const current = getLanguage();
    const next = current === 'zh' ? 'en' : 'zh';
    setLanguage(next);
}
