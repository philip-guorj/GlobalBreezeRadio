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

// ============ 本地固化图标（服务端预下载） ============
// 服务端 server/fetch_station_icons.py 预先抓取 favicon 并统一转成 128×128 PNG，
// 按 favicon URL 的确定性哈希命名；前端用同一算法独立算出路径，不依赖后端新增字段，
// 因此 API 数据、localStorage 里的历史缓存对象、内置 JSON 一律生效。
// 依据：模拟 Android WebView 实测客户端直连出图率仅约 57%（wikimedia 等源完全不可达），
// 而服务器侧三出口最优覆盖率 93%。
// 哈希契约已实测：Python 与 Node 在 400 条真实 URL 上 400/400 一致，21147 条零碰撞。
// ⚠️ 改动 _brIconHash 必须同步改 server/icon_fetcher.py 的 icon_hash。
var _FAV_LOCAL_BASE = 'https://breezeradio.com.cn';

function _brIconHash(url) {
    var bytes;
    try {
        bytes = new TextEncoder().encode(url);   // 按 UTF-8 字节迭代，与 Python 对齐
    } catch (e) {
        // 极老 WebView 无 TextEncoder：favicon URL 绝大多数是百分号编码的 ASCII，
        // 按码元取低字节兜底（仅非 ASCII 未经编码时才会与后端不一致）
        bytes = [];
        for (var i = 0; i < url.length; i++) bytes.push(url.charCodeAt(i) & 0xff);
    }
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var j = 0; j < bytes.length; j++) {
        // Math.imul 保证 32 位乘法精确（普通 * 的结果会超出 2^53 而丢精度）
        h1 = Math.imul(h1 ^ bytes[j], 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ bytes[j], 0x811c9dc5) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
}

/**
 * favicon → 本地固化图标 URL；无候选时返回 ''（回落到原有源站链路）。
 * 必须用绝对地址：APK 内页面由本地 bundle 提供（capacitor.config.json 未配 server.url，
 * 页面来自 https://localhost），相对路径 /icons/... 会打到本地包而不是服务器。
 * 跨域 <img> 显示不需要 CORS。
 * SVG 与 worker 的过滤条件保持一致（worker 跳过 SVG，避免必然 404 的额外请求）。
 */
function faviconLocalUrl(favicon) {
    if (!favicon || !/^https?:\/\//i.test(favicon)) return '';
    if (/\.svg($|\?)/i.test(favicon)) return '';
    var h = _brIconHash(favicon);
    return _FAV_LOCAL_BASE + '/icons/' + h.substring(0, 2) + '/' + h + '.png';
}
window.faviconLocalUrl = faviconLocalUrl;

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

function _isSvgFavicon(url) {
    return /\.svg($|\?|#)/i.test(url || '');
}

// SVG favicon 专用：通过服务器代理获取 PNG，转换后缓存为 base64
var _svgIconCache = {};
window._prefetchSvgIcon = function(favicon) {
    if (!favicon || !_isSvgFavicon(favicon)) return Promise.resolve();
    if (_svgIconCache[favicon]) return Promise.resolve(_svgIconCache[favicon]);
    var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
    if (!apiBase) return Promise.resolve();
    // 使用 /proxy/audio 代理获取（带 CORS），然后 canvas 转 base64
    var proxyBase = (window.RadioConfig && window.RadioConfig.cloudProxyUrl)
        || 'https://breezeradio.com.cn/proxy/audio?url=';
    // 备用出口：Render 已于 2026-09 挂起，已替换为 Cloudflare Worker（CF Worker 美国出口）；
    // favicon 场景无需容灾，单点尝试即可
    return new Promise(function(resolve) {
        var img = new Image();
        img.crossOrigin = 'Anonymous';
        img.onload = function() {
            try {
                var c = document.createElement('canvas');
                c.width = 128; c.height = 128;
                var ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0, 128, 128);
                var dataUrl = c.toDataURL('image/png');
                _svgIconCache[favicon] = dataUrl;
                resolve(dataUrl);
                // 刷新页面上所有使用该 favicon 的卡片
                _refreshSvgIconCards(favicon, dataUrl);
            } catch(e) { resolve(''); }
        };
        img.onerror = function() { resolve(''); };
        img.src = proxyBase + encodeURIComponent(favicon);
    });
};
window._prefetchSvgIcon = _prefetchSvgIcon;

function _refreshSvgIconCards(favicon, dataUrl) {
    if (!dataUrl) return;
    var imgs;
    try { imgs = document.querySelectorAll('img[data-fav-svg]'); } catch(e) { return; }
    for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var orig = '';
        try { orig = img.getAttribute('data-fav-orig') || ''; } catch(e) { continue; }
        if (orig !== favicon) continue;
        try { img.src = dataUrl; img.removeAttribute('data-fav-svg'); } catch(e) {}
    }
}

window._faviconImgTag = function(favicon, cls, alt, style) {
    var src = 'app-icon.png';
    var httpSrc = '';
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    var local = faviconLocalUrl(favicon);   // 服务端预下载的固化图标
    var stage = '';
    var remote = false;
    if (local) {
        // 本地图标优先，且【不】受域名拉黑影响：这些源在服务端取得到，只有手机端取不到
        // （i.ibb.co 884台、encrypted-tbn0.gstatic.com 272台 正是被本地黑名单挡住的可取源）
        src = local; stage = 'local'; remote = true;
    } else if (ok && !_favIsFailed(favicon)) {
        // 已知失败源：直接用默认图标，不再发起必然失败的请求
        if (/^http:\/\//i.test(favicon)) httpSrc = favicon;
        src = safeFaviconUrl(favicon); stage = 'origin'; remote = true;
        // SVG favicon：回落到源站会因 CORS 失败，改用服务器代理获取
        if (_isSvgFavicon(favicon)) {
            // 尝试从缓存获取，同时异步预取
            src = _svgIconCache[favicon] || 'app-icon.png';
            stage = 'svg-proxy';
            // 标记为 SVG 来源，便于后续刷新
            var imgAttr = ' data-fav-svg="1"';
            // 异步预取并刷新
            (function(fav) { window._prefetchSvgIcon(fav); })(favicon);
        }
    }
    var html = '<img class="' + (cls || '') + '" src="' + src + '"';
    if (style) html += ' style="' + String(style).replace(/"/g, '&quot;') + '"';
    if (httpSrc) html += ' data-http-src="' + String(httpSrc).replace(/"/g, '&quot;') + '"';
    if (remote) {
        html += ' data-fav-stage="' + stage + '"';
        if (favicon) html += ' data-fav-orig="' + String(favicon).replace(/"/g, '&quot;') + '"';
        html += ' data-fav-ts="' + Date.now() + '"';
        html += ' onload="window._faviconLoadOk && window._faviconLoadOk(this)"';
    }
    html += ' alt="' + (alt || '') + '" loading="lazy" referrerpolicy="no-referrer"';
    html += ' onerror="window._faviconLoadError && window._faviconLoadError(this)">';
    if (remote) _favWatchdogRun();
    return html;
};
window._faviconLoadOk = function(img) {
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
};
/**
 * 图标加载失败时推进到下一级来源；已切换返回 true，无来源可退返回 false。
 * 级联：本地固化图标 → 原 favicon(https) → http 原地址 → 默认图标。
 * 关键：本地图标 404 时【不】拉黑源站域名 —— 源站可能完全正常，只是我们没预下载到，
 * 拉黑会把本来能用的图标一并废掉（这正是原「域名级 24h 拉黑」的副作用来源）。
 */
function _faviconAdvance(img) {
    var stage = '', orig = '';
    try {
        stage = img.getAttribute('data-fav-stage') || '';
        orig = img.getAttribute('data-fav-orig') || '';
    } catch (e) { return false; }

    if (stage === 'local') {
        // 本地无此图标（未预下载/已被清理）→ 退回原有源站链路
        try { img.setAttribute('data-fav-stage', 'origin'); } catch (e) { /* ignore */ }
        var origOk = !!orig && (typeof isValidFavicon !== 'function' || isValidFavicon(orig))
            && !_favIsFailed(orig);
        if (!origOk) return false;
        try {
            img.setAttribute('data-fav-ts', Date.now());
            img.setAttribute('data-fav-start', '');   // 重置挂起计时，按新来源重新计时
        } catch (e) { /* ignore */ }
        try { img.src = safeFaviconUrl(orig); } catch (e) { return false; }
        return true;
    }

    if (stage === 'origin') {
        var http = null, tried = null;
        try {
            http = img.getAttribute('data-http-src');
            tried = img.getAttribute('data-http-tried');
        } catch (e) { /* ignore */ }
        if (!http || tried === '1') return false;
        try {
            img.setAttribute('data-http-tried', '1');
            img.setAttribute('data-fav-ts', Date.now());
            img.setAttribute('data-fav-start', '');
        } catch (e) { /* ignore */ }
        try { img.src = http; } catch (e) { return false; }
        return true;
    }
    return false;
}
window._faviconLoadError = function(img) {
    if (_faviconAdvance(img)) return;   // 还有下一级来源可试
    try { img.onerror = null; } catch (e) { /* ignore */ }
    try { _favMarkFail(img.getAttribute('data-fav-orig') || img.src); } catch (e) { /* ignore */ }
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
    if (img.src) { try { img.src = 'app-icon.png'; } catch (e) {} }
};
// 已存在于 DOM 的 <img> 元素（SPP 主图标/迷你条图标）绑定同一套兜底逻辑
window._faviconBindImg = function(img, favicon) {
    if (!img) return;
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    var local = faviconLocalUrl(favicon);
    var stage = '', startSrc = '';
    if (local) { startSrc = local; stage = 'local'; }
    else if (ok && !_favIsFailed(favicon)) { startSrc = safeFaviconUrl(favicon); stage = 'origin'; }
    try {
        img.onerror = null;
        img.onload = null;
        img.removeAttribute('data-fav-ts');
        img.removeAttribute('data-fav-settled');
        img.removeAttribute('data-http-src');
        img.removeAttribute('data-http-tried');
        img.removeAttribute('data-fav-start');
        img.removeAttribute('data-fav-stage');
    } catch (e) { /* ignore */ }
    if (!startSrc) {
        try { img.src = 'app-icon.png'; } catch (e) { /* ignore */ }
        return;
    }
    try {
        img.setAttribute('data-fav-orig', favicon);
        img.setAttribute('data-fav-stage', stage);
        img.setAttribute('data-fav-ts', Date.now());
        if (/^http:\/\//i.test(favicon)) img.setAttribute('data-http-src', favicon);
        img.onload = function() { try { img.setAttribute('data-fav-settled', '1'); } catch (e) {} };
        img.onerror = function() { window._faviconLoadError(img); };
        img.src = startSrc;
    } catch (e) {
        try { img.src = 'app-icon.png'; } catch (e2) { /* ignore */ }
    }
    _favWatchdogRun();
};
// 统一回退动作：先尝试下一级来源（本地→源站→http），都试过才拉黑该源 + 换默认图标
function _favFallback(img) {
    if (_faviconAdvance(img)) return;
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

// ============================================================
// 图标预取：播放时确保本地图标已就绪（服务端按需生成）
// ============================================================
// 背景：本地图标由服务端按 favicon URL 的 hash 预生成（icon_fetcher.py），
// 前端 _faviconImgTag 直接请求 /icons/xx/hhhh.png，404 再回落源站。批量预生成
// 是周期性的，新收录/冷门台在下次批跑前没有本地图标。此处在用户点击播放时
// 通知服务端"就地生成"，让本台图标尽快本地化（更稳、更快）。

// 并发控制：同一 favicon 只有一个预取请求在飞行中
var _iconPrefetchInFlight = {};

/**
 * 预取电台图标：请求 /api/v1/icon 让服务端确保本地图标存在，成功后刷新当前页卡片。
 * @param {string} favicon - 电台 favicon URL
 * @returns {Promise<void>}
 */
window._prefetchStationIcon = function(favicon) {
    if (!favicon) return Promise.resolve();
    var localUrl = faviconLocalUrl(favicon);   // 前端按同一 hash 算法自算（绝对 URL）
    if (!localUrl) return Promise.resolve();   // svg / 非 http：不适用本地化

    // 已有同 favicon 的预取在飞行中，复用同一个 promise
    if (_iconPrefetchInFlight[favicon]) return _iconPrefetchInFlight[favicon];

    var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
    if (!apiBase) return Promise.resolve();

    var opts = { cache: 'no-store' };
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
        opts.signal = AbortSignal.timeout(4000);
    }
    var promise = fetch(apiBase + '/icon?url=' + encodeURIComponent(favicon), opts)
        .then(function(resp) { return resp.ok ? resp.json() : null; })
        .then(function(data) {
            // 服务端已生成（或本就存在）→ 把当前页该 favicon 的图标切到本地路径
            if (data && data.icon) _refreshIconCardsFor(favicon, localUrl);
        })
        .catch(function() { /* 网络异常/超时：静默，保留原有回落链路 */ })
        .then(function() { delete _iconPrefetchInFlight[favicon]; });

    _iconPrefetchInFlight[favicon] = promise;
    return promise;
};

/**
 * 刷新页面上所有「来源为此 favicon」的图标，切到本地路径。
 * 真实标记：_faviconImgTag 生成的 <img> 带 data-fav-orig（原始 favicon）。
 * 只改 stage/src，后续 onload/onerror 走既有回落链路（本地 404 会自动退回源站）。
 * @param {string} favicon - 原 favicon URL
 * @param {string} localUrl - 本地图标绝对地址
 */
function _refreshIconCardsFor(favicon, localUrl) {
    if (!localUrl) return;
    var imgs;
    try { imgs = document.querySelectorAll('img[data-fav-orig]'); } catch (e) { return; }
    for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var orig = '';
        try { orig = img.getAttribute('data-fav-orig') || ''; } catch (e) { continue; }
        if (orig !== favicon) continue;
        try {
            // 已是本地来源且加载完成，无需重复设置
            if (img.getAttribute('data-fav-stage') === 'local' &&
                img.getAttribute('data-fav-settled') === '1') continue;
            img.setAttribute('data-fav-stage', 'local');
            img.removeAttribute('data-fav-settled');
            img.removeAttribute('data-fav-start');
            img.setAttribute('data-fav-ts', String(Date.now()));
            img.src = localUrl;
        } catch (e) { /* ignore */ }
    }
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
    const url1 = station ? (resolveStreamUrl(station) || '') : '';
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
    _syncPlayingRingOverlay();
}
window.setCardPlayState = setCardPlayState;

// 播放环覆盖层：脱离 <button> 独立挂在 body 上，按播放卡 getBoundingClientRect 定位。
// 彻底规避 Android WebView 对相邻 <button> 的「共享边/批处理」优化——
// 该优化会让右侧邻居盖住播放卡右边框（表现即"仅最右卡片环完整、其余缺右边框"），
// 且 z-index / will-change 在老 WebView 上无法打破批处理。覆盖层不在任何 button 内、
// 不被卡片 overflow 裁剪、z-index 最高，邻居永远盖不到，与 WebView 版本无关。
function _ensurePlayingRingOverlay() {
    var el = document.getElementById('br-playing-ring');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'br-playing-ring';
    el.setAttribute('aria-hidden', 'true');
    // z-index 取 90：高于播放卡(z-index:2)，但低于所有浮层——
    // 吸顶头部 100 / 底部播放栏 9500 / 浮动播放页(SPP) 9800 / 各类弹层 9999~30000。
    // 这样环只叠在卡片上，被 SPP、播放栏、头部、弹层覆盖时自然被遮住，
    // 不会像之前 2147483646 那样凌驾于浮层之上、把环画到浮动播放页上。
    el.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;'
        + 'border:2px solid var(--primary);border-radius:8px;box-sizing:border-box;'
        + 'pointer-events:none;display:none;z-index:90;';
    (document.body || document.documentElement).appendChild(el);
    return el;
}

var _brRingTarget = null;   // 上次命中的播放卡，供逐帧循环复用，避免每帧全量查询

function _findPlayingCard() {
    // 只在「当前活动页容器」内查找，杜绝环跨页覆盖：
    // 所有 .page-container 常驻 DOM（非 active 为 display:none），而分类/推荐/收藏等页
    // 是替换 pageHome.innerHTML 重渲染；若不按活动页收敛，旧页残留坐标会把环叠到新页上。
    var root = document.querySelector('.page-container.active') || document;
    var cards = root.querySelectorAll(
        '.station-card.playing, .recommend-card.playing:not(.peek-card),'
        + ' .search-result-item.playing, .category-card.playing'
    );
    for (var i = 0; i < cards.length; i++) {
        var c = cards[i];
        var r = c.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;   // display:none（非活动页）或未布局
        var cs0 = window.getComputedStyle(c);
        if (cs0.display === 'none' || cs0.visibility === 'hidden') continue;
        return c;
    }
    return null;
}

function _positionPlayingRingOverlay() {
    var el = document.getElementById('br-playing-ring');
    if (!el) return;
    // 复用上次命中的卡片：仍在文档内且仍带 .playing 则直接用，否则重新查找
    if (_brRingTarget) {
        if (!document.body.contains(_brRingTarget) || !_brRingTarget.classList.contains('playing')) {
            _brRingTarget = null;
        }
    }
    if (!_brRingTarget) _brRingTarget = _findPlayingCard();
    var target = _brRingTarget;
    if (!target) { el.style.display = 'none'; return; }
    var rect = target.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) { el.style.display = 'none'; return; }
    var cs = window.getComputedStyle(target);
    // 文档坐标（视口坐标 + 滚动偏移）：覆盖层用 position:absolute 随页面内容原生滚动，
    // 不再依赖 scroll 事件重定位——WebView 的 scroll 事件是异步/合并派发的，
    // 快速滑动时 fixed 覆盖层跟不上卡片而漂移（表现为"环位置滑动"，且漂移期间
    // 会与卡片自带环叠成两个）。绝对定位后由浏览器同帧滚动，零延迟、无漂移。
    var sx = window.pageXOffset || document.documentElement.scrollLeft || 0;
    var sy = window.pageYOffset || document.documentElement.scrollTop || 0;
    el.style.left = (rect.left + sx) + 'px';
    el.style.top = (rect.top + sy) + 'px';
    el.style.width = rect.width + 'px';
    el.style.height = rect.height + 'px';
    el.style.borderRadius = cs.borderTopLeftRadius || '8px';
    el.style.display = 'block';
}

// 触发点：主写入点 + 滚动(capture 捕获任意内部滚动)/缩放/popstate + MutationObserver。
// 关键一：切页时 .playing 由卡片构建函数在拼 HTML 时直接写入、并不走 setCardPlayState，
// 单靠事件会留下旧页坐标（表现即"上一页的环叠到新页"），故监听 innerHTML 替换/class 变化。
// 关键二：页面「回弹」（overscroll/橡皮筋）期间 scrollY 被钳制在边界、不产生 scroll 事件；
// 若回弹是容器 transform 动画，连 style 变更都未必派发 -> 纯事件驱动必然跟不上。
// 因此再挂一条常驻 rAF 循环逐帧跟随，回弹/transform 动画/内部滚动全部覆盖。
var _brRingSyncBound = false;
var _brRingRafPending = false;
var _brRingRafLoopOn = false;
function _scheduleRingSync() {
    if (_brRingRafPending) return;              // 同一帧内的多次变更合并为一次定位
    _brRingRafPending = true;
    requestAnimationFrame(function () {
        _brRingRafPending = false;
        _positionPlayingRingOverlay();
    });
}
// 常驻逐帧跟随：环可见时每帧测量（保证回弹期间零错位）；
// 不可见时降频到约每 30 帧一次，仅用于重新发现新出现的播放卡，空闲开销可忽略。
function _startRingRafLoop() {
    if (_brRingRafLoopOn) return;
    _brRingRafLoopOn = true;
    var n = 0;
    function tick() {
        if (!_brRingRafLoopOn) return;
        var el = document.getElementById('br-playing-ring');
        var visible = el && el.style.display === 'block';
        if (visible || (n % 30 === 0)) _positionPlayingRingOverlay();
        n++;
        requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
}
function _syncPlayingRingOverlay() {
    _ensurePlayingRingOverlay();
    _positionPlayingRingOverlay();
    requestAnimationFrame(_positionPlayingRingOverlay);
    _startRingRafLoop();
    if (_brRingSyncBound) return;
    _brRingSyncBound = true;
    document.addEventListener('scroll', _positionPlayingRingOverlay, true);
    window.addEventListener('resize', _positionPlayingRingOverlay);
    window.addEventListener('popstate', _scheduleRingSync);
    if (window.MutationObserver && document.body) {
        var mo = new MutationObserver(_scheduleRingSync);
        mo.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class']
        });
    }
}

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
        const stationId = station.stationuuid || station.id || resolveStreamUrl(station) || station.name;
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
    // 收藏/排行/推荐页面：不渲染主列表，也不覆盖玩家当前选中的栏目播放列表
    if (_currentPage === 'favorites' || _currentPage === 'ranking' || _currentPage === 'recommend') return;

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

    // 播放列表 = 该栏目完整列表：仅剔除非可用的，不做语言/搜索/收藏筛选（语言由 API 侧控制）。
    // 点列表中任一电台时，这份完整列表即成为播放列表；收藏页整体也是一个列表。
    window._currentListViewStations = stationList.filter(function(s) { return s && s.is_active !== false; });

    // 注意：播放列表(_currentDisplayList)不做语言筛选，直接复制当前栏目(显示列表)的电台，
    // 避免蓝牙 next/prev 换台时被语言二次过滤；语言限制仅在拉取数据时由 API 侧控制。
    // 以下仅保留非语言的可用性/收藏/搜索筛选（仅用于渲染，不影响播放列表）。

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

    // 播放列表 = 当前浏览栏目(主列表类)的完整列表：每次浏览/数据刷新都无条件同步，
    // 保证耳机/蓝牙 next/prev 在该栏目内切换，且切到其它栏目时播放列表也跟随更新（不卡在旧栏目）。
    BRState.setDisplayList(window._currentListViewStations);

    var html = validStations.map(function(station, index) {
        // 在 stations 数组中找到真实索引
        var realIndex = window.stations.findIndex(function(s) {
            return s && station && (
                (s.url && station.url && s.url === station.url) ||
                (s.url_resolved && station.url_resolved && s.url_resolved === station.url_resolved)
            );
        });
        if (realIndex < 0) realIndex = -1;

        var isFavorited = isFavorite(station);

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
        var key = resolveStreamUrl(s) || s.name || i;
        var realIdx = window.stations.findIndex(function(ws) {
            return ws && s && (
                (ws.url && s.url && ws.url === s.url) ||
                (ws.url_resolved && s.url_resolved && ws.url_resolved === s.url_resolved)
            );
        });
        var isFav = isFavorite(s);
        _stationIndexCache.set(key, { realIndex: realIdx >= 0 ? realIdx : -1, isFavorited: isFav });
    }
}

function _getCachedInfo(station) {
    var key = resolveStreamUrl(station) || station.name || '';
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
