/**
 * station-hls.js - HLS 播放控制模块
 * 从 station-manager.js 拆分
 */
// 注意：不使用 'use strict' —— 全局作用域下存在隐式变量赋值（如 origUrl）。

// ============ HLS.js 动态加载 ============
var _hlsPromise = null;
async function _ensureHlsLoaded() {
    if (typeof Hls !== 'undefined') return Promise.resolve();
    if (_hlsPromise) return _hlsPromise;
    _hlsPromise = new Promise(function(resolve, reject) {
        var script = document.createElement('script');
        script.src = 'hls.js?v=3.2.40';
        script.onload = function() { resolve(); };
        script.onerror = function() { reject(new Error('Failed to load hls.js')); };
        document.head.appendChild(script);
    });
    return _hlsPromise;
}

// ============ HLS CORS 受限域名 ============
// 这些服务器不发送正确 CORS 头，浏览器 XHR 会被拦
// 必须通过代理加载，并改写 m3u8 中的相对路径为代理绝对路径
const _CORS_BAD = [
    'ngcdn.cnr.cn', 'ngcdn001.cnr.cn', 'ngcdn002.cnr.cn',
    'satellitepull.cnr.cn', 'lhttp.qtfm.cn',
    'playtv-live.ifeng.com',
    'live.amperwave.net'  // Fox News Radio 等 Amperwave 流
];
window._CORS_BAD = _CORS_BAD;

function _isCorsRestricted(url) {
    return _CORS_BAD.some(function(d) { return url.indexOf(d) >= 0; });
}
window._isCorsRestricted = _isCorsRestricted;

// 自定义 Hls.js loader — 拦截 playlist 加载，通过代理拉取并重写 .ts URL
// 解决 Blob URL 快照无法刷新直播 playlist 的问题
function _createHlsProxyLoader(proxyBase) {
    var DefaultLoader = Hls && Hls.DefaultConfig && Hls.DefaultConfig.loader;
    return function HlsProxyLoader(config) {
        var _loader = DefaultLoader ? new DefaultLoader(config) : null;
        return {
            load: function(context, loadConfig, callbacks) {
                var lType = context.type;
                if (_loader && (lType === 'manifest' || lType === 'level')) {
                    if (context.url.indexOf(proxyBase) !== 0) {
                        context.url = proxyBase + encodeURIComponent(context.url);
                    }
                    var origSuccess = callbacks.onSuccess;
                    callbacks.onSuccess = function(response, stats, ctx, details) {
                        if (response && typeof response.data === 'string') {
                            var fetchUrl = (ctx ? ctx.url : '') || '';
                            var origUrl = fetchUrl;
                            if (origUrl.indexOf(proxyBase) === 0) {
                                origUrl = decodeURIComponent(origUrl.substring(proxyBase.length));
                            }
                            var base = origUrl.slice(0, origUrl.lastIndexOf('/') + 1);
                            response.data = response.data.split('\n').map(function(ln) {
                                var t = ln.trim();
                                if (!t || t.charAt(0) === '#') return ln;
                                try {
                                    return proxyBase + encodeURIComponent(new URL(t, base).toString());
                                } catch(e) { return ln; }
                            }).join('\n');
                        }
                        origSuccess(response, stats, ctx, details);
                    };
                }
                if (_loader) _loader.load(context, loadConfig, callbacks);
            },
            abort: function() { if (_loader) _loader.abort(); },
            destroy: function() { if (_loader) _loader.destroy(); },
            get stats() { return _loader ? _loader.stats : { aborted: false, loaded: 0, total: 0 }; },
        };
    };
}
window._createHlsProxyLoader = _createHlsProxyLoader;

async function _loadHlsViaProxy(m3u8Url, audioEl) {
    var pb = (window.RadioConfig && window.RadioConfig.cloudProxyUrl) || 'https://breezeradio.com.cn/proxy/audio?url=';
    var _isMobile = /Mobi|Android/i.test(navigator.userAgent);
    var hls = new Hls({
        loader: _createHlsProxyLoader(pb),
        maxRetry: 6,
        retryDelay: 1000,
        maxRetryDelay: 15000,
        enableWorker: true,
        lowLatencyMode: true,          // B4：直播低延迟
        capLevelToPlayerSize: true,    // B4：按播放器尺寸限制清晰度，省带宽
        maxBufferLength: 30,           // B4：最大缓冲 30s
        maxMaxBufferLength: 60,
        backBufferLength: 30,          // B4：直播清理旧分片，省内存
        startLevel: _isMobile ? 0 : -1,// B4：移动端起播最低码率，降首屏
        manifestLoadingTimeOut: 10000,
        levelLoadingTimeOut: 10000,
        fragLoadingTimeOut: 5000,
    });
    hls.loadSource(m3u8Url);
    hls.attachMedia(audioEl);
    audioEl._hls = hls;
    hls.on(Hls.Events.ERROR, function(ev, data) {
        if (data.fatal) console.error('[HLS] 代理加载 致命:', data.type, data.details);
    });
}
window._loadHlsViaProxy = _loadHlsViaProxy;

// 刷新电台 URL（HLS 网络错误时获取新 token）
async function _getFreshStationUrl(station) {
    const uuid = station.stationuuid || station.id;
    if (!uuid) return null;
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const resp = await fetch(
            'https://de1.api.radio-browser.info/json/stations/byuuid/' + encodeURIComponent(uuid),
            { signal: controller.signal }
        );
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json();
        if (data && data.length > 0) {
            const newUrl = data[0].url_resolved || data[0].url;
            if (newUrl && typeof newUrl === 'string' && newUrl.length > 10) {
                return newUrl;
            }
        }
    } catch(e) {
        console.warn('[_getFreshStationUrl] 获取失败:', e.message);
    }
    return null;
}
window._getFreshStationUrl = _getFreshStationUrl;

/**
 * 初始化 HLS 播放（含 CORS 代理检测）
 * @param {HTMLAudioElement} audio - audio 元素
 * @param {string} url - 播放 URL
 * @param {object} station - 电台对象（用于错误重试时获取新 URL）
 * @param {number} index - stations 中的索引（用于标记无效）
 * @returns {string|boolean} 'hls'=HLS已就绪, 'aborted'=代理失败已处理（调用方应返回）, false=非HLS需降级audio.src
 */
async function initHlsPlayback(audio, url, station, index) {
    // 确保 hls.js 已加载
    try { await _ensureHlsLoaded(); } catch(e) {
        console.warn('HLS.js 加载失败，降级到原生 audio:', e.message);
        return false;
    }

    // 检查是否是 HLS 流
    const isHls = /\.m3u8(\?|$)/i.test(url);
    if (!isHls || typeof Hls === 'undefined' || !Hls.isSupported()) {
        return false;
    }

    // 清理旧的 HLS 实例
    if (audio._hls) {
        try { audio._hls.destroy(); } catch(e) {}
        audio._hls = null;
    }

    // CORS 受限域名 或 HTTP URL (mixed content) → 代理加载
    if (_isCorsRestricted(url) || /^http:\/\//i.test(url)) {
        try {
            await _loadHlsViaProxy(url, audio);
            return 'hls';
        } catch(e) {
            console.error('HLS 代理加载失败:', e);
            if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            window.currentStationIndex = -1;
            if (window.updateStationHighlight) window.updateStationHighlight();
            return 'aborted';  // 代理失败已还原 UI，调用方应返回
        }
    }

    // 直连 HLS.js
    var _isMobile = /Mobi|Android/i.test(navigator.userAgent);
    const hls = new Hls({
        maxRetry: 6,
        retryDelay: 1000,
        maxRetryDelay: 15000,
        enableWorker: true,
        lowLatencyMode: true,          // B4：直播低延迟
        capLevelToPlayerSize: true,    // B4：按播放器尺寸限制清晰度，省带宽
        maxBufferLength: 30,           // B4：最大缓冲 30s
        maxMaxBufferLength: 60,
        backBufferLength: 30,          // B4：直播清理旧分片，省内存
        startLevel: _isMobile ? 0 : -1,// B4：移动端起播最低码率，降首屏
        manifestLoadingTimeOut: 10000,
        levelLoadingTimeOut: 10000,
        fragLoadingTimeOut: 5000,
    });
    hls.loadSource(url);
    hls.attachMedia(audio);
    audio._hls = hls;

    let _hlsRetryCount = 0;
    const _maxHlsRetries = 8;

    hls.on(Hls.Events.ERROR, function(event, data) {
        if (!data.fatal) {
            console.warn('[HLS] 非致命:', data.type, data.details);
            return;
        }
        console.error('[HLS] 致命错误:', data.type, data.details, '|', (station && station.name) || '');

        if (data.type === 'mediaError') {
            _hlsRetryCount++;
            if (_hlsRetryCount <= _maxHlsRetries) {
                console.warn('[HLS] mediaError 恢复，第', _hlsRetryCount, '次');
                hls.recoverMediaError();
            } else {
                console.error('[HLS] mediaError 重试次数耗尽');
                if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            }
        } else if (data.type === 'networkError') {
            _hlsRetryCount++;
            if (_hlsRetryCount <= _maxHlsRetries) {
                const delay = Math.min(2000 * Math.pow(1.6, _hlsRetryCount - 1), 30000);
                console.warn('[HLS] 网络错误，' + (delay / 1000) + 's 后重试 (第' + _hlsRetryCount + '次)...');
                setTimeout(async function() {
                    if (audio._hls !== hls) return;
                    try {
                        const freshUrl = await _getFreshStationUrl(station);
                        if (freshUrl && freshUrl !== url) {
                            console.warn('[HLS] 获取到新 URL，使用新地址重试...');
                            hls.loadSource(freshUrl);
                            return;
                        }
                    } catch (e) {}
                    hls.loadSource(url);
                }, delay);
            } else {
                console.error('[HLS] 网络错误重试次数耗尽');
                if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            }
        } else {
            if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
        }
    });

    return 'hls';
}
window.initHlsPlayback = initHlsPlayback;

console.log('[station-hls.js] 已加载');
