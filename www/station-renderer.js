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

// 服务端按需图标代理：未命中本地缓存时，统一经 /proxy/icon 抓取+落盘（落盘路径同静态
// /icons/<hash>.png），客户端不再直连电台源站（移动端直连出图率仅 ~57%）。
function _iconProxyUrl(favicon) {
    return _FAV_LOCAL_BASE + '/proxy/icon?url=' + encodeURIComponent(favicon);
}

// SVG 台标专用通道：icon_fetcher 按设计跳过 SVG（不落静态 PNG），/proxy/icon 会 404；
// 但 /proxy/audio 的代理链带 SVG→PNG 栅格化（实测 200 image/png），与通知栏 canvas
// 通道同源。页面/迷你栏此前对 SVG 直接落 app-icon.png 再异步栅格化，而刷新逻辑按
// data-fav-svg 找图、标签却没设该属性 → 栅格化完成后永不回填，表现为「页面兜底图、
// 通知栏正常」（如 NPO Radio 1 的 .svg 台标）。
function _iconRasterUrl(favicon) {
    var base = (window.RadioConfig && window.RadioConfig.cloudProxyUrl)
        || 'https://breezeradio.com.cn/proxy/audio?url=';
    return base + encodeURIComponent(favicon);
}

/**
 * 空 favicon 台的兜底候选序列（与原生通知栏 stationIconCandidates 同一真源）：
 * 字段为空时页面此前直接落 app-icon.png，而通知栏能按「<域名>/favicon.ico」猜测取到台标
 * （如德云社相声合集）。这里复用同一候选序列经 /proxy/icon 抓取+落盘（落盘后静态直出），
 * 页面与通知栏同源。
 * P2-⑤ 扩充：favicon 字段非空但源死（源站 404/被拉黑）时，同样补「域根 /favicon.ico」
 * （homepage 域优先、流域其次）——此前只有空字段台有猜测候选，死源台直接落默认图标。
 * 空字段台的域根猜测已含在原生候选序列里，去重后自然不重复。station 不可用时返回 []。
 */
function _faviconGuessCands(favicon, station) {
    if (!station) return [];
    var covered = faviconLocalUrl(favicon);   // local 阶段已覆盖的来源，去重
    var out = [];
    var push = function (c) {
        if (!c || c === favicon || c === covered) return;
        if (out.indexOf(c) === -1) out.push(c);
    };
    if (typeof window._stationIconCandidates === 'function') {
        var ic = null;
        try { ic = window._stationIconCandidates(station); } catch (e) { ic = null; }
        if (ic && ic.cands) {
            for (var i = 0; i < ic.cands.length && out.length < 3; i++) push(ic.cands[i]);
        }
    }
    if (out.length < 3) {
        var hosts = [];
        var homeUrl = station.homepage || '';
        var srcUrl = station.url_resolved || station.url || '';
        var mh = /^https?:\/\/([^\/:?#]+)/i.exec(homeUrl || '');
        if (mh) hosts.push(mh[1]);
        var ms = /^https?:\/\/([^\/:?#]+)/i.exec(srcUrl || '');
        if (ms && hosts.indexOf(ms[1]) === -1) hosts.push(ms[1]);
        for (var hi = 0; hi < hosts.length && out.length < 3; hi++) {
            push('https://' + hosts[hi] + '/favicon.ico');
        }
    }
    return out;
}
// 从 data-fav-cands 读回候选数组（encodeURIComponent 后以 '|' 连接，| 本身被编码为 %7C，不冲突）
function _favParseCands(img) {
    var raw = '';
    try { raw = img.getAttribute('data-fav-cands') || ''; } catch (e) { return []; }
    if (!raw) return [];
    var parts = raw.split('|');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
        try { out.push(decodeURIComponent(parts[i])); } catch (e) { out.push(parts[i]); }
    }
    return out;
}

/**
 * favicon 图标 <img> 标签生成（https 优先，http-only 站点失败后自动回退 http 原地址，
 * 最终兜底 APP 图标（2026-11-08 用户指定：无图标台不再出字母图标）。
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
    // 本站 origin（本地固化图标 /icons/、代理 /proxy/icon）永不拉黑：本地 404 只代表未预下载，
    // 拉黑会废掉全站其他台的服务端按需代理（级联在 advance 阶段就被 _favIsFailed 拦死）
    try { if (typeof location !== 'undefined' && location.host && d === location.host.toLowerCase()) return; } catch (e) {}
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

/**
 * 台是否带「真实图标 URL」（http(s) 且过无效源过滤）：
 * 这类台的「无图标」结论可能被瞬态抓取失败推翻 → 'mono' 陈旧锁不得采信、
 * 也不得新写（字母图标覆盖原台标、一锁 7 天的修复点）。
 */
function _favHasRealIcon(favicon) {
    return !!favicon && (typeof isValidFavicon === 'function' ? isValidFavicon(favicon) : /^https?:\/\//.test(favicon));
}

// ===== 无图标台后台升级（秒显 APP 图标、不空白不卡顿）=====
// 空 favicon 字段台：卡片 <img> 先渲 APP 图标（0ms 出图；2026-11-08 用户指定不再出字母图标），
// 不再首帧即拉猜测候选的 /proxy/icon（服务端抓取，秒级甚至挂到看门狗）。
// 候选抓取走后台探测（P2-⑤：favicon-resolver.js 限并发池，≤4 台并行、每级 4s 短超时）；
// 成功后把该台所有已上屏的兜底图标"升级"成真台标（服务端已落盘，静态直出快）；
// 全败停留 APP 图标并写 7 天 'mono' 记忆（下次渲染直接 APP 图标、不再重探/反复 404）——
// 仅有真实图标 URL 的台不写（瞬态抓取失败不得覆盖原台标，下次渲染重走正常链路）；
// 已知好来源写 30 天记忆，下次渲染直接出真台标。
var _favBgRunning = {};
var _favBgResults = {};
function _favBgKey(station) {
    if (!station) return '';
    return String(station.station_uuid || station.id
        || ((station.url || station.url_resolved || '') + '|' + (station.name || station.station_name || '')));
}
window._favBgKeyOf = _favBgKey; // 1410：供极简页大图标打 bgkey 进入同步链
function _favBgApplyToKey(key) {
    try {
        var imgs = document.querySelectorAll('img[data-fav-bgkey="' + key + '"]');
        for (var j = 0; j < imgs.length; j++) {
            var im = imgs[j];
            if (im.getAttribute('data-fav-settled') === '1') continue;
            im.src = _favBgResults[key];
            im.setAttribute('data-fav-settled', '1');
        }
    } catch (e) { /* ignore */ }
}
/**
 * 后台探测候选（P2-⑤：记忆先行 → 全局限并发池探测）：
 * 记忆命中真来源 → 直接升级全页该台图标；命中 'mono'（已知无图标）→ 首帧已是 APP 图标，不探；
 * 未命中 → 入限并发探测池（任务内候选串行、每级 4s 超时），成功写 30 天记忆 + 升级，
 * 全败写 7 天 'mono' 记忆（仅有真实图标 URL 的台不写：瞬态失败不得覆盖原台标）。
 */
window._faviconBgStart = function(favicon, station) {
    var key = _favBgKey(station);
    if (!key || _favBgRunning[key]) return;
    if (window._BRFavMem) {
        var mem = window._BRFavMem.get(key);
        if (mem) {
            if (mem.v === 'mono') return;
            _favBgResults[key] = mem.v;
            _favBgApplyToKey(key);
            return;
        }
    }
    var cands = _faviconGuessCands(favicon, station);
    if (!cands.length) return;
    _favBgRunning[key] = true;
    if (!window._BRFavProbe) { _favBgRunning[key] = false; return; }
    window._BRFavProbe.enqueue(key, cands,
        function (url) {
            _favBgRunning[key] = false;
            _favBgResults[key] = url;
            try { if (window._BRFavMem) window._BRFavMem.set(key, url); } catch (e) { /* ignore */ }
            _favBgApplyToKey(key);
        },
        function () {
            _favBgRunning[key] = false;
            try { if (window._BRFavMem && !_favHasRealIcon(favicon)) window._BRFavMem.set(key, 'mono'); } catch (e) { /* ignore */ }
        });
};
/** 带 data-fav-bgkey 的 <img> 完成首帧后调用：后台升级已到货则直接换真台标 */
window._faviconBgApplyToImg = function(img) {
    if (!img) return;
    try {
        var key = img.getAttribute('data-fav-bgkey') || '';
        if (key && _favBgResults[key] && img.getAttribute('data-fav-settled') !== '1') _favBgApplyToKey(key);
    } catch (e) { /* ignore */ }
};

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

window._faviconImgTag = function(favicon, cls, alt, style, station) {
    var src = 'app-icon.png';
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    var local = faviconLocalUrl(favicon);   // 服务端预下载的固化图标
    var stage = '';
    var remote = false;
    var cands = [];
    var bgKey = '';
    var memHit = '';
    var memMono = false;
    try { bgKey = _favBgKey(station); } catch (e) { bgKey = ''; }
    if (bgKey && window._BRFavMem) {
        var _mem = window._BRFavMem.get(bgKey);
        if (_mem) {
            if (_mem.v === 'mono') memMono = true;
            else if (!/^(data:|blob:)/.test(_mem.v)) memHit = _mem.v;
            else {   // 污染记忆：monogram dataURL 曾被误记为真源 → 删除重走正常链路
                try { window._BRFavMem.del(bgKey); } catch (e) { /* ignore */ }
            }
        }
    }
    if (memMono && _favHasRealIcon(favicon)) {
        // 真实图标台：'mono' 陈旧锁（瞬态抓取失败时的全源失败结论）不采信——
        // 删锁重走正常链路（本地固化 → 按需代理），成功后 30 天真源记忆覆盖
        memMono = false;
        try { if (window._BRFavMem) window._BRFavMem.del(bgKey); } catch (e) { /* ignore */ }
    }
    if (memHit) {
        // P2-⑤ 记忆命中：上一轮最终来源（已落盘的本地静态图标）→ 直出，不重探不 404
        src = memHit; stage = 'mem'; remote = true;
    } else if (memMono) {
        // P2-⑤ 记忆已确认「无图标」（上一轮全来源失败，7 天记忆）→ 直接 monogram 首帧（秒显、零网络），
        // 整条失败链（local 404 / proxy 404 / 候选 404）全部不重放 → 失败台不再反复 404。
        // 2026-11-28（B 档出图率）：终态从 APP 图标改为首字 monogram（台名首字+渐变，确定性生成），
        // 让无图台也有辨识度；后台探测 7 天 TTL 过期后重探，拿到真台标仍会升级。
        var _mnM = _favStationName(station);
        var _monoM = (_mnM && typeof window._favMonoDataUrl === 'function') ? window._favMonoDataUrl(_mnM) : '';
        src = _monoM || 'app-icon.png';
        // 不启动后台探测：结论在记忆里，7 天 TTL 过期后自动重探
    } else if (local) {        // 本地已缓存图标优先（nginx 静态直出，命中即返回）
        src = local; stage = 'local'; remote = true;
    } else if (ok && !_favIsFailed(favicon)) {
        // 未命中本地缓存：统一走服务端按需代理（/proxy/icon 抓取+转PNG+落盘，
        // 落盘路径与静态 /icons/<hash>.png 一致，之后直出静态，客户端不再直连源站）
        if (_isSvgFavicon(favicon)) {
            // SVG：走 /proxy/audio 栅格化通道（服务端转 PNG，实测 200），与通知栏一致
            src = _iconRasterUrl(favicon);
            stage = 'svg-proxy';
        } else {
            src = _iconProxyUrl(favicon); stage = 'proxy';
        }
        remote = true;
    } else if ((cands = _faviconGuessCands(favicon, station)).length) {
        // 空 favicon 台 / 死源台：先秒显 monogram（0ms、不空白、有辨识度）；
        // 候选后台探测（限并发池 + 每级 4s 短超时），成功"升级"成真台标；
        // 全败停留 monogram + 'mono' 记忆（下次渲染不再重探）。
        // 2026-11-28（B 档出图率）：首帧从 APP 图标改为首字 monogram
        var _mnC = _favStationName(station);
        var _monoC = (_mnC && typeof window._favMonoDataUrl === 'function') ? window._favMonoDataUrl(_mnC) : '';
        src = _monoC || 'app-icon.png';
        if (bgKey) window._faviconBgStart(favicon, station);
    }
    var html = '<img class="' + (cls || '') + '" src="' + src + '"';
    if (style) html += ' style="' + String(style).replace(/"/g, '&quot;') + '"';
    if (remote) {
        if (!cands.length) cands = _faviconGuessCands(favicon, station);   // P2-⑤：死源台的回退候选
        html += ' data-fav-stage="' + stage + '"';
        if (favicon) html += ' data-fav-orig="' + String(favicon).replace(/"/g, '&quot;') + '"';
        if (cands.length) html += ' data-fav-cands="' + cands.map(function (u) { return encodeURIComponent(u); }).join('|') + '"';
        html += ' data-fav-ts="' + Date.now() + '"';
    }
    if (bgKey) html += ' data-fav-bgkey="' + bgKey + '"';
    var _monoName = _favStationName(station);
    if (_monoName) html += ' data-fav-mono="' + _monoName.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"';
    if (remote) {
        html += ' onload="window._faviconLoadOk && window._faviconLoadOk(this)"';
    } else if (bgKey) {
        html += ' onload="window._faviconBgApplyToImg && window._faviconBgApplyToImg(this)"';
    }
    html += ' alt="' + (alt || '') + '" loading="lazy" referrerpolicy="no-referrer"';
    html += ' onerror="window._faviconLoadError && window._faviconLoadError(this)">';
    if (remote) _favWatchdogRun();
    return html;
};
// 1442：内置快照台标回退索引——API/数据库行 favicon 为空时用 www/stations_data.js（BUILTIN_STATIONS）
// 里同台的台标（凤凰卫视中文台即此情况：DB 空、快照有 https://y1.ifengimg.com/index/72x72_2520ifeng.png）
var _favBuiltinIdx = null;
function _favBuiltinFavicon(station) {
    try {
        var rows = (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS) ? BUILTIN_STATIONS : null;
        if (!rows || !rows.length) return '';
        if (!_favBuiltinIdx) {
            var byKey = {}, byUrl = {};
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                if (!r) continue;
                var f = r.favicon || r.f || '';
                if (!f) continue;
                if (r.di != null) byKey['i' + r.di] = f;
                if (r.id != null) byKey['i' + r.id] = f;
                if (r.uid) byKey['u' + String(r.uid).toLowerCase()] = f;
                if (r.station_uuid) byKey['u' + String(r.station_uuid).toLowerCase()] = f;
                var u = r.url_resolved || r.url || r.r || r.u || '';
                if (u) byUrl[u] = f;
            }
            _favBuiltinIdx = { byKey: byKey, byUrl: byUrl };
        }
        var keys = [];
        if (station.id != null) keys.push('i' + station.id);
        if (station.station_id != null) keys.push('i' + station.station_id);
        if (station.station_uuid) keys.push('u' + String(station.station_uuid).toLowerCase());
        if (station.stationuuid) keys.push('u' + String(station.stationuuid).toLowerCase());
        for (var k = 0; k < keys.length; k++) { if (_favBuiltinIdx.byKey[keys[k]]) return _favBuiltinIdx.byKey[keys[k]]; }
        var url = station.url_resolved || station.url || '';
        return (url && _favBuiltinIdx.byUrl[url]) || '';
    } catch (e) { return ''; }
}
window._favBuiltinFavicon = _favBuiltinFavicon; // 供 station-state 等模块做数据级回填

// ============ 电台图标来源统一解析 ============
// 列表 / 迷你栏 / 通知栏三处共用的首帧来源决策（此前通知栏自走简化链路：无图标台切换时
// 列表/迷你栏显 monogram、通知栏显 App 图标，三处不一致）：
// 记忆最终来源 → 本地固化图标 → 按需代理（SVG 走原始源）→ 无图标：统一 APP 图标
//（2026-11-08 用户指定：字母图标下线，kind 'mono' 不再产生，仅存量兼容）
// kind: 'url' = http(s) 地址（<img> 与系统拉取均可用）| 'app' = App 图标
window._stationIconResolve = function(station) {
    var favicon = station ? station.favicon : '';
    // 1442：API 行 favicon 为空（数据库漏字段）→ 回退内置快照同台台标，有图的台不再降级成 APP 图标
    if (station && (!favicon || !String(favicon).trim() || String(favicon).trim() === 'null')) {
        var _snapF = (typeof _favBuiltinFavicon === 'function') ? _favBuiltinFavicon(station) : '';
        if (_snapF) favicon = _snapF;
    }
    var ok = !!favicon && (typeof isValidFavicon === 'function' ? isValidFavicon(favicon) : /^https?:\/\//.test(favicon));
    var bgKey = '';
    try { bgKey = _favBgKey(station); } catch (e) { bgKey = ''; }
    var mem = (bgKey && window._BRFavMem) ? window._BRFavMem.get(bgKey) : null;
    if (mem && mem.v === 'mono' && _favHasRealIcon(favicon)) {
        // 真实图标台：'mono' 陈旧锁不采信（瞬态抓取失败不得覆盖原台标），删锁重走正常链路
        try { if (window._BRFavMem) window._BRFavMem.del(bgKey); } catch (e) { /* ignore */ }
        mem = null;
    }
    if (mem && mem.v !== 'mono' && mem.v && !/^(data:|blob:)/.test(mem.v)) {
        return { src: mem.v, kind: 'url' };
    }
    if (!mem || mem.v !== 'mono') {
        var local = ok ? ((typeof faviconLocalUrl === 'function') ? faviconLocalUrl(favicon) : '') : '';
        if (local) return { src: local, kind: 'url' };
        if (ok && !(typeof _favIsFailed === 'function' && _favIsFailed(favicon))) {
            if (typeof _isSvgFavicon === 'function' && _isSvgFavicon(favicon)) {
                // SVG：/proxy/icon 必 404（icon_fetcher 跳过 SVG）→ 原始源地址（与原通知栏同口径）
                return { src: safeFaviconUrl(favicon), kind: 'url' };
            }
            if (typeof _iconProxyUrl === 'function') return { src: _iconProxyUrl(favicon), kind: 'url' };
        }
    }
    var name = (typeof _favStationName === 'function') ? _favStationName(station) : '';
    // 2026-11-28（B 档出图率）：无图标台不再直接落 APP 图标——先出首字 monogram
    // （台名首字 + 台名 hash 渐变，_favMonoDataUrl 确定性生成，零网络请求），
    // 让无图台也有辨识度；后台探测链拿到真台标后由 _faviconLoadOk 正常回填。
    // 记忆系统 _BRFavMem 不写 data: 源（_faviconLoadOk 只写真 http(s) 源），
    // 所以 monogram 不会把「无图标」锁成 30 天真源，真图标台后续补到仍会升级。
    if (name && typeof window._favMonoDataUrl === 'function') {
        var mono = window._favMonoDataUrl(name);
        if (mono) return { src: mono, kind: 'mono', name: name };
    }
    // 2026-11-08 用户指定：monogram 也无可用字符时，终态统一 APP 图标
    return { src: 'app-icon.png', kind: 'app', name: name };
};

/** 台名（monogram 首字与记忆兜底的唯一输入）：只收 DB 台名，与 P1-③ 台名槽同一口径 */
function _favStationName(station) {
    if (!station) return '';
    try { return String(station.name || station.station_name || '').trim(); } catch (e) { return ''; }
}
window._faviconLoadOk = function(img) {
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
    try {
        if (typeof window._faviconBgApplyToImg === 'function') window._faviconBgApplyToImg(img);
    } catch (e) { /* ignore */ }
    // P2-⑤ 记忆写入：落定来源记下 → 下次渲染直出该来源（省掉 local-404/重探往返）
    try {
        var bk = img.getAttribute('data-fav-bgkey');
        var st = img.getAttribute('data-fav-stage') || '';
        // 只写真 http(s) 来源：终级兜底换 monogram dataURL 会再触发一次 load，
        // 若把 dataURL 记成「30 天真源」会把字母图标锁 30 天（覆盖原台标的实锤路径）
        if (bk && window._BRFavMem && img.currentSrc && !/^(data:|blob:)/.test(img.currentSrc)
            && (st === 'local' || st === 'proxy' || st === 'svg-proxy' || st === 'cand' || st === 'mem')) {
            var _prevMem = null;
            try { _prevMem = window._BRFavMem.get(bk); } catch (e) {}
            var _iconChanged = !_prevMem || _prevMem.v !== img.currentSrc;
            window._BRFavMem.set(bk, img.currentSrc);
            // 图标落定且来源有变化（如后台探测后补到的真台标）：若本图是正在播放台，
            // 追推原生通知栏图标 —— 「播放中图标才变好」时三处（页面/迷你栏/通知栏）仍一致
            if (_iconChanged && window._pushStationIcon && window._brCurrentStation) {
                try {
                    var _cs = window._brCurrentStation();
                    if (_cs) {
                        var _csk = _favBgKey(_cs);
                        if (_csk && _csk === bk) window._pushStationIcon(_cs);
                    }
                } catch (e) { /* ignore */ }
            }
        }
    } catch (e) { /* ignore */ }
    // 三处统一：图标落定后把迷你栏/通知栏同步到同一来源（仅当本图是正在播放台的图标时）
    try {
        var bks = img.getAttribute('data-fav-bgkey');
        if (bks && img.currentSrc) {
            // 1410：极简页大图标同步到同一落定来源（以页面卡片图标为准）
            var plArt = document.getElementById('plArt');
            if (plArt && plArt.getAttribute('data-fav-bgkey') === bks && plArt.currentSrc !== img.currentSrc) {
                plArt.src = img.currentSrc;
            }
            var spp = document.getElementById('sppLogo');
            if (spp && spp.getAttribute('data-fav-bgkey') === bks && spp.currentSrc !== img.currentSrc) {
                spp.onload = null;
                spp.onerror = null;
                spp.removeAttribute('data-fav-ts');
                spp.removeAttribute('data-fav-start');
                spp.removeAttribute('data-fav-cands');
                spp.removeAttribute('data-fav-cand-i');
                spp.removeAttribute('data-fav-stage');
                spp.setAttribute('data-fav-settled', '1');
                spp.src = img.currentSrc;
            }
            if (typeof window._brRefreshNowPlayingIcon === 'function') window._brRefreshNowPlayingIcon();
        }
    } catch (e) { /* ignore */ }
};
/**
 * 图标加载失败时推进到下一级来源；已切换返回 true，无来源可退返回 false。
 * 级联：本地固化图标(nginx 静态) → 服务端代理 /proxy/icon(抓取+落盘) → 猜测候选(空字段台) → 单字 monogram。
 * 关键：本地图标 404 时【不】拉黑源站域名 —— 源站可能完全正常，只是我们没预下载到，
 * 拉黑会把本来能用的图标一并废掉（这正是原「域名级 24h 拉黑」的副作用来源）。
 */
function _faviconAdvance(img) {
    var stage = '', orig = '';
    try {
        stage = img.getAttribute('data-fav-stage') || '';
        orig = img.getAttribute('data-fav-orig') || '';
    } catch (e) { return false; }

    if (stage === 'local' || stage === 'mem') {
        // 本地未预下载 / 记忆来源失效 404 → 走服务端按需代理（抓取+落盘，命中后下次直出静态）
        try { img.setAttribute('data-fav-stage', 'proxy'); } catch (e) { /* ignore */ }
        var origOk = !!orig && (typeof isValidFavicon !== 'function' || isValidFavicon(orig))
            && !_favIsFailed(orig);
        if (!origOk) return false;
        try {
            img.setAttribute('data-fav-ts', Date.now());
            img.setAttribute('data-fav-start', '');   // 重置挂起计时，按新来源重新计时
        } catch (e) { /* ignore */ }
        try { img.src = _iconProxyUrl(orig); } catch (e) { return false; }
        return true;
    }
    // 基础级联（local→proxy/svg-proxy）落空后，再试猜测候选序列（空字段台 / icon 字段台）
    if (stage === 'proxy' || stage === 'svg-proxy') {
        var _cands0 = _favParseCands(img);
        var _i0 = parseInt(img.getAttribute('data-fav-cand-i') || '0', 10) || 0;
        if (_i0 < _cands0.length) {
            try {
                img.setAttribute('data-fav-stage', 'cand');
                img.setAttribute('data-fav-cand-i', String(_i0));
                img.setAttribute('data-fav-ts', Date.now());
                img.setAttribute('data-fav-start', '');   // 重置挂起计时，按新来源重新计时
            } catch (e) { /* ignore */ }
            try { img.src = _iconProxyUrl(_cands0[_i0]); } catch (e) { return false; }
            return true;
        }
        return false;   // 无候选：交由 _faviconLoadError 兜底为 app-icon.png
    }
    if (stage === 'cand') {
        var _cands1 = _favParseCands(img);
        var _i1 = (parseInt(img.getAttribute('data-fav-cand-i') || '0', 10) || 0) + 1;
        if (_i1 < _cands1.length) {
            try {
                img.setAttribute('data-fav-cand-i', String(_i1));
                img.setAttribute('data-fav-ts', Date.now());
                img.setAttribute('data-fav-start', '');
            } catch (e) { /* ignore */ }
            try { img.src = _iconProxyUrl(_cands1[_i1]); } catch (e) { return false; }
            return true;
        }
        return false;   // 候选全败：交由 _faviconLoadError 兜底为 app-icon.png
    }
    return false;
}
/**
 * P2-⑤ 终级兜底：全来源失败 → 优先单字 monogram（台名确定性生成，辨识度优于通用 App
 * 图标）；无台名才落 app-icon.png。'mono' 记忆（7 天不再重探）+ 域名 24h 拉黑
 * 仅对无真实图标 URL 的台生效（其猜测候选全死）；真实图标台只本渲染出 monogram，
 * 下次渲染重走正常链路（瞬态抓取失败不得把原台标锁 7 天）。
 */
function _favFinalFallback(img) {
    try { img.onerror = null; } catch (e) { /* ignore */ }
    try { img.onload = null; } catch (e) { /* ignore */ }   // 换 monogram 源不再触发 load 回调（防污染记忆/重复同步）
    var orig0 = '';
    try { orig0 = img.getAttribute('data-fav-orig') || ''; } catch (e) {}
    var real0 = _favHasRealIcon(orig0);
    try { if (!real0) _favMarkFail(orig0 || img.src); } catch (e) { /* ignore */ }
    try { img.setAttribute('data-fav-settled', '1'); } catch (e) { /* ignore */ }
    // 2026-11-28（B 档出图率）：全败终态不再直接落 APP 图标——先出 monogram（台名首字+渐变，
    // 确定性生成、零网络），让无图台也有辨识度；后台探测拿到真台标后由 load 监听正常升级。
    // monogram dataURL 不会被 _BRFavMem 写进记忆（只写真 http(s) 源），所以不锁死后续升级。
    var _mn = '';
    try { _mn = img.getAttribute('data-fav-mono') || ''; } catch (e) {}
    // 2026-11-28（B 档出图率）：「真实图标台」抓取全败时只本渲染出 monogram、不写 'mono' 锁
    //（瞬态抓取失败不得把原台标锁 7 天，下次渲染重走正常链路）；
    // 「无真实图标台」且 monogram 也无可用字符 → 写 'mono' 记忆（7 天不再重探）+ APP 图标兜底。
    var _monoUrl = (_mn && typeof window._favMonoDataUrl === 'function') ? window._favMonoDataUrl(_mn) : '';
    try {
        var bk = img.getAttribute('data-fav-bgkey');
        if (bk && window._BRFavMem && !real0 && !_monoUrl) window._BRFavMem.set(bk, 'mono');
    } catch (e) { /* ignore */ }
    if (_monoUrl) {
        try { img.src = _monoUrl; } catch (e) { try { img.src = 'app-icon.png'; } catch (e2) { /* ignore */ } }
    } else {
        try { if (img.src !== 'app-icon.png') img.src = 'app-icon.png'; } catch (e) { /* ignore */ }
    }
}
window._faviconLoadError = function(img) {
    if (_faviconAdvance(img)) return;   // 还有下一级来源可试
    _favFinalFallback(img);
};
// 已存在于 DOM 的 <img> 元素（SPP 主图标/迷你条图标）绑定同一套兜底逻辑
window._faviconBindImg = function(img, favicon, station) {
    if (!img) return;
    var ok = !!favicon && (typeof isValidFavicon !== 'function' || isValidFavicon(favicon));
    var local = faviconLocalUrl(favicon);
    var stage = '', startSrc = '';
    var cands = [];
    var bgKey = '';
    var memHit = '';
    var memMono = false;
    try { bgKey = _favBgKey(station); } catch (e) { bgKey = ''; }
    if (bgKey && window._BRFavMem) {
        var _mem2 = window._BRFavMem.get(bgKey);
        if (_mem2) {
            if (_mem2.v === 'mono') memMono = true;
            else if (!/^(data:|blob:)/.test(_mem2.v)) memHit = _mem2.v;
            else {   // 污染记忆：monogram dataURL 曾被误记为真源 → 删除重走正常链路
                try { window._BRFavMem.del(bgKey); } catch (e) { /* ignore */ }
            }
        }
    }
    if (memMono && _favHasRealIcon(favicon)) {
        // 真实图标台：'mono' 陈旧锁不采信（瞬态抓取失败不得覆盖原台标），删锁重走正常链路
        memMono = false;
        try { if (window._BRFavMem) window._BRFavMem.del(bgKey); } catch (e) { /* ignore */ }
    }
    if (memHit) { startSrc = memHit; stage = 'mem'; }   // P2-⑤ 记忆命中：直出最终来源
    else if (!memMono && local) { startSrc = local; stage = 'local'; }
    else if (!memMono && ok && !_favIsFailed(favicon)) {
        // SVG 走栅格化代理通道（/proxy/audio 返回 PNG）；其余走 /proxy/icon 抓取+落盘
        startSrc = _isSvgFavicon(favicon) ? _iconRasterUrl(favicon) : _iconProxyUrl(favicon);
        stage = _isSvgFavicon(favicon) ? 'svg-proxy' : 'proxy';
    } else if ((cands = _faviconGuessCands(favicon, station)).length) {
        // 空 favicon 台 / mono 记忆台：先秒显 monogram；候选后台探测（限并发池，
        // mono 记忆台 _faviconBgStart 内部查记忆直接返回不重探），到货后升级成真台标
        if (bgKey) window._faviconBgStart(favicon, station);
    }
    try {
        img.onerror = null;
        img.onload = null;
        img.removeAttribute('data-fav-ts');
        img.removeAttribute('data-fav-settled');
        img.removeAttribute('data-http-src');
        img.removeAttribute('data-http-tried');
        img.removeAttribute('data-fav-start');
        img.removeAttribute('data-fav-stage');
        img.removeAttribute('data-fav-cands');
        img.removeAttribute('data-fav-cand-i');
        img.removeAttribute('data-fav-bgkey');   // 清旧台后台升级键：防旧 load 监听按老台 bgkey 把旧台标盖回来
        img.removeAttribute('data-fav-mono');
        // 【1599】归属也清掉：无图标台（38%）重绑后不写 data-fav-orig，留着上一台的值
        // 会让「从页面读台标」的通道判定为归属不符而放弃（→ 退回 8s 联网候选链）。
        img.removeAttribute('data-fav-orig');
    } catch (e) { /* ignore */ }
    try {
        // 重绑后【必须】按当前台重设 bgkey（上面的 clear 防旧监听误盖，清完要重新挂回）；
        // 旧监听读的是此刻的属性 → 只会应用当前台的升级结果，不会盖错台
        if (bgKey) img.setAttribute('data-fav-bgkey', bgKey);
        var _mn0 = _favStationName(station);
        if (_mn0) img.setAttribute('data-fav-mono', _mn0);
    } catch (e) { /* ignore */ }
    if (!startSrc) {
        // 空 favicon 台 / 无可用来源：首帧走 monogram 与否由记忆决定——
        // 2026-11-28（B 档出图率）：未确认无图标（无 'mono' 记忆）→ 秒显 monogram（台名首字+渐变，
        // 有辨识度、零网络），后台探测拿到真台标后由 load 监听直接升级；
        // 已确认无图标（'mono' 记忆，7 天）→ 也出 monogram（同一首字同一底色，与探测失败终态一致）。
        // 两者都优先 monogram，monogram 也无可用字符才落 APP 图标。
        var _mn2 = _favStationName(station);
        var _mono2 = (_mn2 && typeof window._favMonoDataUrl === 'function') ? window._favMonoDataUrl(_mn2) : '';
        try {
            img.src = _mono2 || 'app-icon.png';
            if (bgKey) window._faviconBgStart(favicon, station);   // 未确认台启动后台探测；已确认台内部查记忆直接返回
            window._faviconBgApplyToImg(img);
            // 监听器只绑一次（重绑不清会累积，旧监听按残留 bgkey 覆盖新台图标）
            if (!img._favBgLoadBound) {
                img._favBgLoadBound = true;
                img.addEventListener('load', function() { window._faviconBgApplyToImg(img); }, false);
            }
        } catch (e) { try { img.src = _mono2 || 'app-icon.png'; } catch (e2) { /* ignore */ } }
        return;
    }
    try {
        if (!cands.length) cands = _faviconGuessCands(favicon, station);   // P2-⑤：死源台的回退候选
        img.setAttribute('data-fav-orig', favicon);
        img.setAttribute('data-fav-stage', stage);
        if (cands.length) img.setAttribute('data-fav-cands', cands.map(function (u) { return encodeURIComponent(u); }).join('|'));
        if (stage === 'cand') img.setAttribute('data-fav-cand-i', '0');
        img.setAttribute('data-fav-ts', Date.now());
        if (/^http:\/\//i.test(favicon)) img.setAttribute('data-http-src', favicon);
        img.onload = function() { window._faviconLoadOk(img); };
        img.onerror = function() { window._faviconLoadError(img); };
        img.src = startSrc;
    } catch (e) {
        try { img.src = 'app-icon.png'; } catch (e2) { /* ignore */ }
    }
    _favWatchdogRun();
};
// 统一回退动作（挂起看门狗超时路径）：先尝试下一级来源，都试过才走 P2-⑤ 终级兜底
function _favFallback(img) {
    if (_faviconAdvance(img)) return;
    _favFinalFallback(img);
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
        // proxy / svg-proxy / cand / mem 阶段走服务端抓取或已落盘静态（cand 同为 /proxy/icon
        // 抓取+落盘，SVG 还需栅格化，最长约 14s），放宽挂起阈值，避免慢图标被误判成 monogram
        var _stage = img.getAttribute('data-fav-stage');
        var _limit = (_stage === 'proxy' || _stage === 'svg-proxy' || _stage === 'cand' || _stage === 'mem') ? 15000 : _FAV_HANG_TIMEOUT;
        if (now - start < _limit) continue;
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

// 2026-11-28（D 档切台零等待）：切台前预热目标台/邻台的台标。
// 双通道：① 服务端「就地生成」/api/v1/icon（落盘 /icons/<hash>.png，静态直出最快）；
//         ② 域根猜测探测 _faviconBgStart（写 _BRFavMem 记忆，卡片首帧直出）。
// 两者都幂等+限并发，重复调用无副作用。极简页 stepStation 切台时调用本函数。
window._prefetchStationIcons = function(st) {
    if (!st) return;
    try {
        var fav = st.favicon || '';
        if (fav && /^https?:\/\//i.test(fav) && !/\.svg($|\?)/i.test(fav)) {
            // 服务端就地生成（非 SVG；SVG 走 /proxy/audio 栅格化通道，由 _faviconBgStart 候选覆盖）
            if (typeof window._prefetchStationIcon === 'function') window._prefetchStationIcon(fav);
        }
        // 域根猜测 + 本地图标探测（覆盖空字段台/死源台）
        if (typeof window._faviconBgStart === 'function') window._faviconBgStart(fav, st);
    } catch (e) { /* 静默：预热失败不影响主流程 */ }
};

// 2026-11-28（D 档）：极简页切台时预热「下一档将切到的台」的台标。
// stepStation 切到 list[n] 后调用本函数（list, n），预热 list[n] 自身 + list[n±1]。
// 预热成功 → _BRFavMem/local 缓存命中 → 下一档左右滑/上下滑切台时首帧直出，
// 消除「先默认图后跳台标」的闪烁。
window._prefetchAdjacentIcons = function(list, idx) {
    if (!list || !list.length) return;
    var n = list.length;
    // 目标台自身（切过去那一刻需要）
    if (list[idx]) { try { window._prefetchStationIcons(list[idx]); } catch (e) {} }
    // 两侧邻台（再切一档时覆盖两个方向）
    var k1 = (idx + 1) % n, k2 = (idx - 1 + n) % n;
    if (n > 2 && list[k1] && k1 !== idx) { try { window._prefetchStationIcons(list[k1]); } catch (e) {} }
    if (n > 2 && list[k2] && k2 !== idx) { try { window._prefetchStationIcons(list[k2]); } catch (e) {} }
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

// 当前播放电台的权威引用（与推荐页 _isStationPlaying 同源，避免两套判定不一致）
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
    // 卡片 data-url 统一由 resolveStreamUrl(st)（url_resolved || url）构建，
    // 因此只能拿播放中的电台的 resolveStreamUrl 去精确比对；
    // 之前多比对了 station.url（原始短地址），会与另一条记录 resolved 后的地址
    // 恰好相同（例：WHYU 89.1 两条记录），导致同时高亮两张卡片。
    const url1 = station ? (resolveStreamUrl(station) || '') : '';
    const cards = document.querySelectorAll('.category-card, .recommend-card, .station-card, .search-result-item');
    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const cardUrl = card.getAttribute('data-url') || '';
        const hit = !!(cardUrl && url1 && cardUrl === url1);
        const playing = hit && state === 'playing';
        const connecting = hit && state === 'connecting';
        const paused = hit && state === 'paused';
        if (card.classList.contains('playing') !== playing) card.classList.toggle('playing', playing);
        if (card.classList.contains('connecting') !== connecting) card.classList.toggle('connecting', connecting);
        if (card.classList.contains('paused') !== paused) card.classList.toggle('paused', paused);
    }
    // 播放环不再需要 JS 同步：.playing 类由 CSS 直接渲染在卡片自身边框上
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
        window.showSppMini(station);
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
    var cc = String(code).toUpperCase();
    if (cc === 'XX') return '';
    if (!/^[A-Z]{2}$/.test(cc)) return cc;
    return String.fromCodePoint(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
}

// 热度火焰阈值（2026-12-05 校准）：
// 原值 10000/50000 与真实数据严重脱节——全库 active 66,425 台里点击量
// 最高仅 3,848、p99=115、≥10000 的为 0 台，等于火焰图标从未出现过。
// 现按真实分位重定：🔥 ≥1000（24 台）、🔥🔥 ≥2000（7 台），
// 「全球热播」前 30 台（最低 933）恰好能形成有梯度的头部标记。
function heatLevel(clicks) {
    if (!clicks) return '';
    if (clicks >= 2000) return '🔥🔥';
    if (clicks >= 1000) return '🔥';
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

    // P1-⑤ 重名归一：优先 display_name（跨国重名带国家后缀），老数据回退 name
    const sName = (station.display_name || station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const sCountry = (station.country || '').replace(/'/g, '&#39;');
    const sLanguage = (station.language || '').replace(/'/g, '&#39;');
    const flag = countryToFlag(station.countrycode || '');
    // 2026-12-07：统一热度口径（推荐缓存 heat > 对象 heat > 旧 clickcount）
    const heatValue = (typeof window.brHeat === 'function' ? window.brHeat(station) : (parseInt(station.clickcount, 10) || 0));
    const heat = heatLevel(heatValue);
    const clicksFormatted = formatClicks(heatValue);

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
        // 近 6h 实测在线 → 按延迟着色；未测到延迟（delayMs=0）落灰，不冒充"很慢"
        if (delayMs > 0 && delayMs < delayStats.p33) { dotColorClass = 'dot-green'; }
        else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) { dotColorClass = 'dot-orange'; }
        else if (delayMs > 0) { dotColorClass = 'dot-red'; }
        else { dotColorClass = 'dot-gray'; }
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

    // 2026-11-04 审核合规：离线下载/缓存功能已整体移除，卡片不再展示「📦已下载」徽章与下载状态

    // meta 限 3 个信号（P2）：精确延迟 / 语速数值 / 语言 / 国家 / 热度等细节不再
    // 平铺在列表（原「电台详情抽屉」已按产品要求整体移除）。
    // 优先级：延迟圆点 > 国旗 > ✨AI 荐 > 🌐语言；渲染顺序仍按视觉习惯（国旗在前）。
    var _metaAll = [
        { k: 'flag', rank: 2, html: flag ? '<span class="country-tag">' + flag + '</span>' : '' },
        { k: 'lang', rank: 5, html: sLanguage ? '<span class="meta-lang" title="' + window.t('language') + ': ' + sLanguage + '">🌐 ' + sLanguage + '</span>' : '' },
        { k: 'ai', rank: 3, html: station.ai_reason ? '<span class="meta-ai-reason" title="' + station.ai_reason.replace(/'/g, '&#39;').replace(/"/g, '&quot;') + '">✨ ' + window.t('aiPickLabel') + '</span>' : '' },
        { k: 'dot', rank: 1, html: '<span class="station-dot ' + dotColorClass + '" aria-hidden="true" title="' + window.t('delay') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">' + (dotLabel || '●') + '</span>' }
    ];
    var _metaKeep = {};
    _metaAll.filter(function (m) { return !!m.html; })
        .sort(function (a, b) { return a.rank - b.rank; })
        .slice(0, 3)
        .forEach(function (m) { _metaKeep[m.k] = 1; });
    var _metaHtml = _metaAll.map(function (m) { return _metaKeep[m.k] ? m.html : ''; }).join('');

    var escapedName = sName.replace(/"/g, '&quot;');
    return '\n' +
        '<div class="station-item' + (isPlaying ? ' playing' : '') + (opts.isAlreadyFav ? ' favorited' : '') + '" ' +
            'id="' + opts.idPrefix + opts.idSuffix + '"' +
            (isCheckedToday ? ' data-tested="true"' : '') +
            ' role="button" tabindex="0" ' +
            'aria-label="' + window.t('playStation') + ': ' + escapedName + '" ' +
            'onclick="' + opts.onclick + '(' + opts.idSuffix + ')">' +
            (opts.rankPrefix ? '<span class="station-rank">' + opts.rankPrefix + '</span>' : '') +
            '<div class="station-icon" aria-hidden="true">' +
                window._faviconImgTag(station.favicon, '', '', '', station) +
            '</div>' +
            '<div class="station-info">' +
                '<div class="station-name-row">' +
                    '<span class="station-name" title="' + sName + '">' + sName + '</span>' +
                    (clicksFormatted ? '<span class="station-heat" title="' + window.t('clicks') + ': ' + (heatValue || 0) + '">' + heat + clicksFormatted + '</span>' : '') +
                '</div>' +
                '<div class="station-meta">' +
                    _metaHtml +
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
    // 新闻类语言偏好：滤后不足 3 台时给「放宽限制」提示条（language-prefs.js）
    try {
        if (window.LanguagePrefs && typeof window.LanguagePrefs.renderRelaxHint === 'function') {
            window.LanguagePrefs.renderRelaxHint(stationList ? stationList.length : 0);
        }
    } catch (e) {}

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

    // 文字搜索过滤（旧顶栏搜索已移除，currentSearchQuery/_isAISearchMode 死变量一并清理）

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
            homepageArray: 'stations',
            isFav: false,
            favBtnHandler: 'toggleFavorite(' + realIndex + ')',
            isAlreadyFav: isFavorited
        });
    }).join('');

    listEl.innerHTML = html;
    updateHeaderPlaceholder();

    // 代理签名预取：为前 30 台提前拿 sig，点播时同步拼 URL 就不会退化成无签名
    if (window._BRProxySig && typeof window._BRProxySig.prefetch === 'function') {
        window._BRProxySig.prefetch(validStations, 30);
    }

    // 意图预取（①）：hover/focus 卡片时，提前预取该台 + 下一台。
    // 幂等：listEl._intentBound 保证只挂一次委托；warm/warmIntent 内部
    // TTL + _inflight dedup，快速悬停/滚动时也不会重复预取。_intentTimer 防抖。
    // 挂在 listEl 上只执行一次，重渲染时复用。
    if (typeof window.AudioPrefetch === 'object' && window.AudioPrefetch && listEl) {
        if (!listEl._intentBound) listEl._intentBound = true;
        var _intentTimer = null;
        var _bindIntent = function () {
            var _onEnter = function (ev) {
                var card = ev.target.closest ? ev.target.closest('.station-item') : null;
                if (!card) return;
                var idx = parseInt((card.id || '').replace('station-item-', ''), 10);
                if (isNaN(idx)) return;
                var st = window.stations && idx >= 0 && idx < window.stations.length ? window.stations[idx] : null;
                if (st && st.url) {
                    clearTimeout(_intentTimer);
                    _intentTimer = setTimeout(function () {
                        window.AudioPrefetch.warmIntent(st, { nxt: window.stations[idx + 1] });
                    }, 180);
                }
            };
            var _onFocus = function (ev) {
                var card = ev.target.closest ? ev.target.closest('.station-item') : null;
                if (!card) return;
                var idx = parseInt((card.id || '').replace('station-item-', ''), 10);
                if (isNaN(idx)) return;
                var st = window.stations && idx >= 0 && idx < window.stations.length ? window.stations[idx] : null;
                if (st && st.url) {
                    // focus 是明确意图，不防抖；nxt 直接预取
                    clearTimeout(_intentTimer);
                    window.AudioPrefetch.warmIntent(st, { nxt: window.stations[idx + 1] });
                }
            };
            listEl.addEventListener('mouseenter', _onEnter);
            listEl.addEventListener('focusin', _onFocus);
        };
        _bindIntent();
    }

    // 预取基线：列表渲染后，后台预热前几个电台的流地址，用户点播放时连接已就绪。
    // primeList 内部有 TTL 缓存 + 并发上限 2，重复调用开销可忽略。
    if (typeof window.AudioPrefetch === 'object' && window.AudioPrefetch && validStations && validStations.length) {
        try { window.AudioPrefetch.primeList(validStations, 6); } catch (e) {}
    }
}
window.displayStations = displayStations;

// ============ 虚拟滚动 ============
const VIRTUAL_SCROLL_THRESHOLD = 50;
let _virtualScrollState = null;
// 缓存每个 station 的 realIndex 和 isFavorited，避免每次滚动都遍历查找
let _stationIndexCache = new Map();






// 防抖：滚动停止后再渲染
let _scrollTimer = null;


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
