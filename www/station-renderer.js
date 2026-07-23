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
    if (!ms || ms === 0) return 'delay-unknown';
    if (ms < delayStats.p33) return 'delay-good';
    if (ms < delayStats.p66) return 'delay-warn';
    return 'delay-bad';
}
window.delayClass = delayClass;

function updateStationHighlight() {
    const playIcon = document.getElementById('playIcon');
    const isReallyPlaying = playIcon && playIcon.classList.contains('playing');

    // 清除所有列表的高亮状态
    document.querySelectorAll('.station-item').forEach(el => {
        el.classList.remove('playing');
    });
    document.querySelectorAll('[id^="station-item-fav-"]').forEach(el => {
        el.classList.remove('playing');
    });
    document.querySelectorAll('.favorite-item').forEach(el => {
        el.classList.remove('playing');
    });
    document.querySelectorAll('.category-card, .recommend-card, .station-card, .search-result-item').forEach(el => {
        el.classList.remove('playing');
    });

    document.querySelectorAll('.station-item').forEach(el => {
        if (el.getAttribute('data-tested') === 'true') {
            el.classList.add('connected');
        } else {
            el.classList.remove('connected');
        }
    });

    // 主列表高亮：station-item-{index}
    if (window.currentStationIndex >= 0 && isReallyPlaying) {
        const el = document.getElementById('station-item-' + window.currentStationIndex);
        if (el) {
            el.classList.add('playing');
        }
    }

    if (!isReallyPlaying) return;

    const currentStation = (window.currentStationIndex >= 0 && window.currentStationIndex < (window.stations || []).length)
        ? window.stations[window.currentStationIndex] : null;
    if (!currentStation) return;

    // 收藏列表高亮：station-item-fav-{favIndex}
    if (Array.isArray(favorites) && favorites.length > 0) {
        for (let i = 0; i < favorites.length; i++) {
            const fav = favorites[i];
            if (fav && (
                (fav.url && currentStation.url && fav.url === currentStation.url) ||
                (fav.url_resolved && currentStation.url_resolved && fav.url_resolved === currentStation.url_resolved)
            )) {
                const el = document.getElementById('station-item-fav-' + i);
                if (el) el.classList.add('playing');
                break;
            }
        }
    }

    // 排行榜高亮：station-item-rank-{idx}
    if (window._rankingData && window._rankingData.length > 0) {
        for (let i = 0; i < window._rankingData.length; i++) {
            const st = window._rankingData[i];
            if (st && (
                (st.url && currentStation.url && st.url === currentStation.url) ||
                (st.url_resolved && currentStation.url_resolved && st.url_resolved === currentStation.url_resolved) ||
                (st.station_id && currentStation.station_uuid && String(st.station_id) === String(currentStation.station_uuid))
            )) {
                const el = document.getElementById('station-item-rank-' + i);
                if (el) el.classList.add('playing');
                break;
            }
        }
    }

    // 推荐列表高亮：station-item-rec-{idx}
    if (window._recommendData && window._recommendData.length > 0) {
        for (let i = 0; i < window._recommendData.length; i++) {
            const st = window._recommendData[i];
            if (st && (
                (st.url && currentStation.url && st.url === currentStation.url) ||
                (st.url_resolved && currentStation.url_resolved && st.url_resolved === currentStation.url_resolved) ||
                (st.station_id && currentStation.station_uuid && String(st.station_id) === String(currentStation.station_uuid)) ||
                (st.id && currentStation.id && st.id === currentStation.id)
            )) {
                const el = document.getElementById('station-item-rec-' + i);
                if (el) el.classList.add('playing');
                break;
            }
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
// 用 ResizeObserver 实时监听头部高度变化，不再依赖单次计算
if (typeof ResizeObserver !== 'undefined') {
    var _headerObserved = false;
    var _startPlaceholderObserver = function() {
        if (_headerObserved) return;
        var header = document.querySelector('.sticky-header');
        if (header) {
            _headerObserved = true;
            new ResizeObserver(function() { updateHeaderPlaceholder(); }).observe(header);
        }
    };
    // 立即启动，同时兜底延迟启动（确保 DOM 就绪）
    _startPlaceholderObserver();
    setTimeout(_startPlaceholderObserver, 500);
} else {
    // 兜底：定时轮询（旧浏览器）
    setInterval(updateHeaderPlaceholder, 2000);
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

    // 更新所有卡片类型（category-card / recommend-card / station-card / search-result-item）的 playing 状态
    var playingUrl = station ? (station.url_resolved || station.url || '') : '';
    document.querySelectorAll('.category-card, .recommend-card, .station-card, .search-result-item').forEach(function(card) {
        var cardUrl = card.getAttribute('data-url') || '';
        if (cardUrl && playingUrl && (cardUrl === playingUrl || cardUrl === station.url || cardUrl === station.url_resolved)) {
            card.classList.add('playing');
        } else {
            card.classList.remove('playing');
        }
    });

    // D1：播放成功后不再自动展开浮动页，改为显示底部迷你滚动条
    // 用户点击 sppMini 可重新展开浮动播放详情页
    if (typeof window.showSppMini === 'function') {
        window.showSppMini();
    }
    // A1：成功连接 → 实时回写延迟/成败到后端（纠正"绿点只增不减"）
    if (typeof window.reportPlayback === 'function') {
        window.reportPlayback(station, (station && station.delay_ms) || 0, true);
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
    // A1：播放失败 → 回写 lastcheckok=false，让绿点实时反映真实不可达
    if (typeof window.reportPlayback === 'function') {
        const st = (window.stations && window.stations[idx]) || (window.favorites && window.favorites[idx]) || null;
        if (st) window.reportPlayback(st, 0, false);
    }
}
window.markStationInvalidIcon = markStationInvalidIcon;

/**
 * 更新当前播放电台的延迟数据显示
 * @param {object} station - 包含最新延迟数据的电台对象
 */
function updateStationDelayDisplay(station) {
    if (!station) return;
    
    var delayMs = station.delay_ms || 0;
    var delayEl = document.querySelector('.station-item.playing .station-delay');
    var dotEl = document.querySelector('.station-item.playing .station-dot');

    // A3：若检测数据已陈旧（>6h），圆点降级为灰，避免"假绿"
    var _isFresh = true;
    if (station.lastchecktime) {
        var _age = Date.now() - new Date(station.lastchecktime + 'Z').getTime();
        _isFresh = _age < 36 * 3600 * 1000;
    }
    var _dotClass = 'dot-gray';
    if (_isFresh && delayMs > 0 && delayMs < delayStats.p33) _dotClass = 'dot-green';
    else if (_isFresh && delayMs >= delayStats.p33 && delayMs < delayStats.p66) _dotClass = 'dot-orange';
    else if (_isFresh && delayMs > 0) _dotClass = 'dot-red';
    else _dotClass = 'dot-gray';

    if (delayEl) {
        // 更新延迟文字
        var delayText = delayMs > 0 ? delayMs + 'ms' : '--ms';
        delayEl.textContent = '⏱ ' + delayText;
        delayEl.className = 'station-delay ' + delayClass(delayMs);
        delayEl.title = window.t('delay') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--');
    }

    if (dotEl) {
        dotEl.className = 'station-dot ' + _dotClass;
    }
    
    console.log('🎨 UI 延迟数据已更新: ' + (delayMs > 0 ? delayMs + 'ms' : '--'));
}
window.updateStationDelayDisplay = updateStationDelayDisplay;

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
 * @param {string} opts.rankPrefix - 排行序号前缀（如 '1.'），渲染在图标左侧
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
    // A3：在线判定窗口放宽至 36h（原为 6h），覆盖更久的实测数据，避免频繁掉灰
    const FRESH_MS = 36 * 3600 * 1000;
    const isFresh = checkAge < FRESH_MS;
    const isOnline = isFresh && (station.lastcheckok === true || station.lastcheckok === 1);
    const isOffline = isFresh && !isOnline;

    let dotColorClass = 'dot-gray';
    let dotLabel = '';
    if (isOnline) {
        // 近 6h 实测在线 → 按延迟着色
        if (delayMs > 0 && delayMs < delayStats.p33) { dotColorClass = 'dot-green'; }
        else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) { dotColorClass = 'dot-orange'; }
        else { dotColorClass = 'dot-red'; }
        dotLabel = '●';
    } else if (isOffline) {
        dotLabel = '●';  // 近6h测过但离线
    } else if (delayMs > 0 && station.lastcheckok === true) {
        // 历史在线但已陈旧（>6h）→ 灰圈，提示"可能可用"而非假绿
        dotColorClass = 'dot-gray'; dotLabel = '○';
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
    let isCaching = false;
    let cacheBtnInitialText = '';
    if (typeof window.getCacheInfo === 'function') {
        cacheInfo = window.getCacheInfo(station);
        isCached = cacheInfo !== null;
        cacheRange = isCached && typeof window.formatCacheRange === 'function' ? window.formatCacheRange(cacheInfo) : '';
    }
    // 检查是否有正在下载的电台
    if (typeof window._brCachingStations === 'object' && window._brCachingStations) {
        const stationId = station.stationuuid || station.id || station.url_resolved || station.url || station.name;
        if (window._brCachingStations[stationId]) {
            isCaching = true;
            // 计算初始进度
            const dl = window._brCachingStations[stationId];
            if (dl.startTime && dl.durationMs) {
                const elapsed = Date.now() - dl.startTime;
                const pct = Math.min(99, Math.max(5, Math.round((elapsed / dl.durationMs) * 100)));
                cacheBtnInitialText = pct + '%';
            }
        }
    }
    const cacheClass = isCached ? 'is-cached' : (isCaching ? 'is-caching' : '');

    var escapedName = sName.replace(/"/g, '&quot;');
    return '\n' +
        '<div class="station-item' + (isPlaying ? ' playing' : '') + (isCached ? ' cached' : '') + (opts.isAlreadyFav ? ' favorited' : '') + '" ' +
            'id="' + opts.idPrefix + opts.idSuffix + '"' +
            (isCheckedToday ? ' data-tested="true"' : '') +
            ' role="button" tabindex="0" ' +
            'aria-label="' + window.t('playStation') + ': ' + escapedName + '" ' +
            'onclick="' + opts.onclick + '(' + opts.idSuffix + ')">' +
            (opts.rankPrefix ? '<span class="station-rank">' + opts.rankPrefix + '</span>' : '') +
            '<div class="station-icon" aria-hidden="true">' +
                (isValidFavicon(station.favicon)
                    ? '<img src="' + safeFaviconUrl(station.favicon) + '" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.onerror=null;this.src=\'app-icon.png\'">'
                    : '<img src="app-icon.png" alt="" loading="lazy">') +
            '</div>' +
            '<div class="station-info">' +
                '<div class="station-name-row">' +
                    '<span class="station-name">' + sName + '</span>' +
                    (clicksFormatted ? '<span class="station-heat" title="' + window.t('clicks') + ': ' + (station.clickcount || 0) + '">' + heat + clicksFormatted + '</span>' : '') +
                    (tagsText ? '<span class="station-tags" title="' + window.t('tags') + ': ' + tagsText.replace(/"/g, ', ') + '">' + tagsText + '</span>' : '') +
                '</div>' +
                '<div class="station-meta">' +
                    (flag ? '<span class="country-tag">' + flag + '</span>' : '') +
                    (sLanguage ? '<span class="meta-lang" title="' + window.t('language') + ': ' + sLanguage + '">🌐 ' + sLanguage + '</span>' : '') +
                    (station.ai_reason ? '<span class="meta-ai-reason" title="' + station.ai_reason.replace(/'/g, '&#39;').replace(/"/g, '&quot;') + '">🤖 ' + station.ai_reason.replace(/'/g, '&#39;') + '</span>' : '') +
                    (techInfo ? '<span class="station-codec" title="' + techInfo + '">' + techInfo + '</span>' : '') +
                    '<span class="station-dot ' + dotColorClass + '" aria-hidden="true" title="' + window.t('delay') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">' + (dotLabel || '●') + '</span>' +
                    (isCached ? '<span class="station-cached">📦 ' + window.t('downloadedLabel') + '</span>' : '') +
                    (cacheRange ? '<span class="station-cache-range" title="' + cacheRange.replace(/"/g, '&quot;') + '">' + cacheRange + '</span>' : '') +
                '</div>' +
            '</div>' +
            '<button class="cache-btn ' + cacheClass + '" ' +
                'onclick="event.stopPropagation(); ' + opts.cacheBtnOnclick + '" ' +
                'title="' + (isCached ? window.t('cachedManage') : (isCaching ? window.t('clickToStop') : window.t('downloadStationTitle'))) + '" ' +
                'aria-label="' + (isCached ? window.t('cachedManage') : window.t('downloadStationTitle')) + '">' +
                cacheBtnInitialText +
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l-1 1v11.5L5.2 12.7l-1 1L12 18.5l7.8-7.8-1-1L13 15.5V4l-1-1z"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>' +
            '</button>' +
            '<button class="favorite-btn' + (opts.isAlreadyFav ? ' is-favorite' : '') + '" ' +
                'onclick="event.stopPropagation(); ' + opts.favBtnHandler + '" ' +
                'aria-label="' + (opts.isAlreadyFav ? window.t('removeFavorite') : window.t('addFavorite')) + '">' +
                (opts.isAlreadyFav ? '★' : '☆') +
            '</button>' +
        '</div>';
}
window.renderStationItemHTML = renderStationItemHTML;

// ============ 主列表显示 ============

function displayStations(stationList, showMoreButton, forceShow) {
    // 收藏/排行/推荐页面不渲染主列表
    if (_currentPage === 'favorites' || currentLanguage === 'ranking' || currentLanguage === 'recommend') return;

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
    if (currentLanguage && currentLanguage !== 'all' && _currentPage !== 'favorites') {
        const langLower = currentLanguage.toLowerCase();
        validStations = validStations.filter(function(s) {
            if (!s || !s.language) return false;
            return s.language.toLowerCase() === langLower;
        });
    }

    // 过滤服务端标记不可用的
    validStations = validStations.filter(function(s) { return s && s.is_active !== false; });

    // 收藏筛选（ranking 已在上面早返回）
    if (_currentPage === 'favorites') {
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
    window._currentDisplayList = validStations;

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
}
window.displayStations = displayStations;

// ============ 虚拟滚动 ============
const VIRTUAL_SCROLL_THRESHOLD = 50;
let _virtualScrollState = null;
// 缓存每个 station 的 realIndex 和 isFavorited，避免每次滚动都遍历查找
let _stationIndexCache = new Map();

function _buildIndexCache(stationList) {
    _stationIndexCache.clear();
    for (var i = 0; i < stationList.length; i++) {
        var s = stationList[i];
        var key = s.url_resolved || s.url || s.name || i;
        var realIdx = window.stations.findIndex(function(ws) {
            return ws && s && (
                (ws.url && s.url && ws.url === s.url) ||
                (ws.url_resolved && s.url_resolved && ws.url_resolved === s.url_resolved)
            );
        });
        var isFav = window.favorites.some(function(f) {
            return f.url === s.url || f.url_resolved === s.url_resolved;
        });
        _stationIndexCache.set(key, { realIndex: realIdx >= 0 ? realIdx : -1, isFavorited: isFav });
    }
}

function _getCachedInfo(station) {
    var key = station.url_resolved || station.url || station.name || '';
    return _stationIndexCache.get(key) || { realIndex: -1, isFavorited: false };
}

function _createSkeletonItems(count) {
    return '<div class="skeleton-container">' +
        Array(count).fill('<div class="skeleton-item skeleton-shimmer"><div class="skeleton-icon"></div><div class="skeleton-lines"><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>').join('') +
        '</div>';
}

function _renderStationRange(stationList, start, end) {
    var html = '';
    for (var i = start; i < end && i < stationList.length; i++) {
        var station = stationList[i];
        var info = _getCachedInfo(station);
        html += renderStationItemHTML(station, {
            idPrefix: 'station-item-',
            idSuffix: info.realIndex,
            onclick: 'playStation',
            cacheBtnOnclick: 'showCachePicker(event, ' + info.realIndex + ')',
            homepageArray: 'stations',
            isFav: false,
            favBtnHandler: 'toggleFavorite(' + info.realIndex + ')',
            isAlreadyFav: info.isFavorited
        });
    }
    return html;
}

function _initVirtualScroll(stationList) {
    // 预构建索引缓存
    _buildIndexCache(stationList);

    if (_virtualScrollState) {
        _virtualScrollState.stationList = stationList;
        _virtualScrollState.visibleStart = -1;
        _virtualScrollState.visibleEnd = -1;
        _virtualScrollState.container.scrollTop = 0;
        _renderVirtualScroll();
        return;
    }

    var listEl = document.getElementById('stationList');
    if (!listEl) return;

    // 用 wrapper 包裹，固定高度实现滚动
    var wrapper = document.createElement('div');
    wrapper.style.cssText = 'position:relative;overflow-y:auto;-webkit-overflow-scrolling:touch;';
    wrapper.id = 'virtualScrollWrapper';
    wrapper.style.height = Math.min(window.innerHeight * 0.7 + 160, 760) + 'px';

    var parent = listEl.parentNode;
    parent.insertBefore(wrapper, listEl);
    wrapper.appendChild(listEl);

    _virtualScrollState = {
        container: wrapper,
        listEl: listEl,
        stationList: stationList,
        itemHeight: 80, // 实际 station-item 高度约 80px（含 padding 和 gap）
        bufferSize: 15,
        visibleStart: -1,
        visibleEnd: -1
    };

    // 用 passive 监听提升滚动性能
    wrapper.addEventListener('scroll', _onVirtualScroll, { passive: true });
    window.addEventListener('resize', _onVirtualScroll, { passive: true });

    _renderVirtualScroll();
}

// 防抖：滚动停止后再渲染
let _scrollTimer = null;
function _onVirtualScroll() {
    if (_scrollTimer) clearTimeout(_scrollTimer);
    _scrollTimer = setTimeout(function() {
        _renderVirtualScroll();
        _scrollTimer = null;
    }, 16); // ~60fps
}

function _renderVirtualScroll() {
    var vs = _virtualScrollState;
    if (!vs) return;
    var list = vs.stationList;
    if (!list || list.length === 0) return;

    var scrollTop = vs.container.scrollTop;
    var viewportHeight = vs.container.clientHeight;
    if (viewportHeight <= 0) return;

    var startIdx = Math.max(0, Math.floor(scrollTop / vs.itemHeight) - vs.bufferSize);
    var endIdx = Math.min(list.length, Math.ceil((scrollTop + viewportHeight) / vs.itemHeight) + vs.bufferSize);

    if (startIdx === vs.visibleStart && endIdx === vs.visibleEnd) return;

    vs.visibleStart = startIdx;
    vs.visibleEnd = endIdx;

    var html = _renderStationRange(list, startIdx, endIdx);
    vs.listEl.innerHTML = html;

    // 用 padding 模拟滚动空间
    var paddingTop = startIdx * vs.itemHeight;
    var paddingBottom = (list.length - endIdx) * vs.itemHeight;
    vs.listEl.style.paddingTop = paddingTop + 'px';
    vs.listEl.style.paddingBottom = paddingBottom + 'px';
}

function _destroyVirtualScroll() {
    if (_virtualScrollState) {
        if (_scrollTimer) { clearTimeout(_scrollTimer); _scrollTimer = null; }
        var wrapper = _virtualScrollState.container;
        var listEl = _virtualScrollState.listEl;
        if (wrapper && listEl && wrapper.parentNode) {
            wrapper.parentNode.insertBefore(listEl, wrapper);
            wrapper.remove();
        }
        _virtualScrollState = null;
    }
    _stationIndexCache.clear();
}

// ============ 全局长按/双击收藏（委托到 .station-item） ============
(function() {
    var _longTimer = null;
    var _longTarget = null;
    var _isLongPressed = false;

    function _getStationIdx(el) {
        var id = el.id || '';
        var m = id.match(/^station-item-(\d+)$/);
        return m ? parseInt(m[1]) : -1;
    }

    document.addEventListener('dblclick', function(e) {
        var item = e.target.closest('.station-item');
        if (!item) return;
        var idx = _getStationIdx(item);
        if (idx >= 0 && typeof window.toggleFavorite === 'function') {
            e.preventDefault();
            window.toggleFavorite(idx);
        }
    }, true);

    document.addEventListener('touchstart', function(e) {
        // 每次新触摸开始时清除长按标记（防止 WebView 长按后 click 不触发导致锁死）
        _isLongPressed = false;
        var item = e.target.closest('.station-item');
        if (!item) return;
        _longTarget = item;
        _longTimer = setTimeout(function() {
            if (_longTarget === item) {
                _isLongPressed = true;
                if (navigator.vibrate) navigator.vibrate(15);
                var idx = _getStationIdx(item);
                if (idx >= 0 && typeof window.toggleFavorite === 'function') {
                    window.toggleFavorite(idx);
                }
            }
            _longTimer = null;
            _longTarget = null;
        }, 500);
    }, { passive: true, capture: true });

    document.addEventListener('touchend', function(e) {
        if (_longTimer) { clearTimeout(_longTimer); _longTimer = null; }
        _longTarget = null;
        // 长按期间抬起手指 → 尝试阻止浏览器合成 click（并非所有浏览器都响应）
        if (_isLongPressed) {
            try { e.preventDefault(); } catch(ex) {}
        }
    }, { capture: true });

    document.addEventListener('touchmove', function(e) {
        if (_longTimer) { clearTimeout(_longTimer); _longTimer = null; }
        _longTarget = null;
    }, true);

    // 拦截 click：长按后不再响应 click 播放
    document.addEventListener('click', function(e) {
        if (_isLongPressed) {
            e.preventDefault();
            e.stopPropagation();
            _isLongPressed = false;
            return false;
        }
    }, true);
})();

console.log('[station-renderer.js] 已加载');
