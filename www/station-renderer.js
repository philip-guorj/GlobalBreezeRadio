/**
 * station-renderer.js - 电台渲染与 UI 模块
 * 从 station-manager.js 拆分，提供共享的列表渲染函数
 */
// 注意：不使用 'use strict' —— 全局作用域下隐式变量赋值（如 playbackStartTime、dotLabel）
// 需要跨脚本共享，严格模式会抛 ReferenceError。

// ============ 已知无效 favicon 模式 ============
const INVALID_FAVICON_PATTERNS = [
    /encrypted-tbn/i,
    /gstatic\.com/i,
    /ibb\.co/i,
    /radio357\.pl/i,
    /slowturk\.com\.tr/i,
    /assets\.blupoint\.io/i,
    /lxmi\.org/i,
    /_next\/image/i,
    /img\.nrj\.fr/i,
];

function isValidFavicon(url) {
    if (!url || url === 'null' || url === 'undefined' || url === '') return false;
    if (!/^https?:\/\//.test(url)) return false;
    if (INVALID_FAVICON_PATTERNS.some(p => p.test(url))) return false;
    return true;
}
window.isValidFavicon = isValidFavicon;

function safeFaviconUrl(url) {
    if (!url) return '';
    return url.replace(/^http:\/\//i, 'https://');
}
window.safeFaviconUrl = safeFaviconUrl;

// 延迟等级（基于服务端下发的动态百分位阈值）
function delayClass(ms) {
    if (!ms || ms === 0) return '';
    if (ms < delayStats.p33) return 'delay-good';
    if (ms < delayStats.p66) return 'delay-warn';
    return 'delay-bad';
}
window.delayClass = delayClass;

function updateStationHighlight() {
    const playIcon = document.getElementById('playIcon');
    const isReallyPlaying = playIcon && playIcon.classList.contains('playing');

    document.querySelectorAll('.station-item').forEach(el => {
        el.classList.remove('playing');
    });

    document.querySelectorAll('.station-item').forEach(el => {
        if (el.getAttribute('data-tested') === 'true') {
            el.classList.add('connected');
        } else {
            el.classList.remove('connected');
        }
    });

    if (window.currentStationIndex >= 0 && isReallyPlaying) {
        const el = document.getElementById('station-item-' + window.currentStationIndex);
        if (el) {
            el.classList.add('playing');
        }
    }
}
window.updateStationHighlight = updateStationHighlight;



function updateHeaderPlaceholder() {
    const header = document.querySelector('.sticky-header');
    const placeholder = document.getElementById('headerPlaceholder');
    if (header && placeholder) {
        const h = header.offsetHeight;
        if (h > 0) {
            placeholder.style.height = h + 'px';
        }
    }
}
window.updateHeaderPlaceholder = updateHeaderPlaceholder;

function startMarquee(name) {
    window.currentStationName = name || window.t('unknownStation');
    const mq = document.getElementById('stationMarquee');
    if (!mq) return;
    mq.textContent = window.t('nowPlaying') + window.currentStationName;
    mq.classList.remove('stopped');
    void mq.offsetWidth;
    mq.style.animation = 'none';
    void mq.offsetWidth;
    mq.style.animation = '';
}
window.startMarquee = startMarquee;

function markStationConnected(station) {
    if (station) {
        testedStationUrls.add(station.url || station.url_resolved);
    }
    var sid = station && (station.stationuuid || station.id);
    if (sid && playbackStartTime > 0) {
        var now = Date.now();
        reportPlayback(station, now - playbackStartTime);
        playbackStartTime = 0;
    }
}
window.markStationConnected = markStationConnected;

function markStationInvalidIcon(idx) {
    const el = document.getElementById('station-item-' + idx);
    if (el) {
        el.classList.add('invalid');
        el.setAttribute('data-invalid', 'true');
    }
}
window.markStationInvalidIcon = markStationInvalidIcon;

// ============ 辅助函数 ============

function countryToFlag(code) {
    if (!code || code.length !== 2) return '';
    return code.toUpperCase();
}

function heatLevel(clicks) {
    if (!clicks) return '';
    if (clicks >= 50000) return '🔥🔥';
    if (clicks >= 10000) return '🔥';
    return '';
}

function formatClicks(n) {
    if (!n || n === 0) return '';
    if (n >= 10000) return (n / 10000).toFixed(1) + window.t('tenThousand');
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return n.toString();
}

// ============ 共享的单电台渲染函数 ============

/**
 * 渲染单个电台项目 HTML
 * @param {object} station - 电台对象
 * @param {object} opts - 渲染选项
 * @param {string} opts.idPrefix - DOM id 前缀（如 'station-item-', 'station-item-fav-'）
 * @param {number} opts.idSuffix - 索引后缀（stations 的 realIndex 或 favIndex）
 * @param {string} opts.onclick - onclick 处理函数名（如 'playStation', 'playFavorite'）
 * @param {string} opts.cacheBtnOnclick - 缓存按钮 onclick
 * @param {string} opts.homepageArray - 主页按钮使用的数组名（如 'stations', 'favorites'）
 * @param {boolean} opts.isFav - 是否为收藏视图（影响收藏按钮行为）
 * @param {string} opts.favBtnHandler - 收藏按钮 onclick 函数名
 * @param {string} opts.favBtnTitle - 收藏按钮 title
 * @param {boolean} opts.isAlreadyFav - 是否已收藏
 * @returns {string} - HTML 字符串
 */
function renderStationItemHTML(station, opts) {
    if (!station) return '';

    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const sCountry = (station.country || '').replace(/'/g, '&#39;');
    const sLanguage = (station.language || '').replace(/'/g, '&#39;');
    const flag = countryToFlag(station.countrycode || '');
    const heat = heatLevel(station.clickcount);
    const clicksFormatted = formatClicks(station.clickcount);
    const tagsText = String(station.tags || '').replace(/,/g, ', ');
    const codecText = (station.codec && String(station.codec) !== 'UNKNOWN') ? String(station.codec) : '';
    const bitrateText = (station.bitrate && station.bitrate > 0) ? station.bitrate + 'kbps' : '';
    const techInfo = [codecText, bitrateText].filter(Boolean).join(' ');

    // 在线检测
    const isTested = testedStationUrls.has(station.url) || testedStationUrls.has(station.url_resolved);
    const delayMs = station.delay_ms || 0;
    const lastcheck = station.lastchecktime || '';
    const now = Date.now();
    const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
    const isCheckedToday = checkAge < 24 * 3600 * 1000;
    const isOnline = isCheckedToday && (station.lastcheckok === true || station.lastcheckok === 1);
    const isOffline = isCheckedToday && !isOnline;

    let dotColor = '#aaa';
    let dotLabel = '';
    if (isCheckedToday && isOnline) {
        if (delayMs > 0 && delayMs < delayStats.p33) dotColor = '#22c55e';
        else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotColor = '#ef9f27';
        else dotColor = '#dc2626';
        dotLabel = '●';
    } else if (isOffline) {
        dotLabel = '○';
    }

    // 播放状态
    const playIconEl = document.getElementById('playIcon');
    const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
    const curStation = (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length)
        ? window.stations[window.currentStationIndex] : null;
    const isPlaying = isReallyPlaying && curStation && (
        (station.url && curStation.url && station.url === curStation.url) ||
        (station.url_resolved && curStation.url_resolved && station.url_resolved === curStation.url_resolved)
    );

    // 缓存信息
    let cacheInfo = null;
    let isCached = false;
    let cacheRange = '';
    if (typeof window.getCacheInfo === 'function') {
        cacheInfo = window.getCacheInfo(station);
        isCached = cacheInfo !== null;
        cacheRange = isCached && typeof window.formatCacheRange === 'function' ? window.formatCacheRange(cacheInfo) : '';
    }
    const cacheClass = isCached ? 'is-cached' : '';

    return '\n' +
        '<div class="station-item' + (isPlaying ? ' playing' : '') + (isCached ? ' cached' : '') + '" ' +
            'id="' + opts.idPrefix + opts.idSuffix + '"' +
            (isCheckedToday ? ' data-tested="true"' : '') +
            ' onclick="' + opts.onclick + '(' + opts.idSuffix + ')">' +
            '<div class="station-icon">' +
                (isValidFavicon(station.favicon)
                    ? '<img src="' + safeFaviconUrl(station.favicon) + '" onerror="this.onerror=null;this.style.display=\'none\'">'
                    : '<img src="app-icon.png" onerror="this.onerror=null;this.style.display=\'none\'">') +
            '</div>' +
            '<div class="station-info">' +
                '<div class="station-name-row">' +
                    '<span class="station-name">' + sName + '</span>' +
                    (clicksFormatted ? '<span class="station-heat">' + heat + clicksFormatted + '</span>' : '') +
                    (tagsText ? '<span class="station-tags">' + tagsText + '</span>' : '') +
                '</div>' +
                '<div class="station-meta">' +
                    (flag ? '<span class="country-tag">' + flag + '</span>' : '') +
                    (sLanguage ? '<span class="meta-lang">🌐 ' + sLanguage + '</span>' : '') +
                    (station.ai_reason ? '<span class="meta-ai-reason">🤖 ' + station.ai_reason.replace(/'/g, '&#39;') + '</span>' : '') +
                    (techInfo ? '<span class="station-codec">' + techInfo + '</span>' : '') +
                    '<span class="station-delay ' + delayClass(delayMs) + '">⏱ ' + (delayMs > 0 ? delayMs + 'ms' : '--ms') + '</span>' +
                    '<span class="station-dot" style="color:' + dotColor + '">' + (dotLabel || '○') + '</span>' +
                    (isCached ? '<span class="station-cached">📦 ' + window.t('downloadedLabel') + '</span>' : '') +
                    (cacheRange ? '<span class="station-cache-range">' + cacheRange + '</span>' : '') +
                '</div>' +
            '</div>' +
            '<button class="cache-btn ' + cacheClass + '" ' +
                'onclick="event.stopPropagation(); ' + opts.cacheBtnOnclick + '" ' +
                'title="' + (isCached ? window.t('cachedManage') : window.t('downloadStationTitle')) + '">' +
                '💾' +
            '</button>' +
            '<button class="favorite-btn' + (opts.isAlreadyFav ? ' is-favorite' : '') + '" ' +
                'onclick="event.stopPropagation(); ' + opts.favBtnHandler + '">' +
                (opts.isAlreadyFav ? '★' : '☆') +
            '</button>' +
        '</div>';
}
window.renderStationItemHTML = renderStationItemHTML;

// ============ 主列表显示 ============

function displayStations(stationList, showMoreButton, forceShow) {
    // 收藏页面不渲染主列表
    if (currentLanguage === 'favorites') return;

    const favSection = document.getElementById('favoritesSection');
    if (favSection && (!Array.isArray(window.favorites) || window.favorites.length === 0)) {
        if (currentLanguage !== 'favorites') {
            favSection.style.display = 'none';
        }
    }

    const listEl = document.getElementById('stationList');
    if (listEl) listEl.style.display = '';

    const audio = document.getElementById('audioPlayer');
    const playIcon = document.getElementById('playIcon');
    const isAudioPlaying = (audio && !audio.paused && !audio.ended) ||
        (playIcon && playIcon.classList.contains('playing'));
    const currentStation = (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length)
        ? window.stations[window.currentStationIndex] : null;

    if (!stationList || stationList.length === 0) {
        listEl.innerHTML = '<div class="error">' + window.t('noStations') + '</div>';
        return;
    }

    let validStations = stationList;

    // 语言筛选
    if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
        const langLower = currentLanguage.toLowerCase();
        validStations = validStations.filter(function(s) {
            if (!s || !s.language) return false;
            return s.language.toLowerCase().includes(langLower);
        });
    }

    // 过滤服务端标记不可用的
    validStations = validStations.filter(function(s) { return s && s.is_active !== false; });

    // 收藏筛选
    if (currentLanguage === 'favorites') {
        var favUrls = new Set();
        window.favorites.forEach(function(f) {
            if (f.url) favUrls.add(f.url);
            if (f.url_resolved) favUrls.add(f.url_resolved);
        });
        validStations = validStations.filter(function(s) {
            return s && (favUrls.has(s.url) || favUrls.has(s.url_resolved));
        });
    }

    // 文字搜索过滤
    if (currentSearchQuery && !_isAISearchMode) {
        var q = currentSearchQuery.toLowerCase();
        validStations = validStations.filter(function(s) {
            return s && (
                (s.name && s.name.toLowerCase().includes(q)) ||
                (s.country && s.country.toLowerCase().includes(q)) ||
                (s.countrycode && s.countrycode.toLowerCase().includes(q)) ||
                (s.state && s.state.toLowerCase().includes(q)) ||
                (s.language && s.language.toLowerCase().includes(q)) ||
                (s.tags && s.tags.toLowerCase().includes(q))
            );
        });
    }

    // 保存当前显示列表供上下首切换
    _currentDisplayList = validStations;

    var html = validStations.map(function(station, index) {
        // 在 stations 数组中找到真实索引
        var realIndex = window.stations.findIndex(function(s) {
            return s && station && (
                (s.url && station.url && s.url === station.url) ||
                (s.url_resolved && station.url_resolved && s.url_resolved === station.url_resolved)
            );
        });
        if (realIndex < 0) realIndex = -1;

        var isFavorited = window.favorites.some(function(f) {
            return f.url === station.url || f.url_resolved === station.url_resolved;
        });

        return renderStationItemHTML(station, {
            idPrefix: 'station-item-',
            idSuffix: realIndex,
            onclick: 'playStation',
            cacheBtnOnclick: 'showCachePicker(event, ' + realIndex + ')',
            homepageArray: 'stations',
            isFav: false,
            favBtnHandler: 'toggleFavorite(' + realIndex + ')',
            isAlreadyFav: isFavorited
        });
    }).join('');

    listEl.innerHTML = html;
    updateHeaderPlaceholder();
    if (Array.isArray(window.favorites) && window.favorites.length > 0) {
        if (typeof window.displayFavorites === 'function') window.displayFavorites();
    }
}
window.displayStations = displayStations;

console.log('[station-renderer.js] 已加载');
