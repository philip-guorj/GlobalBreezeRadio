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

/**
 * favicon 图标 <img> 标签生成（https 优先，http-only 站点失败后自动回退 http 原地址，
 * 最终兜底 app-icon.png）。
 * 背景：safeFaviconUrl 强制把 http 转 https，服务器全库里 http-only 的冷门台
 * favicon（尤其搜索新增的电台）会永远加载失败而显示默认图标。
 */
// ============ favicon 兜底（默认图标回退） ============
// 场景：部分电台 favicon 源站被 Cloudflare 保护，图片请求返回「挑战页 HTML」而非图片。
// 浏览器对非图片响应会触发 <img> 的 error → 回退 app-icon.png；但请求被边缘挂起时
// onerror 永不触发，图标会永久空白 → 故增加超时兜底；失败源域名缓存 24h，
// 避免同一台反复发起必然失败的请求（每次都触发一轮挑战，加剧网络与体验损耗）。
var _FAV_FAIL_LSKEY = '_brFavFailDomains';
var _FAV_HANG_TIMEOUT = 8000;   // 挂起判定阈值（ms）
var _favFailDomains = null;     // { domain: expireTs }
var _favWatchdog = 0;

function _favDomain(url) {
    var m = /^https?:\/\/([^\/:?#]+)/i.exec(url || '');
    return m ? m[1].toLowerCase() : '';
}
function _favFailMap() {
    if (_favFailDomains) return _favFailDomains;
    _favFailDomains = {};
    try {
        var raw = localStorage.getItem(_FAV_FAIL_LSKEY);
        if (raw) {
            var obj = JSON.parse(raw), now = Date.now(), alive = {};
            for (var d in obj) { if (obj[d] > now) alive[d] = obj[d]; }
            _favFailDomains = alive;
        }
    } catch (e) { /* 隐私模式等场景降级为内存态 */ }
    return _favFailDomains;
}
function _favMarkFail(url) {
    var d = _favDomain(url);
    if (!d) return;
    var map = _favFailMap();
    map[d] = Date.now() + 24 * 3600 * 1000;
    try { localStorage.setItem(_FAV_FAIL_LSKEY, JSON.stringify(map)); } catch (e) { /* ignore */ }
}
function _favIsFailed(url) {
    var d = _favDomain(url);
    return !!(d && _favFailMap()[d]);
}
window._faviconMarkFail = _favMarkFail;
window._faviconIsFailed = _favIsFailed;

window._faviconImgTag = function(favicon, cls, alt, style) {
    var src = 'app-icon.png';
    var httpSrc = '';
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    // 已知失败源：直接用默认图标，不再发起必然失败的请求
    if (ok && _favIsFailed(favicon)) ok = false;
    if (ok) {
        if (/^http:\/\//i.test(favicon)) httpSrc = favicon;
        src = safeFaviconUrl(favicon);
    }
    var html = '<img class="' + (cls || '') + '" src="' + src + '"';
    if (style) html += ' style="' + String(style).replace(/"/g, '&quot;') + '"';
    if (httpSrc) html += ' data-http-src="' + String(httpSrc).replace(/"/g, '&quot;') + '"';
    if (ok) {
        html += ' data-fav-orig="' + String(favicon).replace(/"/g, '&quot;') + '"';
        html += ' data-fav-ts="' + Date.now() + '"';
        html += ' onload="window._faviconLoadOk && window._faviconLoadOk(this)"';
    }
    html += ' alt="' + (alt || '') + '" loading="lazy" referrerpolicy="no-referrer"';
    html += ' onerror="window._faviconLoadError && window._faviconLoadError(this)">';
    if (ok) _favWatchdogRun();
    return html;
};
window._faviconLoadOk = function(img) {
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
};
window._faviconLoadError = function(img) {
    try {
        var http = img.getAttribute('data-http-src');
        if (http && img.getAttribute('data-http-tried') !== '1') {
            img.setAttribute('data-http-tried', '1');
            img.src = http;
            return;
        }
    } catch (e) { /* 忽略属性操作异常 */ }
    try { img.onerror = null; } catch (e) { /* ignore */ }
    try { _favMarkFail(img.getAttribute('data-fav-orig') || img.src); } catch (e) { /* ignore */ }
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
    if (img.src) { try { img.src = 'app-icon.png'; } catch (e) {} }
};
// 已存在于 DOM 的 <img> 元素（SPP 主图标/迷你条图标）绑定同一套兜底逻辑
window._faviconBindImg = function(img, favicon) {
    if (!img) return;
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    if (ok && _favIsFailed(favicon)) ok = false;
    try {
        img.onerror = null;
        img.onload = null;
        img.removeAttribute('data-fav-ts');
        img.removeAttribute('data-fav-settled');
        img.removeAttribute('data-http-src');
        img.removeAttribute('data-http-tried');
        img.removeAttribute('data-fav-start');
    } catch (e) { /* ignore */ }
    if (!ok) {
        try { img.src = 'app-icon.png'; } catch (e) { /* ignore */ }
        return;
    }
    try {
        img.setAttribute('data-fav-orig', favicon);
        img.setAttribute('data-fav-ts', Date.now());
        if (/^http:\/\//i.test(favicon)) img.setAttribute('data-http-src', favicon);
        img.onload = function() { try { img.setAttribute('data-fav-settled', '1'); } catch (e) {} };
        img.onerror = function() { window._faviconLoadError(img); };
        img.src = safeFaviconUrl(favicon);
    } catch (e) {
        try { img.src = 'app-icon.png'; } catch (e2) { /* ignore */ }
    }
    _favWatchdogRun();
};
// 统一回退动作：落定标记 + 拉黑该源 + 换默认图标
function _favFallback(img) {
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
    try { _favMarkFail(img.getAttribute('data-fav-orig') || img.src); } catch (e) { /* ignore */ }
    try { img.onerror = null; } catch (e) { /* ignore */ }
    try { img.src = 'app-icon.png'; } catch (e) { /* ignore */ }
}
// 图片是否已进入（或接近）视口。
// 可见的 lazy 图会被浏览器立即发起请求，因此可用可见性作为「请求是否已发起」的判据；
// 视口外被 lazy 正常推迟的图不应计时，否则长列表滚动后图标会集体变成默认图。
function _favInView(img) {
    try {
        var r = img.getBoundingClientRect();
        if (!r.width && !r.height) return false;      // display:none 等未参与渲染
        var vh = window.innerHeight || 0;
        var vw = window.innerWidth || 0;
        if (!vh && !vw) return true;                  // 视口不可测量时保守视为可见
        var m = 200;                                  // 与 lazy 预加载边距保持一致
        return r.bottom > -m && r.top < vh + m && r.right > -m && r.left < vw + m;
    } catch (e) {
        return true;
    }
}
// 挂起看门狗：仅当页面上存在未 settle 的 favicon <img> 时运行，全部落定即自行停止。
// 计时基准是「真正发起请求的时刻」而非元素创建时刻——否则 loading="lazy" 且位于
// 视口外的图标（根本还没发请求）会被误判为挂起，长列表滚动后图标会集体变默认图。
// 注意：不能用 currentSrc 判断"请求是否已发起"——它只在响应头到达后才有值，而挂起源
// （Cloudflare 边缘不响应）永远不回响应头，currentSrc 恒为空，会导致挂起永不被判定。
function _favWatchdogTick() {
    var imgs = document.querySelectorAll('img[data-fav-ts]:not([data-fav-settled])');
    if (!imgs.length) { clearInterval(_favWatchdog); _favWatchdog = 0; return; }
    var now = Date.now();
    for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        if (img.complete) {
            if (img.naturalWidth > 0) {
                try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
            } else {
                _favFallback(img);      // 已完成但无像素：失败而 error 未触发
            }
            continue;
        }
        // 请求已发起（currentSrc 有值，说明响应已到）或图片可见（浏览器会立刻请求）才计时；
        // 视口外的 lazy 图请求尚未发起，不计时。
        if (!img.currentSrc && !_favInView(img)) continue;
        var start = parseInt(img.getAttribute('data-fav-start'), 10);
        if (!start) {
            try { img.setAttribute('data-fav-start', now); } catch (e) { /* ignore */ }
            continue;
        }
        if (now - start < _FAV_HANG_TIMEOUT) continue;
        _favFallback(img);              // 发起请求后超时未落定：判定为挂起
    }
}
function _favWatchdogRun() {
    if (_favWatchdog) return;
    if (typeof setInterval !== 'function') return;
    _favWatchdog = setInterval(_favWatchdogTick, 2000);
}

// 延迟等级（基于服务端下发的动态百分位阈值）
function delayClass(ms) {
    if (!ms || ms === 0) return 'delay-unknown';
    if (ms < delayStats.p33) return 'delay-good';
    if (ms < delayStats.p66) return 'delay-warn';
    return 'delay-bad';
}
window.delayClass = delayClass;

// 当前播放电台的权威引用（与推荐页走马灯 _peekIsPlaying 同源，避免两套判定不一致）
function playingStationRef() {
    const br = window.__BR;
    if (br && br._currentPlayingStation) return br._currentPlayingStation;
    if (window.currentStationIndex >= 0 && (window.stations || [])[window.currentStationIndex]) {
        return window.stations[window.currentStationIndex];
    }
    return null;
}
window.playingStationRef = playingStationRef;

// 卡片类（分类卡/推荐卡/搜索卡）播放态的唯一写入点。
// state: 'playing'（已起播）| 'connecting'（点击后等待起播，乐观反馈）| 'paused'（当前台被暂停）| 'none'（全部清除）
// 只改动 data-url 命中的卡片，不做"先全清再加回"的两段式操作。
function setCardPlayState(station, state) {
    state = state || 'none';
    const url1 = station ? (station.url_resolved || station.url || '') : '';
    const url2 = station ? (station.url || '') : '';
    const cards = document.querySelectorAll('.category-card, .recommend-card, .station-card, .search-result-item');
    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const cardUrl = card.getAttribute('data-url') || '';
        const hit = !!(cardUrl && ((url1 && cardUrl === url1) || (url2 && cardUrl === url2)));
        const playing = hit && state === 'playing';
        const connecting = hit && state === 'connecting';
        const paused = hit && state === 'paused';
        if (card.classList.contains('playing') !== playing) card.classList.toggle('playing', playing);
        if (card.classList.contains('connecting') !== connecting) card.classList.toggle('connecting', connecting);
        if (card.classList.contains('paused') !== paused) card.classList.toggle('paused', paused);
    }
}
window.setCardPlayState = setCardPlayState;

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
    document.querySelectorAll('.station-item').forEach(el => {
        if (el.getAttribute('data-tested') === 'true') {
            el.classList.add('connected');
        } else {
            el.classList.remove('connected');
        }
    });

    // 卡片类播放态统一交给 setCardPlayState（含走马灯卡片）。
    // 这里原本"全清 .recommend-card 后只加回 station-item-*"会把推荐页跑马灯卡片的 .playing 抹掉，
    // 且推荐页并没有 station-item-rec-* 节点，等于清掉后再也加不回来。
    setCardPlayState(isReallyPlaying ? playingStationRef() : null, isReallyPlaying ? 'playing' : 'none');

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
    setCardPlayState(station, 'playing');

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
        var activeDl = window._brCachingStations[stationId] || null;
        if (!activeDl) {
            // 检查多段下载 key（stationId_dl_N）
            for (var ck in window._brCachingStations) {
                if (ck.startsWith(stationId + '_dl_')) { activeDl = window._brCachingStations[ck]; break; }
            }
        }
        if (activeDl) {
            isCaching = true;
            // 计算初始进度
            if (activeDl.startTime && activeDl.durationMs) {
                const elapsed = Date.now() - activeDl.startTime;
                const pct = Math.min(99, Math.max(5, Math.round((elapsed / activeDl.durationMs) * 100)));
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
                window._faviconImgTag(station.favicon, '', '') +
            '</div>' +
            '<div class="station-info">' +
                '<div class="station-name-row">' +
                    '<span class="station-name" title="' + sName + '">' + sName + '</span>' +
                    (clicksFormatted ? '<span class="station-heat" title="' + window.t('clicks') + ': ' + (station.clickcount || 0) + '">' + heat + clicksFormatted + '</span>' : '') +
                '</div>' +
                '<div class="station-meta">' +
                    (flag ? '<span class="country-tag">' + flag + '</span>' : '') +
                    (sLanguage ? '<span class="meta-lang" title="' + window.t('language') + ': ' + sLanguage + '">🌐 ' + sLanguage + '</span>' : '') +
                    (station.ai_reason ? '<span class="meta-ai-reason" title="' + station.ai_reason.replace(/'/g, '&#39;').replace(/"/g, '&quot;') + '">🤖 ' + station.ai_reason.replace(/'/g, '&#39;') + '</span>' : '') +
                    '<span class="station-dot ' + dotColorClass + '" aria-hidden="true" title="' + window.t('delay') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">' + (dotLabel || '●') + '</span>' +
                    (isCached ? '<span class="station-cached">📦 ' + window.t('downloadedLabel') + '</span>' : '') +
                    (cacheRange ? '<span class="station-cache-range" title="' + cacheRange.replace(/"/g, '&quot;') + '">' + cacheRange + '</span>' : '') +
                '</div>' +
            '</div>' +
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
            return s.language.toLowerCase().indexOf(langLower) !== -1;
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


console.log('[station-renderer.js] 已加载');
